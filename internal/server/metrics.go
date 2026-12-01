package server

import (
	"bytes"
	"net/http"
	"sort"
	"strconv"

	"mon/internal/collector"
	"mon/internal/config"
	"mon/internal/version"
)

// formatPrometheusMetrics 将当前采样快照格式化为标准 Prometheus 文本行协议 (version 0.0.4)。
//
// 设计原则：
//  1. 零第三方依赖：不引入重量级 Prometheus SDK，纯依靠 bytes.Buffer 与 strconv 实现；
//  2. 严格按 metric family 分组输出：每个指标族先输出 HELP/TYPE，再连续输出全部样本行，绝不交错；
//  3. 命名契约对齐官方 Prometheus node_exporter，并导出服务器排障所需的细分指标。
func formatPrometheusMetrics(snap *collector.Snapshot, cfg config.AgentConfig) []byte {
	if snap == nil {
		return []byte("# wpal: no snapshot available yet\n")
	}

	var buf bytes.Buffer
	buf.Grow(8192)

	// 构建全局固定标签：instance、cluster 以及用户配置的自定义标签
	globalLabels := make(map[string]string, len(cfg.Labels)+2)
	for k, v := range cfg.Labels {
		globalLabels[k] = v
	}
	if cfg.Cluster != "" {
		globalLabels["cluster"] = cfg.Cluster
	}
	nodeID := cfg.NodeID
	if nodeID == "" {
		nodeID = snap.Host.NodeID
	}
	if nodeID == "" {
		nodeID = snap.Host.Hostname
	}
	if nodeID != "" {
		globalLabels["instance"] = nodeID
	}

	writeMetric := func(name, help, mtype string, val float64, extraLabels map[string]string) {
		writeHeader(&buf, name, help, mtype)
		writeSample(&buf, name, globalLabels, extraLabels, strconv.FormatFloat(val, 'f', -1, 64))
	}

	// 1. 节点与版本元信息
	ver := version.Get()
	writeMetric("wpal_build_info", "Build and version information for Wpal agent", "gauge", 1, map[string]string{
		"version": ver.Version,
		"commit":  ver.Commit,
		"go":      ver.Go,
		"os":      ver.OS,
		"arch":    ver.Arch,
	})

	if snap.Host.Uptime > 0 {
		writeMetric("node_boot_time_seconds", "Node boot time in seconds since epoch", "gauge", snap.Host.BootTime, nil)
		writeMetric("wpal_uptime_seconds", "Number of seconds since host booted", "gauge", snap.Host.Uptime, nil)
	}

	// 2. CPU 负载、模式分解与核心利用率
	writeMetric("wpal_cpu_usage_ratio", "Total CPU usage ratio (0.0 - 1.0)", "gauge", snap.CPU.Total/100.0, nil)
	writeMetric("wpal_cpu_cores", "Total logical CPU cores", "gauge", float64(snap.CPU.Cores), nil)
	writeMetric("wpal_cpu_ctx_switches_per_second", "Context switches per second", "gauge", snap.CPU.CtxSwitchRate, nil)
	writeMetric("node_load1", "1 minute load average", "gauge", snap.CPU.Load1, nil)
	writeMetric("node_load5", "5 minute load average", "gauge", snap.CPU.Load5, nil)
	writeMetric("node_load15", "15 minute load average", "gauge", snap.CPU.Load15, nil)

	writeHeader(&buf, "wpal_cpu_mode_ratio", "CPU time ratio by mode (0.0 - 1.0)", "gauge")
	for _, mode := range []struct {
		name string
		val  float64
	}{
		{"user", snap.CPU.Breakdown.User},
		{"system", snap.CPU.Breakdown.System},
		{"iowait", snap.CPU.Breakdown.Iowait},
		{"steal", snap.CPU.Breakdown.Steal},
		{"idle", snap.CPU.Breakdown.Idle},
	} {
		writeSample(&buf, "wpal_cpu_mode_ratio", globalLabels, map[string]string{"mode": mode.name},
			strconv.FormatFloat(mode.val/100.0, 'f', 4, 64))
	}

	if len(snap.CPU.PerCore) > 0 {
		writeHeader(&buf, "wpal_cpu_core_usage_ratio", "Per-core CPU usage ratio (0.0 - 1.0)", "gauge")
		for i, c := range snap.CPU.PerCore {
			writeSample(&buf, "wpal_cpu_core_usage_ratio", globalLabels, map[string]string{"cpu": strconv.Itoa(i)},
				strconv.FormatFloat(c.Busy/100.0, 'f', 4, 64))
		}
	}

	// 3. 内存与交换区指标（字节）
	writeMetric("node_memory_MemTotal_bytes", "Total memory in bytes", "gauge", snap.Mem.Total, nil)
	writeMetric("node_memory_MemUsed_bytes", "Used memory in bytes", "gauge", snap.Mem.Used, nil)
	writeMetric("node_memory_MemAvailable_bytes", "Available memory in bytes", "gauge", snap.Mem.Available, nil)
	writeMetric("node_memory_MemFree_bytes", "Free memory in bytes", "gauge", snap.Mem.Free, nil)
	writeMetric("node_memory_Cached_bytes", "Page cache memory in bytes", "gauge", snap.Mem.Cached, nil)
	writeMetric("node_memory_Buffers_bytes", "Block device buffers memory in bytes", "gauge", snap.Mem.Buffers, nil)
	writeMetric("wpal_memory_usage_ratio", "Memory usage ratio (0.0 - 1.0)", "gauge", snap.Mem.Percent/100.0, nil)

	if snap.Mem.SwapTotal > 0 {
		writeMetric("node_memory_SwapTotal_bytes", "Total swap in bytes", "gauge", snap.Mem.SwapTotal, nil)
		writeMetric("node_memory_SwapUsed_bytes", "Used swap in bytes", "gauge", snap.Mem.SwapUsed, nil)
		writeMetric("node_memory_SwapFree_bytes", "Free swap in bytes", "gauge", snap.Mem.SwapFree, nil)
	}

	// 4. 磁盘挂载点容量与 Inode（每个指标族独立循环，避免样本交错导致严格解析器报错）
	if len(snap.Disk.Partitions) > 0 {
		partLabels := func(p collector.Partition) map[string]string {
			return map[string]string{
				"device":     p.Device,
				"mountpoint": p.Mount,
				"fstype":     p.Fstype,
			}
		}

		writeHeader(&buf, "node_filesystem_size_bytes", "Filesystem size in bytes", "gauge")
		for _, p := range snap.Disk.Partitions {
			writeSample(&buf, "node_filesystem_size_bytes", globalLabels, partLabels(p), strconv.FormatUint(p.Total, 10))
		}

		writeHeader(&buf, "node_filesystem_free_bytes", "Filesystem free space in bytes", "gauge")
		for _, p := range snap.Disk.Partitions {
			writeSample(&buf, "node_filesystem_free_bytes", globalLabels, partLabels(p), strconv.FormatUint(p.Free, 10))
		}

		writeHeader(&buf, "node_filesystem_avail_bytes", "Filesystem space available to non-root users in bytes", "gauge")
		for _, p := range snap.Disk.Partitions {
			writeSample(&buf, "node_filesystem_avail_bytes", globalLabels, partLabels(p), strconv.FormatUint(p.Free, 10))
		}

		writeHeader(&buf, "node_filesystem_usage_ratio", "Filesystem usage ratio (0.0 - 1.0)", "gauge")
		for _, p := range snap.Disk.Partitions {
			writeSample(&buf, "node_filesystem_usage_ratio", globalLabels, partLabels(p),
				strconv.FormatFloat(p.Percent/100.0, 'f', 4, 64))
		}

		var inodeParts []collector.Partition
		for _, p := range snap.Disk.Partitions {
			if p.InodeTotal > 0 {
				inodeParts = append(inodeParts, p)
			}
		}
		if len(inodeParts) > 0 {
			writeHeader(&buf, "node_filesystem_files", "Filesystem total file nodes", "gauge")
			for _, p := range inodeParts {
				writeSample(&buf, "node_filesystem_files", globalLabels, partLabels(p), strconv.FormatUint(p.InodeTotal, 10))
			}

			writeHeader(&buf, "node_filesystem_files_free", "Filesystem free file nodes", "gauge")
			for _, p := range inodeParts {
				writeSample(&buf, "node_filesystem_files_free", globalLabels, partLabels(p), strconv.FormatUint(p.InodeFree, 10))
			}

			writeHeader(&buf, "wpal_filesystem_inode_usage_ratio", "Filesystem inode usage ratio (0.0 - 1.0)", "gauge")
			for _, p := range inodeParts {
				writeSample(&buf, "wpal_filesystem_inode_usage_ratio", globalLabels, partLabels(p),
					strconv.FormatFloat(p.InodePercent/100.0, 'f', 4, 64))
			}
		}
	}

	// 5. 磁盘设备 I/O 速率、IOPS 与繁忙度
	if len(snap.Disk.IO) > 0 {
		writeHeader(&buf, "node_disk_read_bytes_per_second", "Disk read throughput in bytes/s", "gauge")
		for _, d := range snap.Disk.IO {
			writeSample(&buf, "node_disk_read_bytes_per_second", globalLabels, map[string]string{"device": d.Name},
				strconv.FormatFloat(d.ReadBPS, 'f', 2, 64))
		}

		writeHeader(&buf, "node_disk_written_bytes_per_second", "Disk write throughput in bytes/s", "gauge")
		for _, d := range snap.Disk.IO {
			writeSample(&buf, "node_disk_written_bytes_per_second", globalLabels, map[string]string{"device": d.Name},
				strconv.FormatFloat(d.WriteBPS, 'f', 2, 64))
		}

		writeHeader(&buf, "node_disk_reads_per_second", "Disk read operations per second", "gauge")
		for _, d := range snap.Disk.IO {
			writeSample(&buf, "node_disk_reads_per_second", globalLabels, map[string]string{"device": d.Name},
				strconv.FormatFloat(d.ReadIOPS, 'f', 2, 64))
		}

		writeHeader(&buf, "node_disk_writes_per_second", "Disk write operations per second", "gauge")
		for _, d := range snap.Disk.IO {
			writeSample(&buf, "node_disk_writes_per_second", globalLabels, map[string]string{"device": d.Name},
				strconv.FormatFloat(d.WriteIOPS, 'f', 2, 64))
		}

		writeHeader(&buf, "wpal_disk_busy_ratio", "Disk device busy ratio (0.0 - 1.0)", "gauge")
		for _, d := range snap.Disk.IO {
			writeSample(&buf, "wpal_disk_busy_ratio", globalLabels, map[string]string{"device": d.Name},
				strconv.FormatFloat(d.Busy/100.0, 'f', 4, 64))
		}

		writeHeader(&buf, "wpal_disk_await_ms", "Average disk I/O wait latency in milliseconds", "gauge")
		for _, d := range snap.Disk.IO {
			writeSample(&buf, "wpal_disk_await_ms", globalLabels, map[string]string{"device": d.Name},
				strconv.FormatFloat(d.AwaitMS, 'f', 2, 64))
		}
	}

	// 6. 网络接口流量、错误丢包与 TCP 状态分布
	if len(snap.Net.Interfaces) > 0 {
		ifaceLabels := func(iface collector.Iface) map[string]string {
			return map[string]string{
				"device":  iface.Name,
				"virtual": strconv.FormatBool(iface.Virtual),
			}
		}

		writeHeader(&buf, "node_network_receive_bytes_total", "Total received network traffic in bytes", "counter")
		for _, iface := range snap.Net.Interfaces {
			writeSample(&buf, "node_network_receive_bytes_total", globalLabels, ifaceLabels(iface), strconv.FormatUint(iface.RxTotal, 10))
		}

		writeHeader(&buf, "node_network_transmit_bytes_total", "Total transmitted network traffic in bytes", "counter")
		for _, iface := range snap.Net.Interfaces {
			writeSample(&buf, "node_network_transmit_bytes_total", globalLabels, ifaceLabels(iface), strconv.FormatUint(iface.TxTotal, 10))
		}

		writeHeader(&buf, "node_network_receive_errs_total", "Total network receive errors", "counter")
		for _, iface := range snap.Net.Interfaces {
			writeSample(&buf, "node_network_receive_errs_total", globalLabels, ifaceLabels(iface), strconv.FormatUint(iface.ErrIn, 10))
		}

		writeHeader(&buf, "node_network_transmit_errs_total", "Total network transmit errors", "counter")
		for _, iface := range snap.Net.Interfaces {
			writeSample(&buf, "node_network_transmit_errs_total", globalLabels, ifaceLabels(iface), strconv.FormatUint(iface.ErrOut, 10))
		}

		writeHeader(&buf, "node_network_receive_drop_total", "Total received network packets dropped", "counter")
		for _, iface := range snap.Net.Interfaces {
			writeSample(&buf, "node_network_receive_drop_total", globalLabels, ifaceLabels(iface), strconv.FormatUint(iface.DropIn, 10))
		}

		writeHeader(&buf, "node_network_transmit_drop_total", "Total transmitted network packets dropped", "counter")
		for _, iface := range snap.Net.Interfaces {
			writeSample(&buf, "node_network_transmit_drop_total", globalLabels, ifaceLabels(iface), strconv.FormatUint(iface.DropOut, 10))
		}

		writeHeader(&buf, "wpal_network_receive_bytes_per_second", "Network receive speed in bytes/s", "gauge")
		for _, iface := range snap.Net.Interfaces {
			writeSample(&buf, "wpal_network_receive_bytes_per_second", globalLabels, ifaceLabels(iface),
				strconv.FormatFloat(iface.RxBPS, 'f', 2, 64))
		}

		writeHeader(&buf, "wpal_network_transmit_bytes_per_second", "Network transmit speed in bytes/s", "gauge")
		for _, iface := range snap.Net.Interfaces {
			writeSample(&buf, "wpal_network_transmit_bytes_per_second", globalLabels, ifaceLabels(iface),
				strconv.FormatFloat(iface.TxBPS, 'f', 2, 64))
		}
	}

	writeMetric("wpal_net_tcp_connections_total", "Total number of TCP sockets", "gauge", float64(snap.Net.TCPTotal), nil)
	if len(snap.Net.TCP) > 0 {
		states := make([]string, 0, len(snap.Net.TCP))
		for st := range snap.Net.TCP {
			states = append(states, st)
		}
		sort.Strings(states)

		writeHeader(&buf, "wpal_net_tcp_connections", "Number of TCP sockets by state", "gauge")
		for _, st := range states {
			writeSample(&buf, "wpal_net_tcp_connections", globalLabels, map[string]string{"state": st},
				strconv.Itoa(snap.Net.TCP[st]))
		}
	}

	// 7. 系统级进程、线程与句柄指标
	writeMetric("wpal_system_processes", "Total number of processes", "gauge", float64(snap.Sys.Procs), nil)
	writeMetric("wpal_system_threads", "Total number of threads", "gauge", float64(snap.Sys.Threads), nil)
	writeMetric("wpal_system_procs_running", "Number of runnable processes", "gauge", float64(snap.Sys.ProcsRunning), nil)
	writeMetric("wpal_system_procs_blocked", "Number of processes blocked waiting for I/O", "gauge", float64(snap.Sys.ProcsBlocked), nil)
	writeMetric("wpal_system_fd_used", "Number of allocated file descriptors", "gauge", float64(snap.Sys.FDUsed), nil)
	writeMetric("wpal_system_fd_max", "Maximum number of file descriptors", "gauge", float64(snap.Sys.FDMax), nil)
	writeMetric("wpal_psi_cpu_some_avg10", "Linux PSI CPU some avg10 percentage", "gauge", snap.Sys.PSICPU, nil)
	writeMetric("wpal_psi_memory_some_avg10", "Linux PSI memory some avg10 percentage", "gauge", snap.Sys.PSIMem, nil)
	writeMetric("wpal_psi_io_some_avg10", "Linux PSI I/O some avg10 percentage", "gauge", snap.Sys.PSIIO, nil)

	return buf.Bytes()
}

