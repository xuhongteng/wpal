// Package sampler 负责周期性采集、历史落盘、快照广播与插件钩子分发。
//
// 关键设计：全局只有一个采样循环，所有客户端与插件共享同一帧数据。
// 因此订阅方增加时，采集开销保持恒定。
package sampler

import (
	"context"
	"encoding/json"
	"log"
	"sync"
	"time"

	"mon/internal/collector"
	"mon/internal/history"
)

// SnapshotHook 是供后续告警、异常检测或远端推送插件接入的快照回调。
type SnapshotHook func(*collector.Snapshot)

// Sampler 是采样与广播中心。
type Sampler struct {
	col      collector.Collector
	interval time.Duration
	persist  time.Duration
	ring     *history.Ring

	mu      sync.RWMutex
	latest  *collector.Snapshot
	rawJSON []byte
	hooks   []SnapshotHook

	subMu sync.Mutex
	subs  map[int]*Subscriber
	nextS int

	// coreTruncWarned 保证「逐核数超过历史存储上限」只提示一次。
	coreTruncWarned bool
}

// New 创建采样器。
func New(col collector.Collector, interval, persist time.Duration, ring *history.Ring) *Sampler {
	if interval <= 0 {
		interval = time.Second
	}
	if persist <= 0 {
		persist = 10 * time.Second
	}
	return &Sampler{
		col: col, interval: interval, persist: persist,
		ring: ring,
		subs: map[int]*Subscriber{},
	}
}

// OnSnapshot 注册快照订阅钩子（供外部告警或扩展插件接入，不耦合采集层）。
func (s *Sampler) OnSnapshot(fn SnapshotHook) {
	if fn == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hooks = append(s.hooks, fn)
}

// Run 启动采样循环，直到 ctx 被取消。
func (s *Sampler) Run(ctx context.Context) {
	// 启动时立即执行一次采集，使服务启动瞬间即可响应 /metrics 与快照请求，无需等待第一个周期
	if initialSnap, err := s.col.Collect(); err == nil {
		if raw, err := json.Marshal(initialSnap); err == nil {
			s.mu.Lock()
			s.latest = initialSnap
			s.rawJSON = raw
			s.mu.Unlock()
		}
	}

	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()

	lastPersist := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			snap, err := s.col.Collect()
			if err != nil {
				continue
			}
			now := time.Now()

			// 逐核数超过历史存储能力时明确提示一次，避免逐核序列被静默截断
			if !s.coreTruncWarned && s.ring != nil && snap.CPU.Cores > history.MaxPerCore {
				s.coreTruncWarned = true
				log.Printf("提示: 本机 %d 个逻辑核超过历史存储上限 %d，逐核历史只保留前 %d 个（实时帧不受影响）",
					snap.CPU.Cores, history.MaxPerCore, history.MaxPerCore)
			}

			// 落盘（按需降频）
			if s.ring != nil && now.Sub(lastPersist) >= s.persist {
				// 写盘失败只影响历史回看，不应中断实时流。
				_ = s.ring.Append(toSample(snap))
				lastPersist = now
			}

			// 广播并分发插件钩子
			if raw, err := json.Marshal(snap); err == nil {
				s.mu.Lock()
				s.latest = snap
				s.rawJSON = raw
				hooks := append([]SnapshotHook(nil), s.hooks...)
				s.mu.Unlock()

				s.broadcast(raw)
				for _, fn := range hooks {
					fn(snap)
				}
			}
		}
	}
}

// Latest 返回最近一帧快照。
func (s *Sampler) Latest() *collector.Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.latest
}

// LatestJSON 返回最近一帧的 JSON 编码结果。
func (s *Sampler) LatestJSON() []byte {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.rawJSON
}

// Interval 返回热档采样间隔。
//
// 速率类指标（网卡、磁盘吞吐）是按这个间隔做差分的，外部系统需要知道
// 瞬时速率的实际窗口长度才能正确解读。
func (s *Sampler) Interval() time.Duration { return s.interval }

// Subscriber 是单个客户端的一帧订阅。
//
// 只保留「最新一帧」的语义：新帧覆盖未取走的旧帧，
// 因此慢客户端不会把整条链路拖慢，也永远不会反压采样循环。
type Subscriber struct {
	mu     sync.Mutex
	frame  []byte
	notify chan struct{}
	closed chan struct{}
	once   sync.Once
}

// set 覆盖为最新帧并唤醒等待者；已有未处理的唤醒信号时直接复用。
func (s *Subscriber) set(frame []byte) {
	s.mu.Lock()
	s.frame = frame
	s.mu.Unlock()
	select {
	case s.notify <- struct{}{}:
	default:
	}
}

// Take 取走最新帧；没有新帧时返回 nil。
func (s *Subscriber) Take() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.frame
	s.frame = nil
	return f
}

// Notify 在有待取帧时收到信号。
func (s *Subscriber) Notify() <-chan struct{} { return s.notify }

// Closed 在订阅被取消时关闭。
func (s *Subscriber) Closed() <-chan struct{} { return s.closed }

func (s *Subscriber) close() {
	s.once.Do(func() { close(s.closed) })
}

// Subscribe 订阅广播流，返回订阅 id 与订阅句柄。
func (s *Sampler) Subscribe() (int, *Subscriber) {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	id := s.nextS
	s.nextS++
	sub := &Subscriber{
		notify: make(chan struct{}, 1),
		closed: make(chan struct{}),
	}
	s.subs[id] = sub
	return id, sub
}

// Unsubscribe 取消订阅。
func (s *Sampler) Unsubscribe(id int) {
	s.subMu.Lock()
	sub, ok := s.subs[id]
	if ok {
		delete(s.subs, id)
	}
	s.subMu.Unlock()
	if ok {
		sub.close()
	}
}

// broadcast 把最新一帧塞给所有订阅者。
//
// 这里先把订阅者快照成切片再逐个 set，避免在持锁期间唤醒客户端。
func (s *Sampler) broadcast(raw []byte) {
	s.subMu.Lock()
	subs := make([]*Subscriber, 0, len(s.subs))
	for _, sub := range s.subs {
		subs = append(subs, sub)
	}
	s.subMu.Unlock()

	for _, sub := range subs {
		sub.set(raw)
	}
}

// toSample 把快照压缩成历史记录（只保留画图需要的数值）。
func toSample(s *collector.Snapshot) history.Sample {
	sm := history.Sample{
		TS:      int64(s.TS),
		CPU:     float32(s.CPU.Total),
		Mem:     float32(s.Mem.Percent),
		MemUsed: s.Mem.Used,
		Swap:    float32(s.Mem.SwapPercent),
		Load1:   float32(s.CPU.Load1),
	}
	sm.Brk = [6]float32{
		float32(s.CPU.Breakdown.Busy),
		float32(s.CPU.Breakdown.User),
		float32(s.CPU.Breakdown.System),
		float32(s.CPU.Breakdown.Iowait),
		float32(s.CPU.Breakdown.Steal),
		float32(s.CPU.Breakdown.Idle),
	}
	for i, c := range s.CPU.PerCore {
		if i >= len(sm.PerCore) {
			break
		}
		sm.PerCore[i] = float32(c.Busy)
	}
	for _, i := range s.Net.Interfaces {
		sm.NetRx += i.RxBPS
		sm.NetTx += i.TxBPS
	}
	for _, d := range s.Disk.IO {
		sm.IOR += d.ReadBPS
		sm.IOW += d.WriteBPS
	}
	return sm
}
