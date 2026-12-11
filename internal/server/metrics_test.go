package server

import (
	"strconv"
	"strings"
	"testing"
	"time"

	"mon/internal/collector"
	"mon/internal/config"
)

func fullTestSnapshot() *collector.Snapshot {
	return &collector.Snapshot{
		TS: float64(time.Now().Unix()),
		Host: collector.Host{
			Hostname: "node-c2-01",
			Uptime:   3600,
			BootTime: 1700000000,
		},
		CPU: collector.CPU{
			Total: 35.5,
			Cores: 2,
			Load1: 1.25,
			Breakdown: collector.Breakdown{
				Busy:   35.5,
				User:   20.0,
				System: 10.0,
				Iowait: 4.5,
				Steal:  1.0,
				Idle:   64.5,
			},
			CtxSwitchRate: 1200.5,
			PerCore: []collector.Core{
				{Busy: 40.0},
				{Busy: 31.0},
			},
		},
		Mem: collector.Mem{
			Total:     16 * 1024 * 1024 * 1024,
			Used:      8 * 1024 * 1024 * 1024,
			Available: 8 * 1024 * 1024 * 1024,
			Cached:    2 * 1024 * 1024 * 1024,
			Buffers:   512 * 1024 * 1024,
			Percent:   50.0,
		},
		Disk: collector.Disk{
			Partitions: []collector.Partition{
				{
					Device: "/dev/sda1", Mount: "/", Fstype: "ext4",
					Total: 1000, Free: 500, Percent: 50.0,
					InodeTotal: 10000, InodeFree: 8000, InodePercent: 20.0,
				},
				{
					Device: "/dev/sdb1", Mount: "/data", Fstype: "xfs",
					Total: 2000, Free: 1000, Percent: 50.0,
					InodeTotal: 20000, InodeFree: 19000, InodePercent: 5.0,
				},
			},
			IO: []collector.DiskIO{
				{
					Name: "sda", ReadBPS: 1024, WriteBPS: 2048, ReadIOPS: 12, WriteIOPS: 34,
					Busy: 25.0, AwaitMS: 2.5, InFlight: 2,
					ReadBytesTotal: 100000, WriteBytesTotal: 200000,
					ReadOpsTotal: 1200, WriteOpsTotal: 3400,
				},
				{
					Name: "sdb", ReadBPS: 512, WriteBPS: 1024, ReadIOPS: 6, WriteIOPS: 18,
					Busy: 10.0, AwaitMS: 0, InFlight: 0,
					ReadBytesTotal: 50000, WriteBytesTotal: 60000,
					ReadOpsTotal: 600, WriteOpsTotal: 1800,
				},
			},
		},
		Net: collector.Net{
			Interfaces: []collector.Iface{
				{Name: "eth0", RxTotal: 10000, TxTotal: 20000, RxBPS: 500, TxBPS: 800, ErrIn: 1, ErrOut: 2, DropIn: 3, DropOut: 4, Virtual: false},
				{Name: "eth1", RxTotal: 30000, TxTotal: 40000, RxBPS: 100, TxBPS: 200, ErrIn: 0, ErrOut: 0, DropIn: 1, DropOut: 0, Virtual: false},
			},
			TCP: map[string]int{
				"ESTABLISHED": 42,
				"TIME_WAIT":   7,
			},
			TCPTotal: 49,
		},
		Sys: collector.Sys{
			Procs:        200,
			Threads:      800,
			ProcsRunning: 3,
			ProcsBlocked: 1,
			FDUsed:       1234,
			FDMax:        65536,
		},
	}
}

