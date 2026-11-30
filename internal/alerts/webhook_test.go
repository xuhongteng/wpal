package alerts

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"mon/internal/collector"
)

func TestWebhookNotifierDeliversPayload(t *testing.T) {
	var (
		mu       sync.Mutex
		received []WebhookPayload
		gotAuth  string
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var p WebhookPayload
		if err := json.Unmarshal(body, &p); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		gotAuth = r.Header.Get("X-Hook-Secret")
		received = append(received, p)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	n := NewWebhookNotifier(WebhookOptions{
		URL:     srv.URL,
		Timeout: 2 * time.Second,
		Headers: map[string]string{"X-Hook-Secret": "top-secret"},
		Cluster: "prod-bj",
	})

	s := &collector.Snapshot{
		Host: collector.Host{
			Hostname: "web-01",
			NodeID:   "node-web-01",
			Label:    "边缘网关-01",
		},
	}
	evs := []collector.Event{
		{
			ID:     1,
			Key:    "cpu",
			Label:  "CPU 使用率",
			Level:  "critical",
			Status: "firing",
			Value:  96.5,
			Unit:   "%",
			Detail: "load1 8.4 / 4 核",
		},
	}

	n.Notify(s, evs)
	n.Close()

	mu.Lock()
	defer mu.Unlock()
	if len(received) != 1 {
		t.Fatalf("期望收到 1 条 Webhook，实际 %d 条", len(received))
	}
	got := received[0]
	if gotAuth != "top-secret" {
		t.Errorf("自定义请求头未透传: %q", gotAuth)
	}
	if got.Source != "wpal" || got.NodeID != "node-web-01" || got.Cluster != "prod-bj" {
		t.Errorf("载荷元信息不对: %+v", got)
	}
	if got.Event.Key != "cpu" || got.Event.Level != "critical" {
		t.Errorf("事件字段不对: %+v", got.Event)
	}
	if !strings.Contains(got.Text, "[Wpal][CRITICAL]") || !strings.Contains(got.Text, "prod-bj/边缘网关-01") {
		t.Errorf("Text 摘要格式不对: %q", got.Text)
	}
}

func TestWebhookNotifierHandlesFailureAndDoubleClose(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	n := NewWebhookNotifier(WebhookOptions{
		URL:     srv.URL,
		Timeout: time.Second,
	})
	n.Notify(&collector.Snapshot{}, []collector.Event{{Key: "mem", Level: "warning", Status: "firing", Value: 88}})
	n.Close()
	// 关闭后再次 Notify 与重复 Close 不应 panic
	n.Notify(&collector.Snapshot{}, []collector.Event{{Key: "mem", Level: "warning", Status: "resolved", Value: 50}})
	n.Close()
}
