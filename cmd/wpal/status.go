package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"time"

	"mon/internal/alerts"
	"mon/internal/collector"
	"mon/internal/config"
	"mon/internal/version"
)

// runStatus 在终端快速采样并输出本机实时资源摘要（无需启动后台守护进程）。
func runStatus(args []string) int {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	var (
		cfgPath  = fs.String("config", "", "配置文件路径（YAML）")
		topProcs = fs.Int("top", 5, "进程榜显示条数")
		hostRoot = fs.String("host-root", "", "宿主根目录挂载点（容器场景）")
		wait     = fs.Duration("wait", 500*time.Millisecond, "两帧采样间隔（用于计算 CPU 与流量速率）")
		asJSON   = fs.Bool("json", false, "以 JSON 输出原始快照")
	)
	if err := fs.Parse(args); err != nil {
		return 2
	}

	cfg, err := config.Load(*cfgPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "配置错误: %v\n", err)
		return 1
	}
	if *hostRoot != "" {
		cfg.Collect.HostRoot = *hostRoot
	}
	topN := *topProcs
	if topN <= 0 {
		topN = 5
	}

	col := collector.New(collector.Options{
		HostRoot:           cfg.Collect.HostRoot,
		Label:              cfg.Collect.Label,
		TopProcesses:       topN,
		IncludeVirtualNics: cfg.Collect.IncludeVirtualNics,
		NodeID:             cfg.Agent.NodeID,
		ProcessInterval:    time.Millisecond,
		SlowInterval:       time.Millisecond,
	})
	defer col.Close()

	// 先采一帧预热差分基准，等待 wait 后采第二帧以获得准确的 CPU / 网卡 / 磁盘速率
	snap, err := col.Collect()
	if err != nil {
		fmt.Fprintf(os.Stderr, "采集失败: %v\n", err)
		return 1
	}
	if *wait > 0 {
		time.Sleep(*wait)
		if second, err := col.Collect(); err == nil {
			snap = second
		}
	}

	if *asJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(snap); err != nil {
			fmt.Fprintf(os.Stderr, "输出失败: %v\n", err)
			return 1
		}
		return 0
	}

	renderStatus(os.Stdout, snap, buildRules(cfg), topN)
	return 0
}

type statusAlert struct {
	level string
	label string
	value float64
	unit  string
}

func evaluateInstantAlerts(snap *collector.Snapshot, rules []alerts.Rule) []statusAlert {
	var out []statusAlert
	for _, r := range rules {
		if r.Extract == nil {
			continue
		}
		v := r.Extract(snap)
		level := ""
		if v >= r.Crit {
			level = "CRIT"
		} else if v >= r.Warn {
			level = "WARN"
		}
		if level != "" {
			label := r.Label
			if label == "" {
				label = r.Key
			}
			out = append(out, statusAlert{level: level, label: label, value: v, unit: r.Unit})
		}
	}
	return out
}

