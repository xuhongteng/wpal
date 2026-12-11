//go:build linux

package collector

import (
	"bufio"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// clockTicks 是 /proc 中 CPU 时间片的频率（USER_HZ）。Linux 内核固定为 100。
const clockTicks = 100

type cpuTimes struct {
	user, nice, system, idle, iowait, irq, softirq, steal float64
}

func (c cpuTimes) sub(o cpuTimes) cpuTimes {
	return cpuTimes{
		user: c.user - o.user, nice: c.nice - o.nice,
		system: c.system - o.system, idle: c.idle - o.idle,
		iowait: c.iowait - o.iowait, irq: c.irq - o.irq,
		softirq: c.softirq - o.softirq, steal: c.steal - o.steal,
	}
}

// pct 把时间片差值换算成百分比构成。
//
// 口径与 psutil 保持一致：total 不含 guest/guest_nice（内核已在 user/nice 中计过），
// busy = (total - idle) / total。
func (c cpuTimes) pct() Breakdown {
	total := c.user + c.nice + c.system + c.idle + c.iowait + c.irq + c.softirq + c.steal
	if total <= 0 {
		return Breakdown{Busy: 0, Idle: 100}
	}
	return Breakdown{
		Busy:   round2(100 * (total - c.idle) / total),
		User:   round2(100 * (c.user + c.nice) / total),
		System: round2(100 * (c.system + c.irq + c.softirq) / total),
		Iowait: round2(100 * c.iowait / total),
		Steal:  round2(100 * c.steal / total),
		Idle:   round2(100 * c.idle / total),
	}
}

type linuxCollector struct {
	opts Options

	prevCPU  []cpuTimes
	prevDisk map[string]diskCounter
	prevNet  map[string]netCounter
	prevProc map[int]procTimes
	prevCtxt float64
	prevAt   time.Time

	pageSize  int64
	uidNames  map[int]string
	diskMajor map[string]bool // major:minor -> 整盘
	nicSpeed  map[string]int  // 网卡名 -> 链路速率(Mbps)，负值表示已探测且不可用

	// 主机静态画像在初始化时采集一次并缓存，避免每帧重复读盘解析。
	osName    string
	cpuModel  string
	primaryIP string

	prevSwapIn  uint64
	prevSwapOut uint64
	hasPrevSwap bool

	// 温档（进程榜）缓存：到点才重新枚举，其余帧复用上次结果。
	procAt          time.Time
	cachedProcs     []Proc
	cachedProcsMem  []Proc
	cachedProcCount int
	cachedThreads   int

	// 冷档缓存：TCP 连接状态与硬件温度。
	slowAt         time.Time
	cachedTCP      map[string]int
	cachedTCPTotal int
	cachedTemps    []TempSensor
}

func newCollector(opts Options) Collector {
	if opts.HostRoot == "" {
		// 容器中若按约定将宿主根挂载在 /host/root，则自动启用映射，无需额外传参。
		opts.HostRoot = detectHostRoot("/host/root")
	}
	c := &linuxCollector{
		opts:           opts,
		prevDisk:       map[string]diskCounter{},
		prevNet:        map[string]netCounter{},
		prevProc:       map[int]procTimes{},
		uidNames:       map[int]string{},
		diskMajor:      map[string]bool{},
		nicSpeed:       map[string]int{},
		cachedProcs:    []Proc{},
		cachedProcsMem: []Proc{},
		cachedTemps:    []TempSensor{},
		pageSize:       int64(os.Getpagesize()),
		prevAt:         time.Now(),
		primaryIP:      detectPrimaryIP(),
	}
	c.osName = c.readOSName()
	c.cpuModel = c.readCPUModel()
	return c
}

func (c *linuxCollector) Close() error { return nil }

// procPath 返回 procfs 路径（容器内可通过 MON_PROC_ROOT 指向宿主 procfs）。
func (c *linuxCollector) procPath(elems ...string) string {
	root := os.Getenv("MON_PROC_ROOT")
	if root == "" {
		root = "/proc"
	}
	return filepath.Join(append([]string{root}, elems...)...)
}

// sysPath 返回 sysfs 路径（容器内可通过 MON_SYS_ROOT 指向宿主 sysfs）。
func (c *linuxCollector) sysPath(elems ...string) string {
	root := os.Getenv("MON_SYS_ROOT")
	if root == "" {
		root = "/sys"
	}
	return filepath.Join(append([]string{root}, elems...)...)
}

func (c *linuxCollector) Collect() (*Snapshot, error) {
	now := time.Now()
	dt := now.Sub(c.prevAt).Seconds()
	if dt <= 0 {
		dt = 1
	}

	snap := &Snapshot{
		TS:           float64(now.UnixNano()) / 1e9,
		Procs:        []Proc{},
		ProcsMem:     []Proc{},
		Temps:        []TempSensor{},
		Events:       []Event{},
		ActiveAlerts: []ActiveAlert{},
	}

	// ---- 热档：每帧都采 ----
	snap.Host = c.collectHost(now)
	snap.CPU = c.collectCPU(now, dt)
	snap.Mem = c.collectMem(dt)
	snap.Disk = c.collectDisk(dt)
	snap.Net = c.collectNet(dt) // 只含网卡吞吐，TCP 由冷档补

	// ---- 温档：进程榜 ----
	//
	// 进程榜不需要秒级：排名变化远慢于 1Hz，而枚举全表要为每个进程
	// 读取 /proc/<pid> 下的多个文件，进程多时同样不便宜。
	if shouldSample(c.procAt, now, c.opts.ProcessInterval) {
		if c.opts.SkipProcessDetails {
			// Headless 探针不需要进程榜明细，仅保留进程数与线程数，省去 cmdline 与排序开销。
			procs, threads := c.collectProcCounts()
			c.cachedProcs = []Proc{}
			c.cachedProcsMem = []Proc{}
			c.cachedProcCount = procs
			c.cachedThreads = threads
		} else {
			// 差分间隔用上次进程采样的实际间隔，不能用主循环 dt，
			// 否则占比会被降频比例稀释。见 sampleDelta 的说明。
			procDt := sampleDelta(c.procAt, now, c.opts.ProcessInterval)
			byCPU, byMem, procs, threads := c.collectProcs(procDt, snap.Mem.Total)
			c.cachedProcs, c.cachedProcsMem = byCPU, byMem
			c.cachedProcCount = procs
			c.cachedThreads = threads
		}
		c.procAt = now
	}
	snap.Procs, snap.ProcsMem = c.cachedProcs, c.cachedProcsMem

	// ---- 冷档：TCP 连接状态与硬件温度 ----
	//
	// 需要遍历 /proc/net/tcp 与 tcp6 全部条目，连接数多时开销可观，
	// 而它只用于界面上的一行连接数提示。
	// 温度同理：热惯性决定了它变化很慢，而枚举 hwmon 要读几十个小文件。
	if shouldSample(c.slowAt, now, c.opts.SlowInterval) {
		c.cachedTCP = c.collectTCP()
		total := 0
		for _, v := range c.cachedTCP {
			total += v
		}
		c.cachedTCPTotal = total
		c.cachedTemps = c.collectTemps()
		c.slowAt = now
	}
	snap.Net.TCP, snap.Net.TCPTotal = c.cachedTCP, c.cachedTCPTotal
	snap.Temps = c.cachedTemps

	snap.Sys = c.collectSys(c.cachedThreads, snap.CPU)

	c.prevAt = now
	return snap, nil
}

// ---------------------------------------------------------------- 主机信息

func (c *linuxCollector) collectHost(now time.Time) Host {
	hostname, _ := os.Hostname()
	kernel := "unknown"
	var uts syscall.Utsname
	if err := syscall.Uname(&uts); err == nil {
		kernel = charsToString(uts.Release[:])
	}
	uptime := 0.0
	if b, err := os.ReadFile(c.procPath("uptime")); err == nil {
		f := strings.Fields(string(b))
		if len(f) > 0 {
			uptime, _ = strconv.ParseFloat(f[0], 64)
		}
	}
	return Host{
		Hostname: hostname,
		Kernel:   kernel,
		OS:       c.osName,
		Arch:     runtime.GOARCH,
		IP:       c.primaryIP,
		CPUModel: c.cpuModel,
		Label:    c.opts.Label,
		NodeID:   resolveNodeID(c.opts.NodeID, hostname),
		Uptime:   uptime,
		BootTime: float64(now.Unix()) - uptime,
	}
}

func (c *linuxCollector) readOSName() string {
	paths := []string{"/etc/os-release"}
	if c.opts.HostRoot != "" {
		paths = append([]string{filepath.Join(c.opts.HostRoot, "etc", "os-release")}, paths...)
	}
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(line, "PRETTY_NAME=") {
				v := strings.TrimPrefix(line, "PRETTY_NAME=")
				v = strings.Trim(strings.TrimSpace(v), `"'`)
				if v != "" {
					return v
				}
			}
		}
	}
	return "Linux"
}

