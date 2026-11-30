package alerts

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"mon/internal/collector"
)

// Notifier 是告警事件的异步通知出口。
type Notifier interface {
	// Notify 将新产生的告警或恢复事件投入异步发送队列，不得阻塞采样循环。
	Notify(snap *collector.Snapshot, events []collector.Event)
	// Close 停止后台发送协程并等待已入队事件排空。
	Close()
}

// WebhookOptions 是 Webhook 通知器的配置项。
type WebhookOptions struct {
	URL     string
	Timeout time.Duration
	Headers map[string]string
	Cluster string
}

// WebhookPayload 是发送给外部 Webhook 的标准 JSON 载荷。
//
// 同时提供结构化字段（便于自建平台解析）和人类可读的 Text 摘要（可直接对接飞书/钉钉/企微等机器人）。
type WebhookPayload struct {
	Source   string          `json:"source"`
	NodeID   string          `json:"node_id"`
	Hostname string          `json:"hostname"`
	Label    string          `json:"label,omitempty"`
	Cluster  string          `json:"cluster,omitempty"`
	Event    collector.Event `json:"event"`
	Text     string          `json:"text"`
}

// WebhookNotifier 通过标准库 net/http 异步向指定 URL 推送告警事件。
type WebhookNotifier struct {
	url     string
	headers map[string]string
	cluster string
	client  *http.Client

	mu     sync.Mutex
	closed bool
	ch     chan WebhookPayload
	done   chan struct{}
	once   sync.Once
}

// NewWebhookNotifier 创建异步 Webhook 通知器并启动后台发送协程。
func NewWebhookNotifier(opts WebhookOptions) *WebhookNotifier {
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	headers := make(map[string]string, len(opts.Headers))
	for k, v := range opts.Headers {
		headers[k] = v
	}
	w := &WebhookNotifier{
		url:     opts.URL,
		headers: headers,
		cluster: opts.Cluster,
		client:  &http.Client{Timeout: timeout},
		// 有界队列：避免目标服务长期不可达时内存无限积压
		ch:   make(chan WebhookPayload, 64),
		done: make(chan struct{}),
	}
	go w.worker()
	return w
}

// Notify 将事件封装并投入发送队列；队列满或已关闭时直接丢弃，绝不阻塞主采样循环。
func (w *WebhookNotifier) Notify(snap *collector.Snapshot, events []collector.Event) {
	if len(events) == 0 || w.url == "" {
		return
	}
	var hostname, nodeID, label string
	if snap != nil {
		hostname = snap.Host.Hostname
		nodeID = snap.Host.NodeID
		label = snap.Host.Label
	}
	if nodeID == "" {
		nodeID = hostname
	}
	displayHost := label
	if displayHost == "" {
		displayHost = hostname
	}
	if displayHost == "" {
		displayHost = nodeID
	}

	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	for _, ev := range events {
		payload := WebhookPayload{
			Source:   "wpal",
			NodeID:   nodeID,
			Hostname: hostname,
			Label:    label,
			Cluster:  w.cluster,
			Event:    ev,
			Text:     formatWebhookText(displayHost, w.cluster, ev),
		}
		select {
		case w.ch <- payload:
		default:
			log.Printf("wpal webhook 队列已满，丢弃事件 key=%s status=%s", ev.Key, ev.Status)
		}
	}
}

func formatWebhookText(host, cluster string, ev collector.Event) string {
	target := host
	if cluster != "" && host != "" {
		target = cluster + "/" + host
	} else if cluster != "" {
		target = cluster
	}
	unit := ev.Unit
	if unit == "" {
		unit = "%"
	}
	title := ev.Label
	if title == "" {
		title = ev.Key
	}
	state := strings.ToUpper(ev.Status)
	if ev.Status == "firing" && ev.Level != "" {
		state = strings.ToUpper(ev.Level)
	}
	if ev.Detail != "" {
		return fmt.Sprintf("[Wpal][%s] %s: %s %.1f%s (%s)", state, target, title, ev.Value, unit, ev.Detail)
	}
	return fmt.Sprintf("[Wpal][%s] %s: %s %.1f%s", state, target, title, ev.Value, unit)
}

func (w *WebhookNotifier) worker() {
	defer close(w.done)
	for payload := range w.ch {
		w.sendOne(payload)
	}
}

func (w *WebhookNotifier) sendOne(payload WebhookPayload) {
	body, err := json.Marshal(payload)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), w.client.Timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.url, bytes.NewReader(body))
	if err != nil {
		log.Printf("wpal webhook 构造请求失败: %v", err)
		return
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("User-Agent", "wpal-webhook/1.0")
	for k, v := range w.headers {
		req.Header.Set(k, v)
	}

	resp, err := w.client.Do(req)
	if err != nil {
		log.Printf("wpal webhook 发送失败: %v", err)
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("wpal webhook 返回非 2xx 状态码: %d", resp.StatusCode)
	}
}

// Close 关闭发送队列并等待后台协程排空（最多等待 3 秒，防止慢服务端拖住进程退出）。
func (w *WebhookNotifier) Close() {
	w.once.Do(func() {
		w.mu.Lock()
		w.closed = true
		close(w.ch)
		w.mu.Unlock()
	})
	select {
	case <-w.done:
	case <-time.After(3 * time.Second):
	}
}
