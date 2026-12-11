// Package collector 定义监控快照的数据契约与采集接口。
//
// 本文件是 JSON 契约的唯一真源：字段名与既有 Python 实现（monitor/app/collector.py）
// 严格一致，前端因此可以零改动复用。任何字段变更必须是"只增不减"，
// 以保证旧前端仍可工作。
package collector

import "time"

// Snapshot 是一次采样的完整快照。
type Snapshot struct {
	TS       float64 `json:"ts"`
	Host     Host    `json:"host"`
	CPU      CPU     `json:"cpu"`
	Mem      Mem     `json:"mem"`
	Disk     Disk    `json:"disk"`
	Net      Net     `json:"net"`
	Procs    []Proc  `json:"procs"`
	ProcsMem []Proc  `json:"procs_mem"`
	Sys      Sys     `json:"sys"`
	// Temps 是硬件温度传感器列表。
	//
	// 目前只有 Linux 从 /sys/class/hwmon 采集；macOS 与 Windows 没有可靠的
	// 非特权读取路径，按「平台无法提供就上报空值」的约定给空切片，
	// 前端与抓取端据此判断「这台机器没有温度数据」而不是「温度是 0」。
	Temps []TempSensor `json:"temps"`

	// 以下两字段由采样器填充，采集器保持为空切片以序列化成 [] 而非 null。
	Events       []Event       `json:"events"`
	ActiveAlerts []ActiveAlert `json:"active_alerts"`
}

// Host 主机静态信息。
type Host struct {
	Hostname string `json:"hostname"`
	Kernel   string `json:"kernel"`
	OS       string `json:"os,omitempty"`
	Arch     string `json:"arch,omitempty"`
	IP       string `json:"ip,omitempty"`
	CPUModel string `json:"cpu_model,omitempty"`
	Label    string `json:"label"`
	// NodeID 是节点唯一标识，供将来多机汇聚时区分来源。
	// 单机使用时可忽略；留空表示回退到 Hostname。
	NodeID   string  `json:"node_id"`
	Uptime   float64 `json:"uptime"`
	BootTime float64 `json:"boot_time"`
}

// Breakdown CPU 时间构成（百分比）。
type Breakdown struct {
	Busy   float64 `json:"busy"`
	User   float64 `json:"user"`
	System float64 `json:"system"`
	Iowait float64 `json:"iowait"`
	Steal  float64 `json:"steal"`
	Idle   float64 `json:"idle"`
}

// Core 单核负载。
type Core struct {
	Busy   float64 `json:"busy"`
	User   float64 `json:"user"`
	System float64 `json:"system"`
	Iowait float64 `json:"iowait"`
	Steal  float64 `json:"steal"`
}

// CPU CPU 相关指标。
type CPU struct {
	Total         float64   `json:"total"`
	Breakdown     Breakdown `json:"breakdown"`
	PerCore       []Core    `json:"percore"`
	Cores         int       `json:"cores"`
	Physical      int       `json:"physical"`
	Load1         float64   `json:"load1"`
	Load5         float64   `json:"load5"`
	Load15        float64   `json:"load15"`
	CtxSwitchRate float64   `json:"ctx_switch_rate"`
	FreqMHz       float64   `json:"freq_mhz"`
}

// Mem 内存与交换分区指标（单位：字节）。
type Mem struct {
	Total       float64 `json:"total"`
	Used        float64 `json:"used"`
	Available   float64 `json:"available"`
	Free        float64 `json:"free"`
	Percent     float64 `json:"percent"`
	Cached      float64 `json:"cached"`
	Buffers     float64 `json:"buffers"`
	Shared      float64 `json:"shared"`
	SwapTotal   float64 `json:"swap_total"`
	SwapUsed    float64 `json:"swap_used"`
	SwapFree    float64 `json:"swap_free"`
	SwapPercent float64 `json:"swap_percent"`
	// SwapInRate / SwapOutRate 为每秒换入/换出字节数（用于区分静态历史占用与活跃内存抖动）。
	SwapInRate  float64 `json:"swap_in_rate"`
	SwapOutRate float64 `json:"swap_out_rate"`
}