func (c *linuxCollector) readCPUModel() string {
	f, err := os.Open(c.procPath("cpuinfo"))
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "model name") || strings.HasPrefix(line, "Model") {
			if parts := strings.SplitN(line, ":", 2); len(parts) == 2 {
				if v := strings.TrimSpace(parts[1]); v != "" {
					return v
				}
			}
		}
	}
	return ""
}

func charsToString(ch []int8) string {
	b := make([]byte, 0, len(ch))
	for _, v := range ch {
		if v == 0 {
			break
		}
		b = append(b, byte(v))
	}
	return string(b)
}

// ---------------------------------------------------------------- CPU

func (c *linuxCollector) collectCPU(now time.Time, dt float64) CPU {
	agg, cores, ctxt, _, _, _ := c.readProcStat()

	// 与上一次采样做差得到占比
	prev := c.prevCPU
	cur := append([]cpuTimes{agg}, cores...)
	c.prevCPU = cur

	total := Breakdown{}
	if len(prev) == len(cur) && len(cur) > 0 {
		total = cur[0].sub(prev[0]).pct()
	} else {
		total = Breakdown{Idle: 100}
	}

	percore := make([]Core, 0, len(cores))
	for i := range cores {
		var p Breakdown
		if i+1 < len(prev) {
			p = cur[i+1].sub(prev[i+1]).pct()
		} else {
			p = Breakdown{Idle: 100}
		}
		percore = append(percore, Core{
			Busy: p.Busy, User: p.User, System: p.System,
			Iowait: p.Iowait, Steal: p.Steal,
		})
	}

	ctxRate := 0.0
	if c.prevCtxt > 0 && ctxt > c.prevCtxt {
		ctxRate = round1((ctxt - c.prevCtxt) / dt)
	}
	c.prevCtxt = ctxt

	load1, load5, load15 := c.readLoadavg()

	return CPU{
		Total:         total.Busy,
		Breakdown:     total,
		PerCore:       percore,
		Cores:         len(cores),
		Physical:      physicalCores(),
		Load1:         load1,
		Load5:         load5,
		Load15:        load15,
		CtxSwitchRate: ctxRate,
		FreqMHz:       c.readCPUFreq(),
	}
}