func TestFormatPrometheusMetrics(t *testing.T) {
	snap := fullTestSnapshot()
	cfg := config.AgentConfig{
		Cluster: "k8s-prod-bj",
		NodeID:  "node-c2-01",
		Labels: map[string]string{
			"env":  "production",
			"tier": "backend",
		},
	}

	payload := formatPrometheusMetrics(snap, cfg, time.Second)
	text := string(payload)

	// 1. 验证必须包含 HELP 与 TYPE 声明
	for _, expectedHeader := range []string{
		"# HELP wpal_cpu_usage_ratio",
		"# TYPE wpal_cpu_usage_ratio gauge",
		"# TYPE wpal_uptime_seconds gauge",
		"# HELP node_memory_MemTotal_bytes",
		"# TYPE node_memory_MemTotal_bytes gauge",
		"# HELP node_network_receive_bytes_total",
		"# TYPE node_network_receive_bytes_total counter",
		"# HELP wpal_cpu_mode_ratio",
		"# HELP node_filesystem_files",
		"# HELP wpal_disk_busy_ratio",
		"# HELP wpal_net_tcp_connections",
		"# HELP wpal_system_fd_used",
	} {
		if !strings.Contains(text, expectedHeader) {
			t.Errorf("缺少 Prometheus 头声明: %q", expectedHeader)
		}
	}

	// 2. 验证多维标签注入与值准确性
	expectedSnippet := `wpal_cpu_usage_ratio{cluster="k8s-prod-bj",env="production",instance="node-c2-01",tier="backend"} 0.355`
	if !strings.Contains(text, expectedSnippet) {
		t.Errorf("未找到格式化后的指标行: %q\n输出全貌:\n%s", expectedSnippet, text)
	}

	// 3. 验证多核核心标签
	if !strings.Contains(text, `wpal_cpu_core_usage_ratio{cluster="k8s-prod-bj",cpu="0",env="production",instance="node-c2-01",tier="backend"} 0.4000`) {
		t.Errorf("多核 cpu 0 标签缺失或格式不正确")
	}

	// 4. 验证磁盘挂载标签使用 mountpoint
	if !strings.Contains(text, `node_filesystem_size_bytes{cluster="k8s-prod-bj",device="/dev/sda1",env="production",fstype="ext4",instance="node-c2-01",mountpoint="/",tier="backend"} 1000`) {
		t.Errorf("磁盘挂载分区标签缺失或格式不正确:\n%s", text)
	}

	// 5. 验证新增核心指标样本
	for _, snippet := range []string{
		`wpal_cpu_mode_ratio{cluster="k8s-prod-bj",env="production",instance="node-c2-01",mode="iowait",tier="backend"} 0.0450`,
		`node_memory_Cached_bytes{cluster="k8s-prod-bj",env="production",instance="node-c2-01",tier="backend"} 2147483648`,
		`wpal_filesystem_inode_usage_ratio{cluster="k8s-prod-bj",device="/dev/sda1",env="production",fstype="ext4",instance="node-c2-01",mountpoint="/",tier="backend"} 0.2000`,
		`wpal_disk_busy_ratio{cluster="k8s-prod-bj",device="sda",env="production",instance="node-c2-01",tier="backend"} 0.2500`,
		`wpal_net_tcp_connections{cluster="k8s-prod-bj",env="production",instance="node-c2-01",state="ESTABLISHED",tier="backend"} 42`,
		`wpal_system_fd_used{cluster="k8s-prod-bj",env="production",instance="node-c2-01",tier="backend"} 1234`,
		// 累计计数供外部系统按任意窗口差分，必须与速率族并存
		`wpal_disk_read_bytes_total{cluster="k8s-prod-bj",device="sda",env="production",instance="node-c2-01",tier="backend"} 100000`,
		`wpal_disk_written_bytes_total{cluster="k8s-prod-bj",device="sda",env="production",instance="node-c2-01",tier="backend"} 200000`,
		`wpal_disk_reads_total{cluster="k8s-prod-bj",device="sda",env="production",instance="node-c2-01",tier="backend"} 1200`,
		`wpal_disk_writes_total{cluster="k8s-prod-bj",device="sda",env="production",instance="node-c2-01",tier="backend"} 3400`,
		// 秒口径与在途 IO
		`wpal_disk_await_seconds{cluster="k8s-prod-bj",device="sda",env="production",instance="node-c2-01",tier="backend"} 0.0025`,
		`wpal_disk_io_in_flight{cluster="k8s-prod-bj",device="sda",env="production",instance="node-c2-01",tier="backend"} 2`,
	} {
		if !strings.Contains(text, snippet) {
			t.Errorf("缺少预期指标样本 %q", snippet)
		}
	}

	// 6. 累计计数必须声明为 counter，毫秒口径保留但标注弃用
	for _, header := range []string{
		"# TYPE wpal_disk_read_bytes_total counter",
		"# TYPE wpal_disk_written_bytes_total counter",
		"# TYPE wpal_disk_reads_total counter",
		"# TYPE wpal_disk_writes_total counter",
		"# TYPE wpal_disk_await_seconds gauge",
		"# TYPE wpal_disk_io_in_flight gauge",
	} {
		if !strings.Contains(text, header) {
			t.Errorf("缺少指标类型声明: %q", header)
		}
	}
	if !strings.Contains(text, "deprecated: use wpal_disk_await_seconds") {
		t.Error("毫秒口径应在 HELP 中标注弃用")
	}
}