// Partition 挂载点容量与 inode 使用情况。
type Partition struct {
	Device       string  `json:"device"`
	Mount        string  `json:"mount"`
	Fstype       string  `json:"fstype"`
	Total        uint64  `json:"total"`
	Used         uint64  `json:"used"`
	Free         uint64  `json:"free"`
	Percent      float64 `json:"percent"`
	InodePercent float64 `json:"inode_percent"`
	InodeTotal   uint64  `json:"inode_total"`
	InodeFree    uint64  `json:"inode_free"`
}

// DiskIO 单块设备的 IO 速率与饱和度。
type DiskIO struct {
	Name      string  `json:"name"`
	ReadBPS   float64 `json:"read_bps"`
	WriteBPS  float64 `json:"write_bps"`
	ReadIOPS  float64 `json:"read_iops"`
	WriteIOPS float64 `json:"write_iops"`
	Busy      float64 `json:"busy"`
	AwaitMS   float64 `json:"await_ms"`
	InFlight  uint64  `json:"in_flight"`

	// 以下四项是自开机起的累计计数（单调递增，设备复位或换盘时归零）。
	// 速率字段是采集器按自身采样间隔算好的瞬时值，窗口固定为一个采集周期，
	// 外部系统要按任意窗口聚合时应当对累计计数做差分。
	ReadBytesTotal  uint64 `json:"read_bytes_total"`
	WriteBytesTotal uint64 `json:"write_bytes_total"`
	ReadOpsTotal    uint64 `json:"read_ops_total"`
	WriteOpsTotal   uint64 `json:"write_ops_total"`
}

// Disk 磁盘分区与 IO 汇总。
type Disk struct {
	Partitions []Partition `json:"partitions"`
	IO         []DiskIO    `json:"io"`
}

// Iface 单个网卡的流量计数。
type Iface struct {
	Name      string  `json:"name"`
	RxBPS     float64 `json:"rx_bps"`
	TxBPS     float64 `json:"tx_bps"`
	RxPPS     float64 `json:"rx_pps"`
	TxPPS     float64 `json:"tx_pps"`
	RxTotal   uint64  `json:"rx_total"`
	TxTotal   uint64  `json:"tx_total"`
	ErrIn     uint64  `json:"err_in"`
	ErrOut    uint64  `json:"err_out"`
	DropIn    uint64  `json:"drop_in"`
	DropOut   uint64  `json:"drop_out"`
	SpeedMbps int     `json:"speed_mbps"`
	Virtual   bool    `json:"virtual"`
}

// Net 网络流量与 TCP 连接状态。
type Net struct {
	Interfaces []Iface        `json:"interfaces"`
	TCP        map[string]int `json:"tcp"`
	TCPTotal   int            `json:"tcp_total"`
}

// Proc 单个进程的信息。
type Proc struct {
	PID     int     `json:"pid"`
	Name    string  `json:"name"`
	User    string  `json:"user"`
	Status  string  `json:"status"`
	CPU     float64 `json:"cpu"`
	RSS     uint64  `json:"rss"`
	MemPct  float64 `json:"mem_pct"`
	Threads int     `json:"threads"`
	Cmd     string  `json:"cmd"`
}

// Sys 系统级健康指标。
type Sys struct {
	Procs            int     `json:"procs"`
	Threads          int     `json:"threads"`
	ProcsRunning     int     `json:"procs_running"`
	ProcsBlocked     int     `json:"procs_blocked"`
	FDUsed           int     `json:"fd_used"`
	FDMax            int     `json:"fd_max"`
	Entropy          float64 `json:"entropy"`
	ProcessesStarted int     `json:"processes_started"`
	PSICPU           float64 `json:"psi_cpu"`
	PSIMem           float64 `json:"psi_mem"`
	PSIIO            float64 `json:"psi_io"`
}