// readProcStat 解析 /proc/stat：CPU 总量、每核、上下文切换、可运行/阻塞进程数。
func (c *linuxCollector) readProcStat() (agg cpuTimes, cores []cpuTimes, ctxt float64, running, blocked, started int) {
	f, err := os.Open(c.procPath("stat"))
	if err != nil {
		return
	}
	defer f.Close()

	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "cpu "):
			agg = parseCPUFields(strings.Fields(line[4:]))
		case strings.HasPrefix(line, "cpu"):
			rest := line[3:]
			sp := strings.IndexAny(rest, " \t")
			if sp < 0 {
				continue
			}
			// 只有 cpuN 才是单核
			if _, err := strconv.Atoi(rest[:sp]); err != nil {
				continue
			}
			cores = append(cores, parseCPUFields(strings.Fields(rest[sp:])))
		case strings.HasPrefix(line, "ctxt "):
			ctxt, _ = strconv.ParseFloat(strings.TrimSpace(line[5:]), 64)
		case strings.HasPrefix(line, "processes "):
			started, _ = strconv.Atoi(strings.TrimSpace(line[10:]))
		case strings.HasPrefix(line, "procs_running "):
			running, _ = strconv.Atoi(strings.TrimSpace(line[14:]))
		case strings.HasPrefix(line, "procs_blocked "):
			blocked, _ = strconv.Atoi(strings.TrimSpace(line[14:]))
		}
	}
	return
}

