// Package server 提供 HTTP API 与 WebSocket 推送。
package server

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
	"time"

	"mon/internal/collector"
	"mon/internal/config"
	"mon/internal/history"
	"mon/internal/sampler"
	"mon/internal/version"
)

// Options 是服务端配置。
type Options struct {
	// BasePath 是部署在子路径下时的前缀，例如 "/monitor"。
	BasePath string
	// AuthToken 为空时不启用鉴权；非空时所有数据接口、WebSocket 与看板均需携带该令牌。
	AuthToken string
	// Agent 是边缘探针身份与标签配置。
	Agent config.AgentConfig
}

// Server 是 HTTP 服务。
type Server struct {
	opts    Options
	sampler *sampler.Sampler
	ring    *history.Ring
	events  *history.EventStore
	static  *staticHandler
	ws      *wsHandler
	mux     *http.ServeMux
}

// New 创建 HTTP 服务。
func New(s *sampler.Sampler, ring *history.Ring, events *history.EventStore, webFS fs.FS, opts Options) *Server {
	srv := &Server{
		opts:    opts,
		sampler: s,
		ring:    ring,
		events:  events,
		static:  newStaticHandler(webFS),
		ws:      &wsHandler{sampler: s},
		mux:     http.NewServeMux(),
	}
	srv.routes()
	return srv
}

// Handler 返回根处理器。
func (s *Server) Handler() http.Handler { return s.mux }

// withHost 为将来的多机汇聚预留 host 维度。
//
// 当前所有数据都来自本机，因此：不传 host 或传本机标识时正常服务；
// 传入其它 host 时明确返回 400，而不是静默返回本机数据 ——
// 后者会让调用方误以为拿到了目标机器的指标，是更难排查的错误。
func (s *Server) withHost(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		host := r.URL.Query().Get("host")
		if host == "" || host == "local" {
			next(w, r)
			return
		}
		local := ""
		if snap := s.sampler.Latest(); snap != nil {
			local = snap.Host.NodeID
			if local == "" {
				local = snap.Host.Hostname
			}
		}
		if local != "" && host == local {
			next(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte("multi-host querying is not supported yet; omit ?host= or use this node's id\n"))
	}
}

func (s *Server) routes() {
	base := strings.TrimSuffix(s.opts.BasePath, "/")

	// /api/health 始终保持匿名可达，便于负载均衡与容器探活
	s.mux.HandleFunc(base+"/api/health", s.withHost(s.handleHealth))

	s.mux.Handle(base+"/api/snapshot", s.withAuth(s.withHost(s.handleSnapshot)))
	s.mux.Handle(base+"/api/history", s.withAuth(s.withHost(s.handleHistory)))
	s.mux.Handle(base+"/api/events", s.withAuth(s.withHost(s.handleEvents)))
	s.mux.Handle(base+"/api/procs", s.withAuth(s.withHost(s.handleProcs)))
	s.mux.Handle(base+"/metrics", s.withAuth(s.withHost(s.handleMetrics)))
	s.mux.Handle(base+"/ws/stream", s.withAuth(http.HandlerFunc(s.ws.ServeWS)))
	s.mux.HandleFunc(base+"/favicon.ico", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})

	if base == "" {
		s.mux.Handle("/", s.withAuth(s.static))
	} else {
		s.mux.Handle(base+"/", s.withAuth(http.StripPrefix(base, s.static)))
		s.mux.Handle(base, s.withAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, base+"/", http.StatusFound)
		})))
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	for k, val := range noCache {
		w.Header().Set(k, val)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{
		"ok":      true,
		"ts":      time.Now().Unix(),
		"version": version.Get().Version,
	})
}

// handleSnapshot 返回最近一帧快照。
//
// 注意：这里**不重新采集**，直接返回采样循环缓存的帧。
// 早期实现每次请求都重新跑一遍全量采集（40ms/次），50 个客户端轮询就能把 CPU 打满。
func (s *Server) handleSnapshot(w http.ResponseWriter, r *http.Request) {
	snap := s.sampler.Latest()
	if snap == nil {
		writeJSON(w, &collector.Snapshot{
			Procs: []collector.Proc{}, ProcsMem: []collector.Proc{},
			Events: []collector.Event{}, ActiveAlerts: []collector.ActiveAlert{},
		})
		return
	}
	writeJSON(w, snap)
}