// renderStatus 将单帧快照格式化为紧凑、对齐的终端摘要。
func renderStatus(w io.Writer, snap *collector.Snapshot, rules []alerts.Rule, topN int) {
	if snap == nil {
		fmt.Fprintln(w, "暂无采集数据")
		return
	}
	if topN <= 0 {
		topN = 5
	}

	host := snap.Host.Label
	if host == "" {
		host = snap.Host.Hostname
	}
	if host == "" {
		host = "localhost"
	}

	fmt.Fprintf(w, "Wpal %s · %s (%s) · 运行 %s\n",
		version.Get().Version, host, snap.Host.Kernel, fmtDurationSec(snap.Host.Uptime))
	fmt.Fprintln(w, strings.Repeat("-", 72))

	// CPU & Load
	fmt.Fprintf(w, "CPU   : %5.1f%%  (%d cores)  user %.1f%%  sys %.1f%%  iowait %.1f%%  steal %.1f%%\n",
		snap.CPU.Total, snap.CPU.Cores,
		snap.CPU.Breakdown.User, snap.CPU.Breakdown.System,
		snap.CPU.Breakdown.Iowait, snap.CPU.Breakdown.Steal)
	fmt.Fprintf(w, "Load  : %.2f / %.2f / %.2f  (ctx %.0f/s)\n",
		snap.CPU.Load1, snap.CPU.Load5, snap.CPU.Load15, snap.CPU.CtxSwitchRate)

	// Memory & Swap
	fmt.Fprintf(w, "Mem   : %5.1f%%  used %s / %s  avail %s  cache %s\n",
		snap.Mem.Percent,
		fmtBytes(snap.Mem.Used), fmtBytes(snap.Mem.Total),
		fmtBytes(snap.Mem.Available), fmtBytes(snap.Mem.Cached+snap.Mem.Buffers))
	if snap.Mem.SwapTotal > 0 {
		fmt.Fprintf(w, "Swap  : %5.1f%%  used %s / %s\n",
			snap.Mem.SwapPercent, fmtBytes(snap.Mem.SwapUsed), fmtBytes(snap.Mem.SwapTotal))
	}

	// 系统调度与句柄
	if snap.Sys.FDMax > 0 || snap.Sys.Procs > 0 {
		fmt.Fprintf(w, "Sys   : procs %d (run %d, blk %d)  threads %d",
			snap.Sys.Procs, snap.Sys.ProcsRunning, snap.Sys.ProcsBlocked, snap.Sys.Threads)
		if snap.Sys.FDMax > 0 {
			fmt.Fprintf(w, "  fd %d/%d", snap.Sys.FDUsed, snap.Sys.FDMax)
		}
		fmt.Fprintln(w)
	}

	// 磁盘挂载点
	if len(snap.Disk.Partitions) > 0 {
		parts := append([]collector.Partition(nil), snap.Disk.Partitions...)
		sort.Slice(parts, func(i, j int) bool { return parts[i].Percent > parts[j].Percent })
		limit := len(parts)
		if limit > 5 {
			limit = 5
		}
		fmt.Fprintln(w, "Disk  :")
		for _, p := range parts[:limit] {
			ino := ""
			if p.InodeTotal > 0 {
				ino = fmt.Sprintf("  inode %.1f%%", p.InodePercent)
			}
			fmt.Fprintf(w, "  %-18s %5.1f%%  free %8s / %-8s%s\n",
				truncateStr(p.Mount, 18), p.Percent,
				fmtBytes(float64(p.Free)), fmtBytes(float64(p.Total)), ino)
		}
	}

	// 网络吞吐与 TCP 连接状态
	if len(snap.Net.Interfaces) > 0 || snap.Net.TCPTotal > 0 {
		fmt.Fprintf(w, "Net   : tcp %d (estab %d, tw %d)\n",
			snap.Net.TCPTotal, snap.Net.TCP["ESTABLISHED"], snap.Net.TCP["TIME_WAIT"])
		limit := len(snap.Net.Interfaces)
		if limit > 3 {
			limit = 3
		}
		for _, iface := range snap.Net.Interfaces[:limit] {
			fmt.Fprintf(w, "  %-14s RX %10s/s  TX %10s/s\n",
				truncateStr(iface.Name, 14), fmtBytes(iface.RxBPS), fmtBytes(iface.TxBPS))
		}
	}

	// Top 进程
	if len(snap.Procs) > 0 {
		limit := len(snap.Procs)
		if limit > topN {
			limit = topN
		}
		fmt.Fprintf(w, "Top CPU (%d):\n", limit)
		for _, p := range snap.Procs[:limit] {
			fmt.Fprintf(w, "  #%-6d %-18s CPU %5.1f%%  RSS %8s  %s\n",
				p.PID, truncateStr(p.Name, 18), p.CPU, fmtBytes(float64(p.RSS)), truncateStr(p.User, 12))
		}
	}

	// 健康结论
	alertsHit := evaluateInstantAlerts(snap, rules)
	fmt.Fprintln(w, strings.Repeat("-", 72))
	if len(alertsHit) == 0 {
		fmt.Fprintln(w, "Health: OK (所有指标处于正常阈值内)")
		return
	}
	fmt.Fprintf(w, "Health: %d 项指标超出阈值:\n", len(alertsHit))
	for _, a := range alertsHit {
		unit := a.unit
		if unit == "" {
			unit = "%"
		}
		fmt.Fprintf(w, "  [%s] %s: %.1f%s\n", a.level, a.label, a.value, unit)
	}
}

func fmtBytes(b float64) string {
	if b < 0 {
		b = 0
	}
	units := []string{"B", "KiB", "MiB", "GiB", "TiB"}
	i := 0
	for b >= 1024 && i < len(units)-1 {
		b /= 1024
		i++
	}
	if i == 0 {
		return fmt.Sprintf("%.0f %s", b, units[i])
	}
	return fmt.Sprintf("%.1f %s", b, units[i])
}

func fmtDurationSec(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	s := int64(sec)
	d := s / 86400
	h := (s % 86400) / 3600
	m := (s % 3600) / 60
	if d > 0 {
		return fmt.Sprintf("%dd %dh%02dm", d, h, m)
	}
	return fmt.Sprintf("%dh%02dm%02ds", h, m, s%60)
}

func truncateStr(s string, max int) string {
	if max <= 0 {
		return ""
	}
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	if max <= 1 {
		return string(r[:max])
	}
	return string(r[:max-1]) + "…"
}