func parseCPUFields(f []string) cpuTimes {
	get := func(i int) float64 {
		if i < len(f) {
			v, _ := strconv.ParseFloat(f[i], 64)
			return v
		}
		return 0
	}
	return cpuTimes{
		user: get(0), nice: get(1), system: get(2), idle: get(3),
		iowait: get(4), irq: get(5), softirq: get(6), steal: get(7),
	}
}

func (c *linuxCollector) readLoadavg() (l1, l5, l15 float64) {
	b, err := os.ReadFile(c.procPath("loadavg"))
	if err != nil {
		return
	}
	f := strings.Fields(string(b))
	if len(f) >= 3 {
		l1, _ = strconv.ParseFloat(f[0], 64)
		l5, _ = strconv.ParseFloat(f[1], 64)
		l15, _ = strconv.ParseFloat(f[2], 64)
	}
	return
}

// readCPUFreq 读取当前 CPU 频率（MHz）。虚拟机通常不提供，返回 0。
func (c *linuxCollector) readCPUFreq() float64 {
	f, err := os.Open(c.procPath("cpuinfo"))
	if err != nil {
		return 0
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	var sum float64
	var n int
	for sc.Scan() {
		line := sc.Text()
		if !strings.HasPrefix(line, "cpu MHz") {
			continue
		}
		parts := strings.Split(line, ":")
		if len(parts) < 2 {
			continue
		}
		v, err := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
		if err == nil {
			sum += v
			n++
		}
	}
	if n == 0 {
		return 0
	}
	return round1(sum / float64(n))
}

// physicalCores 通过 cpuinfo 的 core id / physical id 组合估算物理核数。
func physicalCores() int {
	b, err := os.ReadFile("/proc/cpuinfo")
	if err != nil {
		return 0
	}
	seen := map[string]bool{}
	phys, core := "", ""
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "physical id") {
			phys = strings.TrimSpace(strings.SplitN(line, ":", 2)[1])
		}
		if strings.HasPrefix(line, "core id") {
			core = strings.TrimSpace(strings.SplitN(line, ":", 2)[1])
			if phys != "" && core != "" {
				seen[phys+"/"+core] = true
			}
		}
	}
	if len(seen) == 0 {
		return 0
	}
	return len(seen)
}

// ---------------------------------------------------------------- 内存

// collectMem 解析 /proc/meminfo 与 /proc/vmstat 换页计数。
//
// 口径与 psutil 一致：used = total - available，percent = (total-avail)/total 取 1 位小数。
func (c *linuxCollector) collectMem(dt float64) Mem {
	mems := map[string]uint64{}
	f, err := os.Open(c.procPath("meminfo"))
	if err != nil {
		return Mem{}
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 2 {
			continue
		}
		v, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil {
			continue
		}
		mems[fields[0]] = v * 1024
	}
	kb := func(k string) uint64 { return mems[k] }

	total := kb("MemTotal:")
	free := kb("MemFree:")
	buffers := kb("Buffers:")
	cached := kb("Cached:") + kb("SReclaimable:")
	shared := kb("Shmem:")

	avail, ok := mems["MemAvailable:"]
	if !ok {
		avail = free + buffers + cached
	}
	if avail > total {
		avail = free
	}
	used := total - avail
	percent := 0.0
	if total > 0 {
		percent = round1(float64(total-avail) / float64(total) * 100)
	}

	swapTotal := kb("SwapTotal:")
	swapFree := kb("SwapFree:")
	swapUsed := swapTotal - swapFree
	swapPct := 0.0
	if swapTotal > 0 {
		swapPct = round1(float64(swapUsed) / float64(swapTotal) * 100)
	}
	swapInRate, swapOutRate := c.collectSwapPaging(dt)

	return Mem{
		Total:       float64(total),
		Used:        float64(used),
		Available:   float64(avail),
		Free:        float64(free),
		Percent:     percent,
		Cached:      float64(cached),
		Buffers:     float64(buffers),
		Shared:      float64(shared),
		SwapTotal:   float64(swapTotal),
		SwapUsed:    float64(swapUsed),
		SwapFree:    float64(swapFree),
		SwapPercent: swapPct,
		SwapInRate:  swapInRate,
		SwapOutRate: swapOutRate,
	}
}

