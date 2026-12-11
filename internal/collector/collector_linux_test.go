//go:build linux

package collector

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 本文件只放 Linux 专属实现的单元测试。
// cpuTimes / parseCPUFields / parseProcStat / majorMinor / unescapeMount
// 都定义在带 //go:build linux 的源文件里，因此这些用例不能在
// macOS / Windows 上编译。

func TestCPUTimesPct(t *testing.T) {
	// 100 个 jiffy：60 user + 20 nice + 10 system + 10 idle
	d := cpuTimes{user: 60, nice: 20, system: 10, idle: 10}
	p := d.pct()
	if math.Abs(p.Busy-90) > 0.01 {
		t.Errorf("busy 应为 90，得到 %v", p.Busy)
	}
	if math.Abs(p.User-80) > 0.01 {
		t.Errorf("user 应为 80（user+nice），得到 %v", p.User)
	}
	if math.Abs(p.System-10) > 0.01 {
		t.Errorf("system 应为 10，得到 %v", p.System)
	}
	if math.Abs(p.Idle-10) > 0.01 {
		t.Errorf("idle 应为 10，得到 %v", p.Idle)
	}
	// 各部分之和应为 100
	sum := p.Busy + p.Idle + p.Iowait + p.Steal
	if math.Abs(sum-100) > 0.05 {
		t.Errorf("各部分之和应为 100，得到 %v", sum)
	}
}

func TestCPUTimesPctZeroDelta(t *testing.T) {
	p := cpuTimes{}.pct()
	if p.Busy != 0 || p.Idle != 100 {
		t.Errorf("零增量应返回 busy=0 idle=100，得到 %+v", p)
	}
}

func TestCPUTimesPctExcludesGuest(t *testing.T) {
	// guest / guest_nice 在内核里已计入 user / nice，psutil 单独列出。
	// 本实现刻意不设这两个字段，因此 total 天然不含 guest，不会重复计数。
	d := cpuTimes{user: 50, idle: 50}
	p := d.pct()
	if math.Abs(p.Busy-50) > 0.01 {
		t.Errorf("busy 应为 50，得到 %v", p.Busy)
	}
	if math.Abs(p.User-50) > 0.01 {
		t.Errorf("user 应为 50，得到 %v", p.User)
	}
}

func TestParseCPUFields(t *testing.T) {
	got := parseCPUFields([]string{"1", "2", "3", "4", "5", "6", "7", "8", "9", "10"})
	want := cpuTimes{user: 1, nice: 2, system: 3, idle: 4, iowait: 5, irq: 6, softirq: 7, steal: 8}
	if got != want {
		t.Errorf("解析结果不对: %+v", got)
	}
	// 字段不足时应补零而不是 panic
	short := parseCPUFields([]string{"1"})
	if short.user != 1 || short.idle != 0 {
		t.Errorf("缺字段时应补零，得到 %+v", short)
	}
}

func TestParseProcStat(t *testing.T) {
	// 真实格式：pid (comm with spaces) state ppid ...
	raw := "1234 (my proc) S 1 1234 1234 0 -1 4194560 100 0 0 0 " +
		"500 250 0 0 20 0 5 0 1000 2000000 500 18446744073709551615"
	st, ok := parseProcStat(raw)
	if !ok {
		t.Fatal("应解析成功")
	}
	if st.name != "my proc" {
		t.Errorf("进程名应为 'my proc'，得到 %q", st.name)
	}
	if st.state != "S" {
		t.Errorf("state 应为 S，得到 %q", st.state)
	}
	if st.utime != 500 || st.stime != 250 {
		t.Errorf("utime/stime 应为 500/250，得到 %v/%v", st.utime, st.stime)
	}
	if st.threads != 5 {
		t.Errorf("线程数应为 5，得到 %v", st.threads)
	}
	if st.rss != 500 {
		t.Errorf("rss 应为 500，得到 %v", st.rss)
	}
}

func TestParseProcStatInvalid(t *testing.T) {
	if _, ok := parseProcStat("garbage"); ok {
		t.Error("非法输入应返回 false")
	}
	if _, ok := parseProcStat("1 (x) S 1"); ok {
		t.Error("字段不足应返回 false")
	}
}