// TestFormatPrometheusMetricsSelfObservability 探针自身指标必须始终输出：
// 快照年龄与自身内存是抓取端判断「抓到的数据是否还新鲜」的依据。
func TestFormatPrometheusMetricsSelfObservability(t *testing.T) {
	snap := fullTestSnapshot()
	snap.TS = float64(time.Now().Add(-30 * time.Second).Unix())
	text := string(formatPrometheusMetrics(snap, config.AgentConfig{}, 2*time.Second))

	for _, want := range []string{
		"# TYPE wpal_exporter_resident_memory_bytes gauge",
		"# TYPE wpal_exporter_goroutines gauge",
		"# TYPE wpal_snapshot_age_seconds gauge",
		`wpal_collect_interval_seconds{instance="node-c2-01"} 2`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("缺少探针自身指标: %q", want)
		}
	}

	var age float64
	found := false
	for _, line := range strings.Split(text, "\n") {
		if !strings.HasPrefix(line, "wpal_snapshot_age_seconds") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) != 2 {
			t.Fatalf("快照年龄行格式不对: %q", line)
		}
		v, err := strconv.ParseFloat(fields[1], 64)
		if err != nil {
			t.Fatalf("快照年龄不是数字: %q", line)
		}
		age, found = v, true
	}
	if !found {
		t.Fatal("未输出快照年龄")
	}
	if age < 29 || age > 120 {
		t.Fatalf("快照年龄应接近 30s，实际 %v", age)
	}
}