// handleProcs 返回当前帧里的进程榜（CPU 榜 / 内存榜各一份）。
//
// 注意：这里返回的是采样循环已经缓存的 Top-N，不会重新采集。
// 因此 limit 只能在该帧已有的条数内裁剪，无法放大到超过
// collect.top_processes 配置的长度；同时这两个列表本身也在
// 每秒的 WebSocket 帧里，所以本接口并不额外节省任何带宽。
func (s *Server) handleProcs(w http.ResponseWriter, r *http.Request) {
	snap := s.sampler.Latest()
	if snap == nil {
		writeJSON(w, map[string]any{"procs": []collector.Proc{}, "procs_mem": []collector.Proc{}})
		return
	}
	sortBy := r.URL.Query().Get("sort")
	limit := 50
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 200 {
			limit = n
		}
	}

	byCPU := snap.Procs
	byMem := snap.ProcsMem
	if len(byCPU) > limit {
		byCPU = byCPU[:limit]
	}
	if len(byMem) > limit {
		byMem = byMem[:limit]
	}

	// 兼容既有调用方：sort 只决定 procs 字段取哪一份，两个列表都会返回。
	primary := byCPU
	if sortBy == "mem" {
		primary = byMem
	}
	writeJSON(w, map[string]any{"procs": primary, "procs_mem": byMem})
}

// handleEvents 返回告警事件流（倒序）。
func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 500 {
			limit = n
		}
	}
	evs := s.events.Recent(limit)
	if evs == nil {
		evs = []collector.Event{}
	}
	writeJSON(w, map[string]any{"events": evs, "total": s.events.Total()})
}

// historyRanges 是支持的时间范围档位（秒）。
var historyRanges = map[string]int{
	"5m":  300,
	"1h":  3600,
	"6h":  21600,
	"24h": 86400,
	"7d":  604800,
}

// handleHistory 返回历史序列，格式与既有实现保持一致，
// 前端无需任何改动即可切换到历史回看。
func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	rng := r.URL.Query().Get("range")
	seconds, ok := historyRanges[rng]
	if !ok {
		rng = "1h"
		seconds = historyRanges["1h"]
	}
	if s.ring == nil {
		writeJSON(w, map[string]any{"ts": []int64{}, "count": 0, "range": rng})
		return
	}
	samples, err := s.ring.QueryDownsampled(time.Now().Add(-time.Duration(seconds)*time.Second), 400)
	if err != nil {
		writeJSON(w, map[string]any{"error": err.Error(), "range": rng})
		return
	}

	// 预先按样本数分配容量，避免循环里反复扩容。
	n := len(samples)
	var (
		ts      = make([]int64, 0, n)
		cpu     = make([]float32, 0, n)
		mem     = make([]float32, 0, n)
		memUsed = make([]float64, 0, n)
		swap    = make([]float32, 0, n)
		load1   = make([]float32, 0, n)
		percore = make([][]float32, 0, n)
		brk     = make([]map[string]float64, 0, n)
		net     = make([]map[string][]float64, 0, n)
		diskio  = make([]map[string][]float64, 0, n)
	)

	// 逐核序列必须按固定下标对齐输出，不能按「值是否为 0」过滤：
	// 0% 是合法的核心占用值，按值过滤会让空闲核之后的各核整体左移，
	// 前端按索引渲染时把 CPU3 的数据画到 CPU1 上。
	// 这里统一裁掉「整个时间窗内所有采样都为 0」的尾部槽位，
	// 既保持各点下标一致，又不会带上大量空槽。
	coreCols := 0
	for _, sm := range samples {
		for i := len(sm.PerCore) - 1; i >= 0; i-- {
			if sm.PerCore[i] != 0 {
				if i+1 > coreCols {
					coreCols = i + 1
				}
				break
			}
		}
	}

	for _, sm := range samples {
		ts = append(ts, sm.TS)
		cpu = append(cpu, sm.CPU)
		mem = append(mem, sm.Mem)
		memUsed = append(memUsed, sm.MemUsed)
		swap = append(swap, sm.Swap)
		load1 = append(load1, sm.Load1)

		pc := make([]float32, coreCols)
		copy(pc, sm.PerCore[:coreCols])
		percore = append(percore, pc)

		brk = append(brk, map[string]float64{
			"busy": float64(sm.Brk[0]), "user": float64(sm.Brk[1]),
			"system": float64(sm.Brk[2]), "iowait": float64(sm.Brk[3]),
			"steal": float64(sm.Brk[4]), "idle": float64(sm.Brk[5]),
		})
		net = append(net, map[string][]float64{"total": {sm.NetRx, sm.NetTx}})
		diskio = append(diskio, map[string][]float64{"total": {sm.IOR, sm.IOW}})
	}

	writeJSON(w, map[string]any{
		"ts": ts, "cpu": cpu, "mem": mem, "mem_used": memUsed,
		"swap": swap, "load1": load1,
		"cpu_percore": percore, "cpu_brk": brk,
		"net": net, "diskio": diskio,
		"count": len(samples), "range": rng,
	})
}