func TestMajorMinor(t *testing.T) {
	// Linux dev_t 编码：major = (dev >> 8) & 0xfff, minor = (dev & 0xff) | ((dev >> 12) & 0xfff00)
	// major 254 minor 3 → dev = 3 | (254 << 8) = 65027
	maj, min := majorMinor(65027)
	if maj != 254 || min != 3 {
		t.Errorf("期望 254:3，得到 %d:%d", maj, min)
	}
	maj, min = majorMinor(1)
	if maj != 0 || min != 1 {
		t.Errorf("期望 0:1，得到 %d:%d", maj, min)
	}
}

func TestUnescapeMount(t *testing.T) {
	cases := map[string]string{
		"/mnt/my\\040disk": "/mnt/my disk",
		"/plain":           "/plain",
		"/a\\011b":         "/a\tb",
	}
	for in, want := range cases {
		if got := unescapeMount(in); got != want {
			t.Errorf("unescapeMount(%q) = %q，期望 %q", in, got, want)
		}
	}
}

func TestCollectIfacesFirstSampleZeroRate(t *testing.T) {
	procDir := t.TempDir()
	netDir := filepath.Join(procDir, "net")
	if err := os.MkdirAll(netDir, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MON_PROC_ROOT", procDir)

	writeNetDev := func(rxBytes, rxPkts, txBytes, txPkts uint64) {
		content := fmt.Sprintf(
			"Inter-|   Receive                                                |  Transmit\n"+
				" face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n"+
				"  eth0: %d %d 1 2 0 0 0 0 %d %d 3 4 0 0 0 0\n",
			rxBytes, rxPkts, txBytes, txPkts,
		)
		if err := os.WriteFile(filepath.Join(netDir, "dev"), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	c := &linuxCollector{
		prevNet: map[string]netCounter{},
	}

	// 首次采样有很大的历史累计值，但速率必须为 0，不能产生尖刺
	writeNetDev(1000000000, 1000000, 2000000000, 2000000)
	first := c.collectIfaces(1.0)
	if len(first) != 1 {
		t.Fatalf("期望 1 张网卡，得到 %d", len(first))
	}
	if first[0].RxBPS != 0 || first[0].TxBPS != 0 || first[0].RxPPS != 0 || first[0].TxPPS != 0 {
		t.Fatalf("首次采样速率应全为 0，得到 %+v", first[0])
	}
	if first[0].RxTotal != 1000000000 || first[0].ErrIn != 1 || first[0].DropOut != 4 {
		t.Fatalf("首次采样累计计数与错误丢包字段不正确: %+v", first[0])
	}

	// 第二次采样应正确按增量计算速率
	writeNetDev(1000002000, 1000010, 2000004000, 2000020)
	second := c.collectIfaces(2.0)
	if len(second) != 1 {
		t.Fatalf("期望 1 张网卡，得到 %d", len(second))
	}
	if second[0].RxBPS != 1000 || second[0].TxBPS != 2000 || second[0].RxPPS != 5 || second[0].TxPPS != 10 {
		t.Fatalf("第二次采样速率不对: %+v", second[0])
	}
}

func TestCollectProcsTwoPhaseAndSkipDetails(t *testing.T) {
	procDir := t.TempDir()
	t.Setenv("MON_PROC_ROOT", procDir)

	writeProc := func(pid int, comm string, utime, stime, threads, rss int, cmdline string) {
		pdir := filepath.Join(procDir, fmt.Sprintf("%d", pid))
		if err := os.MkdirAll(pdir, 0o755); err != nil {
			t.Fatal(err)
		}
		stat := fmt.Sprintf("%d (%s) S 1 %d %d 0 -1 4194560 0 0 0 0 %d %d 0 0 20 0 %d 0 1000 0 %d 0",
			pid, comm, pid, pid, utime, stime, threads, rss)
		if err := os.WriteFile(filepath.Join(pdir, "stat"), []byte(stat), 0o644); err != nil {
			t.Fatal(err)
		}
		if cmdline != "" {
			if err := os.WriteFile(filepath.Join(pdir, "cmdline"), []byte(cmdline), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}

	writeProc(101, "alpha", 100, 50, 3, 500, "/usr/bin/alpha\x00--flag")
	writeProc(102, "beta", 200, 100, 4, 2000, "/usr/bin/beta\x00--serve")
	writeProc(103, "gamma", 10, 5, 2, 100, "/usr/bin/gamma")

	c := &linuxCollector{
		opts:     Options{TopProcesses: 1},
		prevProc: map[int]procTimes{},
		uidNames: map[int]string{},
		pageSize: 4096,
	}

	// 第一次采集预热 prevProc
	_, _, procs, threads := c.collectProcs(1.0, 1024*1024*100)
	if procs != 3 || threads != 9 {
		t.Fatalf("期望 procs=3 threads=9，得到 procs=%d threads=%d", procs, threads)
	}

	// 仅让 101 消耗大量 CPU，102 维持高 RSS
	writeProc(101, "alpha", 250, 50, 3, 500, "/usr/bin/alpha\x00--flag")
	writeProc(102, "beta", 200, 100, 4, 2000, "/usr/bin/beta\x00--serve")
	writeProc(103, "gamma", 10, 5, 2, 100, "/usr/bin/gamma")

	byCPU, byMem, procs, threads := c.collectProcs(1.0, 1024*1024*100)
	if procs != 3 || threads != 9 {
		t.Fatalf("期望 procs=3 threads=9，得到 procs=%d threads=%d", procs, threads)
	}
	if len(byCPU) != 1 || byCPU[0].PID != 101 || byCPU[0].Cmd != "/usr/bin/alpha --flag" {
		t.Fatalf("CPU Top-1 不对: %+v", byCPU)
	}
	if len(byMem) != 1 || byMem[0].PID != 102 || byMem[0].Cmd != "/usr/bin/beta --serve" {
		t.Fatalf("Mem Top-1 不对: %+v", byMem)
	}

	// SkipProcessDetails 模式下只统计总数
	pCount, tCount := c.collectProcCounts()
	if pCount != 3 || tCount != 9 {
		t.Fatalf("collectProcCounts 期望 3/9，得到 %d/%d", pCount, tCount)
	}
}

// TestCollectDiskIOCumulativeAndRates 校验 /proc/diskstats 的两件事：
// 速率按增量除以 dt，累计计数则原样透传本帧读数（供外部系统自行差分）。
func TestCollectDiskIOCumulativeAndRates(t *testing.T) {
	procDir := t.TempDir()
	t.Setenv("MON_PROC_ROOT", procDir)

	// 字段顺序：major minor name rd_ios rd_merges rd_sectors rd_ticks
	//           wr_ios wr_merges wr_sectors wr_ticks in_flight
	write := func(readOps, readSectors, readMs, writeOps, writeSectors, writeMs, inFlight uint64) {
		line := fmt.Sprintf("   8       0 sda %d 0 %d %d %d 0 %d %d %d\n",
			readOps, readSectors, readMs, writeOps, writeSectors, writeMs, inFlight)
		if err := os.WriteFile(filepath.Join(procDir, "diskstats"), []byte(line), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	c := &linuxCollector{prevDisk: map[string]diskCounter{}}

	// 首帧只建立差分基准，不产出记录
	write(10, 100, 5, 20, 200, 7, 0)
	if got := c.collectDiskIO(1.0); len(got) != 0 {
		t.Fatalf("首帧不应产出记录，得到 %d 条", len(got))
	}

	// 次帧：读扇区 +200（100 KiB）、写扇区 +400（200 KiB），操作数各 +5 / +10
	write(15, 300, 15, 30, 600, 17, 3)
	got := c.collectDiskIO(1.0)
	if len(got) != 1 {
		t.Fatalf("期望 1 条记录，得到 %d 条", len(got))
	}
	d := got[0]
	if d.Name != "sda" {
		t.Fatalf("设备名错误：%s", d.Name)
	}
	if d.ReadBPS != 200*512 || d.WriteBPS != 400*512 {
		t.Fatalf("速率错误：read=%v write=%v", d.ReadBPS, d.WriteBPS)
	}
	if d.ReadIOPS != 5 || d.WriteIOPS != 10 {
		t.Fatalf("IOPS 错误：read=%v write=%v", d.ReadIOPS, d.WriteIOPS)
	}
	// 累计计数必须是本帧原始读数（扇区已乘 512），不是增量
	if d.ReadBytesTotal != 300*512 || d.WriteBytesTotal != 600*512 {
		t.Fatalf("累计字节错误：read=%d write=%d", d.ReadBytesTotal, d.WriteBytesTotal)
	}
	if d.ReadOpsTotal != 15 || d.WriteOpsTotal != 30 {
		t.Fatalf("累计操作数错误：read=%d write=%d", d.ReadOpsTotal, d.WriteOpsTotal)
	}
	if d.InFlight != 3 {
		t.Fatalf("在途 IO 错误：%d", d.InFlight)
	}
}

// TestCollectDiskIONoTruncation 设备数超过旧的 8 条上限时必须全量输出。
// 截断会让 /metrics 的 device series 随负载时有时无，也会让总吞吐漏算排在后面的设备。
func TestCollectDiskIONoTruncation(t *testing.T) {
	procDir := t.TempDir()
	t.Setenv("MON_PROC_ROOT", procDir)

	// 12 块设备；sectors 为第 i 台设备的写扇区数
	write := func(sectors func(i int) uint64) {
		var sb strings.Builder
		for i := 0; i < 12; i++ {
			// 字段：major minor name rd_ios rd_merges rd_sectors rd_ticks
			//       wr_ios wr_merges wr_sectors wr_ticks in_flight
			sb.WriteString(fmt.Sprintf("   8       %d sd%c 0 0 0 0 1 0 %d 0 0\n",
				i, 'a'+i, sectors(i)))
		}
		if err := os.WriteFile(filepath.Join(procDir, "diskstats"), []byte(sb.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	c := &linuxCollector{prevDisk: map[string]diskCounter{}}

	// 首帧全部为 0，只建立差分基准
	write(func(int) uint64 { return 0 })
	if got := c.collectDiskIO(1.0); len(got) != 0 {
		t.Fatalf("首帧只建立基准，不应产出记录，得到 %d 条", len(got))
	}

	// 次帧每台设备写入 (i+1)*1000 个扇区，吞吐随序号递增
	write(func(i int) uint64 { return uint64(i+1) * 1000 })
	got := c.collectDiskIO(1.0)
	if len(got) != 12 {
		t.Fatalf("12 块设备应全量输出，得到 %d 条", len(got))
	}
	// 吞吐降序：最忙的 sdl 排第一，最闲的 sda 排最后
	if got[0].Name != "sdl" || got[len(got)-1].Name != "sda" {
		t.Fatalf("排序不对：首 %s 尾 %s", got[0].Name, got[len(got)-1].Name)
	}
	for i := 1; i < len(got); i++ {
		if got[i-1].WriteBPS < got[i].WriteBPS {
			t.Fatalf("第 %d 条吞吐高于前一条，排序被破坏", i)
		}
	}
}

func TestDetectHostRoot(t *testing.T) {
	validRoot := t.TempDir()
	if err := os.MkdirAll(filepath.Join(validRoot, "etc"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(validRoot, "usr"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := detectHostRoot(validRoot); got != validRoot {
		t.Errorf("有效宿主根目录应返回 %q，得到 %q", validRoot, got)
	}

	emptyRoot := t.TempDir()
	if got := detectHostRoot(emptyRoot); got != "" {
		t.Errorf("空目录不应被识别为宿主根目录，得到 %q", got)
	}

	if got := detectHostRoot(filepath.Join(t.TempDir(), "missing")); got != "" {
		t.Errorf("不存在的目录应返回空，得到 %q", got)
	}
}

func TestReadPSIAndSwapPaging(t *testing.T) {
	procDir := t.TempDir()
	pressureDir := filepath.Join(procDir, "pressure")
	if err := os.MkdirAll(pressureDir, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MON_PROC_ROOT", procDir)

	if err := os.WriteFile(filepath.Join(pressureDir, "cpu"),
		[]byte("some avg10=1.25 avg60=0.80 avg300=0.50 total=12345\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(procDir, "vmstat"),
		[]byte("pswpin 100\npswpout 200\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	c := &linuxCollector{pageSize: 4096}
	if got := c.readPSISomeAvg10("cpu"); got != 1.25 {
		t.Errorf("PSI cpu 期望 1.25，得到 %v", got)
	}
	if got := c.readPSISomeAvg10("io"); got != 0 {
		t.Errorf("缺失 PSI 文件应返回 0，得到 %v", got)
	}

	// 首次换页率应为 0
	in0, out0 := c.collectSwapPaging(1.0)
	if in0 != 0 || out0 != 0 {
		t.Fatalf("首次换页率应为 0，得到 %v/%v", in0, out0)
	}

	if err := os.WriteFile(filepath.Join(procDir, "vmstat"),
		[]byte("pswpin 110\npswpout 220\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	in1, out1 := c.collectSwapPaging(2.0)
	if in1 != 20480 || out1 != 40960 {
		t.Fatalf("二次换页率期望 20480/40960，得到 %v/%v", in1, out1)
	}
}

// TestCollectTempsFromHwmon 校验 hwmon 温度采集的四件事：
// 毫摄氏度换算、阈值缺失为 0、同名芯片去重、输出顺序稳定。
func TestCollectTempsFromHwmon(t *testing.T) {
	sysDir := t.TempDir()
	t.Setenv("MON_SYS_ROOT", sysDir)

	write := func(dir, file, content string) {
		p := filepath.Join(sysDir, "class", "hwmon", dir)
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(p, file), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	// hwmon0：coretemp，两个传感器；temp1 三项齐全，temp2 没有 high
	write("hwmon0", "name", "coretemp-isa-0000\n")
	write("hwmon0", "temp1_input", "45500\n")
	write("hwmon0", "temp1_label", "Package id 0\n")
	write("hwmon0", "temp1_high", "80000\n")
	write("hwmon0", "temp1_crit", "100000\n")
	write("hwmon0", "temp2_input", "47000\n")
	write("hwmon0", "temp2_label", "Core 0\n")
	write("hwmon0", "temp2_crit", "100000\n")
	// hwmon1：nvme，只有读数，没有标签也没有阈值
	write("hwmon1", "name", "nvme\n")
	write("hwmon1", "temp1_input", "38200\n")
	// hwmon2：与 hwmon0 同名的第二块芯片。
	// 同名组里的每一块都要拼上目录名：第一块若保留原名，
	// 设备增减时名字会在「原名」与「带后缀」之间跳变，series 就不稳定了。
	write("hwmon2", "name", "coretemp-isa-0000\n")
	write("hwmon2", "temp1_input", "50000\n")
	// hwmon3：只有风扇，没有温度
	write("hwmon3", "name", "acpitz\n")
	write("hwmon3", "fan1_input", "1500\n")
	// hwmon4：读数不是数字，整条跳过
	write("hwmon4", "name", "broken\n")
	write("hwmon4", "temp1_input", "n/a\n")

	c := &linuxCollector{}
	got := c.collectTemps()

	want := []TempSensor{
		{Chip: "coretemp-isa-0000_hwmon0", Sensor: "temp1", Label: "Package id 0", Celsius: 45.5, High: 80, Crit: 100},
		{Chip: "coretemp-isa-0000_hwmon0", Sensor: "temp2", Label: "Core 0", Celsius: 47, Crit: 100},
		{Chip: "coretemp-isa-0000_hwmon2", Sensor: "temp1", Celsius: 50},
		{Chip: "nvme", Sensor: "temp1", Celsius: 38.2},
	}
	if len(got) != len(want) {
		t.Fatalf("期望 %d 个传感器，实际 %d 个：%+v", len(want), len(got), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("第 %d 条期望 %+v，实际 %+v", i, want[i], got[i])
		}
	}
}

// TestCollectTempsWithoutHwmon 虚拟机与未挂 sysfs 的容器里 /sys/class/hwmon 整个不存在，
// 此时必须返回空切片而不是 nil，JSON 才会序列化成 [] 而不是 null。
func TestCollectTempsWithoutHwmon(t *testing.T) {
	t.Setenv("MON_SYS_ROOT", filepath.Join(t.TempDir(), "missing"))

	got := (&linuxCollector{}).collectTemps()
	if got == nil {
		t.Fatal("应返回空切片而不是 nil")
	}
	if len(got) != 0 {
		t.Fatalf("期望空切片，实际 %+v", got)
	}
}

// TestSensorIndexOrdering 传感器编号按数字排序：temp2 必须排在 temp10 前面，
// 否则前端列表与 /metrics 样本顺序会随目录遍历顺序抖动。
func TestSensorIndexOrdering(t *testing.T) {
	if sensorIndex("temp2") >= sensorIndex("temp10") {
		t.Error("temp2 应排在 temp10 前面")
	}
	if sensorIndex("weird") <= sensorIndex("temp99") {
		t.Error("无法解析的传感器名应排在最后")
	}
}