// TempSensor 单个硬件温度传感器。
//
// 字段语义对齐 hwmon：chip 是芯片名（/sys/class/hwmon/hwmonN/name），
// sensor 是该芯片下的传感器编号（tempN），两者组合在一台机器内唯一。
type TempSensor struct {
	Chip   string `json:"chip"`
	Sensor string `json:"sensor"`
	// Label 是驱动提供的人类可读名称（如 "Core 0"、"Package id 0"），没有则为空。
	Label string `json:"label"`
	// Celsius 是当前温度（摄氏度）。
	Celsius float64 `json:"celsius"`
	// High / Crit 是驱动上报的高温与临界阈值（摄氏度）。
	//
	// 驱动没有暴露对应 sysfs 文件时为 0，含义是「无阈值」而不是「0 度」，
	// 使用方必须先判断是否大于 0 再拿它做比较。
	High float64 `json:"high"`
	Crit float64 `json:"crit"`
}

// Event 一条告警事件。
type Event struct {
	ID           int64          `json:"id"`
	TS           float64        `json:"ts"`
	Key          string         `json:"key"`
	Label        string         `json:"label"`
	LabelKey     string         `json:"label_key"`
	Level        string         `json:"level"`
	Status       string         `json:"status"`
	Value        float64        `json:"value"`
	Unit         string         `json:"unit"`
	Detail       string         `json:"detail"`
	DetailKey    string         `json:"detail_key,omitempty"`
	DetailParams map[string]any `json:"detail_params,omitempty"`
}

// ActiveAlert 当前处于触发状态的告警。
type ActiveAlert struct {
	Key      string  `json:"key"`
	Label    string  `json:"label"`
	LabelKey string  `json:"label_key"`
	Level    string  `json:"level"`
	Value    float64 `json:"value"`
	Unit     string  `json:"unit"`
	Source   string  `json:"source"`
	// Detail / DetailKey / DetailParams 供前端渲染详情（可为空）。
	Detail       string         `json:"detail,omitempty"`
	DetailKey    string         `json:"detail_key,omitempty"`
	DetailParams map[string]any `json:"detail_params,omitempty"`
}

// Options 采集器配置。
type Options struct {
	// HostRoot 是宿主根目录的挂载点（容器场景用，如 /host/root）；
	// 裸机部署留空即可，此时直接使用真实路径。
	HostRoot string
	// Label 覆盖展示用的主机名。
	Label string
	// TopProcesses 进程榜长度（CPU 榜与内存榜各取前 N）。
	TopProcesses int
	// IncludeVirtualNics 是否统计 docker0/veth/br-* 等虚拟网卡。
	IncludeVirtualNics bool
	// SkipProcessDetails 跳过进程榜明细，只保留进程数与线程数这类聚合值。
	//
	// 供 Headless 探针模式使用：Prometheus 端点只导出进程/线程总数，
	// 并不导出 Top-N 进程列表，因此没有必要枚举、排序并补全命令行。
	SkipProcessDetails bool

	// NodeID 是节点唯一标识，用于将来多机汇聚时区分数据来源。
	// 留空时依次回退到系统 machine-id、hostname。
	NodeID string

	// ProcessInterval 是进程榜的采样间隔（温档）。
	//
	// 采集分三档：热档每帧都采（CPU/内存/磁盘/网卡吞吐），
	// 温档按本间隔采（进程榜排名），冷档按 SlowInterval 采（TCP 状态、线程数）。
	// 进程榜之所以不需要秒级：排名变化远慢于 1Hz，而枚举全表在 macOS 上
	// 需要 fork ps 子进程，是全场最贵的采集项之一。
	ProcessInterval time.Duration
	// SlowInterval 是冷档采样间隔（TCP 连接状态、线程数）。
	SlowInterval time.Duration
}

// Collector 采集器接口。
type Collector interface {
	// Collect 采集一次快照。
	Collect() (*Snapshot, error)
	// Close 释放资源。
	Close() error
}

// New 按当前平台创建采集器。
func New(opts Options) Collector {
	if opts.TopProcesses <= 0 {
		opts.TopProcesses = 15
	}
	// 分档采样的默认值，与 config 层默认保持一致的语义：
	// 热档由调用方的采样循环决定，这里只兜底温/冷档。
	if opts.ProcessInterval <= 0 {
		opts.ProcessInterval = 3 * time.Second
	}
	if opts.SlowInterval <= 0 {
		opts.SlowInterval = 10 * time.Second
	}
	return newCollector(opts)
}