// TestFormatPrometheusMetricsTemps 温度族的三条规则：
// 读数全量输出；阈值族只为驱动给了阈值的传感器输出样本（写 0 会被当成 0 度阈值）；
// 列表为空（macOS / Windows、虚拟机、未挂 sysfs 的容器）时整族不输出。
func TestFormatPrometheusMetricsTemps(t *testing.T) {
	snap := fullTestSnapshot()
	snap.Temps = []collector.TempSensor{
		{Chip: "coretemp-isa-0000", Sensor: "temp1", Label: "Package id 0", Celsius: 45.5, High: 80, Crit: 100},
		{Chip: "coretemp-isa-0000", Sensor: "temp2", Label: "Core 0", Celsius: 47, Crit: 100},
		{Chip: "nvme", Sensor: "temp1", Celsius: 38.2},
	}
	text := string(formatPrometheusMetrics(snap, config.AgentConfig{}, time.Second))

	for _, want := range []string{
		"# TYPE wpal_hwmon_temp_celsius gauge",
		`wpal_hwmon_temp_celsius{chip="coretemp-isa-0000",instance="node-c2-01",label="Package id 0",sensor="temp1"} 45.5`,
		`wpal_hwmon_temp_celsius{chip="coretemp-isa-0000",instance="node-c2-01",label="Core 0",sensor="temp2"} 47.0`,
		`wpal_hwmon_temp_celsius{chip="nvme",instance="node-c2-01",sensor="temp1"} 38.2`,
		"# TYPE wpal_hwmon_temp_crit_celsius gauge",
		`wpal_hwmon_temp_crit_celsius{chip="coretemp-isa-0000",instance="node-c2-01",label="Core 0",sensor="temp2"} 100.0`,
		"# TYPE wpal_hwmon_temp_high_celsius gauge",
		`wpal_hwmon_temp_high_celsius{chip="coretemp-isa-0000",instance="node-c2-01",label="Package id 0",sensor="temp1"} 80.0`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("缺少预期温度样本 %q\n输出全貌:\n%s", want, text)
		}
	}

	// 没有阈值的传感器不得出现在阈值族里
	if strings.Contains(text, `wpal_hwmon_temp_crit_celsius{chip="nvme"`) {
		t.Error("驱动未上报临界阈值的传感器不应输出 crit 样本")
	}
	if strings.Contains(text, `wpal_hwmon_temp_high_celsius{chip="coretemp-isa-0000",instance="node-c2-01",label="Core 0"`) {
		t.Error("驱动未上报高温阈值的传感器不应输出 high 样本")
	}

	// 无温度数据时整族不输出
	emptyText := string(formatPrometheusMetrics(fullTestSnapshot(), config.AgentConfig{}, time.Second))
	if strings.Contains(emptyText, "wpal_hwmon") {
		t.Errorf("无温度数据时不应输出温度指标族:\n%s", emptyText)
	}
}

func TestFormatPrometheusMetricsExpositionOrder(t *testing.T) {
	text := string(formatPrometheusMetrics(fullTestSnapshot(), config.AgentConfig{}, time.Second))
	lines := strings.Split(strings.TrimSpace(text), "\n")

	closedFamilies := map[string]bool{}
	seenHelp := map[string]bool{}
	seenType := map[string]bool{}
	currentFamily := ""

	for i, line := range lines {
		switch {
		case strings.HasPrefix(line, "# HELP "):
			rest := strings.TrimPrefix(line, "# HELP ")
			name := strings.Fields(rest)[0]
			if currentFamily != "" && currentFamily != name {
				closedFamilies[currentFamily] = true
			}
			if closedFamilies[name] || seenHelp[name] {
				t.Fatalf("第 %d 行指标族 %q HELP 重复或交错", i+1, name)
			}
			seenHelp[name] = true
			currentFamily = name
		case strings.HasPrefix(line, "# TYPE "):
			rest := strings.TrimPrefix(line, "# TYPE ")
			name := strings.Fields(rest)[0]
			if currentFamily != name {
				t.Fatalf("第 %d 行 TYPE %q 未紧跟对应 HELP（当前族 %q）", i+1, name, currentFamily)
			}
			if seenType[name] {
				t.Fatalf("第 %d 行指标族 %q TYPE 重复", i+1, name)
			}
			seenType[name] = true
		case strings.HasPrefix(line, "#") || line == "":
			continue
		default:
			name := line
			if idx := strings.IndexAny(line, "{ "); idx >= 0 {
				name = line[:idx]
			}
			if closedFamilies[name] {
				t.Fatalf("第 %d 行指标 %q 在指标族关闭后再次出现（发生交错）", i+1, name)
			}
			if name != currentFamily {
				t.Fatalf("第 %d 行样本 %q 不属于当前指标族 %q", i+1, name, currentFamily)
			}
			if !seenHelp[name] || !seenType[name] {
				t.Fatalf("第 %d 行样本 %q 缺少前置 HELP/TYPE", i+1, name)
			}
		}
	}
}
