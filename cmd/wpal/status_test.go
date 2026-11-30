package main

import (
	"bytes"
	"strings"
	"testing"

	"mon/internal/collector"
	"mon/internal/config"
)

func TestRenderStatusHealthyAndAlerts(t *testing.T) {
	cfg := config.Default()
	rules := buildRules(cfg)

	healthy := &collector.Snapshot{
		Host: collector.Host{Hostname: "srv-01", Kernel: "6.8.0", Uptime: 90061},
		CPU: collector.CPU{
			Total: 18.5, Cores: 4, Load1: 0.42, Load5: 0.35, Load15: 0.28,
			Breakdown: collector.Breakdown{User: 12.0, System: 5.0, Iowait: 1.5},
		},
		Mem: collector.Mem{
			Total: 16 * 1024 * 1024 * 1024, Used: 4 * 1024 * 1024 * 1024,
			Available: 12 * 1024 * 1024 * 1024, Percent: 25.0,
		},
		Disk: collector.Disk{
			Partitions: []collector.Partition{
				{Mount: "/", Percent: 40.0, Free: 60 * 1024 * 1024 * 1024, Total: 100 * 1024 * 1024 * 1024, InodePercent: 5.2, InodeTotal: 1000},
			},
		},
		Net: collector.Net{
			Interfaces: []collector.Iface{{Name: "eth0", RxBPS: 2048, TxBPS: 4096}},
			TCP:        map[string]int{"ESTABLISHED": 12, "TIME_WAIT": 3},
			TCPTotal:   15,
		},
		Procs: []collector.Proc{
			{PID: 42, Name: "wpal", CPU: 1.2, RSS: 12 * 1024 * 1024, User: "wpal"},
		},
		Sys: collector.Sys{Procs: 120, Threads: 350, ProcsRunning: 1, FDUsed: 500, FDMax: 65536},
	}

	var buf bytes.Buffer
	renderStatus(&buf, healthy, rules, 5)
	out := buf.String()
	for _, want := range []string{"srv-01", "18.5%", "eth0", "#42", "Health: OK"} {
		if !strings.Contains(out, want) {
			t.Errorf("正常摘要缺少 %q:\n%s", want, out)
		}
	}

	// 超阈场景应显示 WARN / CRIT 列表
	hot := *healthy
	hot.CPU.Total = 95.0
	hot.Mem.Percent = 88.0
	buf.Reset()
	renderStatus(&buf, &hot, rules, 5)
	hotOut := buf.String()
	for _, want := range []string{"[CRIT]", "[WARN]", "95.0%", "88.0%"} {
		if !strings.Contains(hotOut, want) {
			t.Errorf("告警摘要缺少 %q:\n%s", want, hotOut)
		}
	}
}