func (c *linuxCollector) collectSwapPaging(dt float64) (inRate, outRate float64) {
	f, err := os.Open(c.procPath("vmstat"))
	if err != nil {
		return 0, 0
	}
	defer f.Close()

	var pswpin, pswpout uint64
	var gotIn, gotOut bool
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 2 {
			continue
		}
		switch fields[0] {
		case "pswpin":
			pswpin, _ = strconv.ParseUint(fields[1], 10, 64)
			gotIn = true
		case "pswpout":
			pswpout, _ = strconv.ParseUint(fields[1], 10, 64)
			gotOut = true
		}
		if gotIn && gotOut {
			break
		}
	}
	if !gotIn && !gotOut {
		return 0, 0
	}
	if c.hasPrevSwap && dt > 0 {
		if pswpin >= c.prevSwapIn {
			inRate = round1(float64(pswpin-c.prevSwapIn) * float64(c.pageSize) / dt)
		}
		if pswpout >= c.prevSwapOut {
			outRate = round1(float64(pswpout-c.prevSwapOut) * float64(c.pageSize) / dt)
		}
	}
	c.prevSwapIn = pswpin
	c.prevSwapOut = pswpout
	c.hasPrevSwap = true
	return inRate, outRate
}

// ---------------------------------------------------------------- 系统

func (c *linuxCollector) collectSys(threads int, cpu CPU) Sys {
	_, _, _, running, blocked, started := c.readProcStat()
	_ = cpu

	fdUsed, fdMax := 0, 0
	if b, err := os.ReadFile(c.procPath("sys/fs/file-nr")); err == nil {
		f := strings.Fields(string(b))
		if len(f) >= 3 {
			alloc, _ := strconv.Atoi(f[0])
			unused, _ := strconv.Atoi(f[1])
			fdUsed = alloc - unused
			fdMax, _ = strconv.Atoi(f[2])
		}
	}
	entropy := 0.0
	if b, err := os.ReadFile(c.procPath("sys/kernel/random/entropy_avail")); err == nil {
		entropy, _ = strconv.ParseFloat(strings.TrimSpace(string(b)), 64)
	}

	return Sys{
		Procs:            c.cachedProcCount,
		Threads:          threads,
		ProcsRunning:     running,
		ProcsBlocked:     blocked,
		FDUsed:           fdUsed,
		FDMax:            fdMax,
		Entropy:          entropy,
		ProcessesStarted: started,
		PSICPU:           c.readPSISomeAvg10("cpu"),
		PSIMem:           c.readPSISomeAvg10("memory"),
		PSIIO:            c.readPSISomeAvg10("io"),
	}
}

// readPSISomeAvg10 解析 /proc/pressure/<kind> 首行的 some avg10 数值；
// 内核未启用 PSI 时静默返回 0，保证老内核与容器兼容。
func (c *linuxCollector) readPSISomeAvg10(kind string) float64 {
	b, err := os.ReadFile(c.procPath("pressure", kind))
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(b), "\n") {
		if !strings.HasPrefix(line, "some ") {
			continue
		}
		for _, f := range strings.Fields(line) {
			if strings.HasPrefix(f, "avg10=") {
				v, err := strconv.ParseFloat(strings.TrimPrefix(f, "avg10="), 64)
				if err == nil {
					return round2(v)
				}
			}
		}
	}
	return 0
}