func writeHeader(buf *bytes.Buffer, name, help, mtype string) {
	buf.WriteString("# HELP ")
	buf.WriteString(name)
	buf.WriteByte(' ')
	buf.WriteString(help)
	buf.WriteByte('\n')

	buf.WriteString("# TYPE ")
	buf.WriteString(name)
	buf.WriteByte(' ')
	buf.WriteString(mtype)
	buf.WriteByte('\n')
}

func writeSample(buf *bytes.Buffer, name string, global, extra map[string]string, val string) {
	buf.WriteString(name)
	writeLabels(buf, global, extra)
	buf.WriteByte(' ')
	buf.WriteString(val)
	buf.WriteByte('\n')
}

// writeLabels 将多个 map 的标签合并并按键名升序格式化输出为 {k1="v1",k2="v2"}
func writeLabels(buf *bytes.Buffer, global, extra map[string]string) {
	if len(global) == 0 && len(extra) == 0 {
		return
	}

	keys := make([]string, 0, len(global)+len(extra))
	merged := make(map[string]string, len(global)+len(extra))
	for k, v := range global {
		if v != "" {
			keys = append(keys, k)
			merged[k] = v
		}
	}
	for k, v := range extra {
		if v != "" {
			if _, exists := merged[k]; !exists {
				keys = append(keys, k)
			}
			merged[k] = v
		}
	}
	sort.Strings(keys)

	buf.WriteByte('{')
	for i, k := range keys {
		if i > 0 {
			buf.WriteByte(',')
		}
		buf.WriteString(k)
		buf.WriteString("=\"")
		escapeLabelValue(buf, merged[k])
		buf.WriteByte('"')
	}
	buf.WriteByte('}')
}

// escapeLabelValue 对标签值进行 Prometheus 规范转义（转义反斜杠、双引号和换行符）
func escapeLabelValue(buf *bytes.Buffer, s string) {
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch c {
		case '\\':
			buf.WriteString(`\\`)
		case '"':
			buf.WriteString(`\"`)
		case '\n':
			buf.WriteString(`\n`)
		default:
			buf.WriteByte(c)
		}
	}
}

// handleMetrics 处理 /metrics 的 HTTP 请求，输出 Prometheus 文本指标。
func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")

	snap := s.sampler.Latest()
	payload := formatPrometheusMetrics(snap, s.opts.Agent)
	_, _ = w.Write(payload)
}
