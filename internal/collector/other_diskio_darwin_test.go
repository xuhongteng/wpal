//go:build darwin

package collector

import "testing"

// TestDarwinDiskRates 校验累计计数到速率的换算：字节与操作数按 dt 归一，
// 累计耗时从纳秒换算成毫秒后再算 busy 与 await。
func TestDarwinDiskRates(t *testing.T) {
	prev := map[string]diskCounter{
		"disk0": {
			name: "disk0", readBytes: 1000, writeBytes: 2000,
			readOps: 10, writeOps: 20,
		},
	}
	cur := map[string]diskCounter{
		"disk0": {
			name: "disk0", readBytes: 3000, writeBytes: 2000,
			readOps: 20, writeOps: 20,
			readTimeNs: 5_000_000, // 5ms
		},
	}

	got := darwinDiskRates(prev, cur, 1)
	if len(got) != 1 {
		t.Fatalf("期望 1 条记录，实际 %d 条", len(got))
	}
	d := got[0]
	if d.Name != "disk0" {
		t.Fatalf("设备名错误：%s", d.Name)
	}
	if d.ReadBPS != 2000 || d.WriteBPS != 0 {
		t.Fatalf("读写速率错误：read=%v write=%v", d.ReadBPS, d.WriteBPS)
	}
	if d.ReadIOPS != 10 || d.WriteIOPS != 0 {
		t.Fatalf("读写 IOPS 错误：read=%v write=%v", d.ReadIOPS, d.WriteIOPS)
	}
	// 5ms 累计耗时 / 1s 墙钟 = 0.5% 占用；10 次 IO 平均 0.5ms
	if d.Busy != 0.5 {
		t.Fatalf("busy 错误：%v", d.Busy)
	}
	if d.AwaitMS != 0.5 {
		t.Fatalf("await 错误：%v", d.AwaitMS)
	}
	// 累计计数原样透传本帧读数，供外部系统按任意窗口自行差分
	if d.ReadBytesTotal != 3000 || d.WriteBytesTotal != 2000 {
		t.Fatalf("累计字节错误：read=%d write=%d", d.ReadBytesTotal, d.WriteBytesTotal)
	}
	if d.ReadOpsTotal != 20 || d.WriteOpsTotal != 20 {
		t.Fatalf("累计操作数错误：read=%d write=%d", d.ReadOpsTotal, d.WriteOpsTotal)
	}
}

// TestDarwinDiskRatesOrder 输出必须按吞吐降序、同吞吐按名称升序，
// 否则前端取前几条展示会每帧跳变。
func TestDarwinDiskRatesOrder(t *testing.T) {
	prev := map[string]diskCounter{
		"disk0": {name: "disk0"},
		"disk1": {name: "disk1"},
		"disk2": {name: "disk2"},
	}
	cur := map[string]diskCounter{
		"disk0": {name: "disk0", readBytes: 100},
		"disk1": {name: "disk1", readBytes: 900},
		"disk2": {name: "disk2", readBytes: 100},
	}

	got := darwinDiskRates(prev, cur, 1)
	if len(got) != 3 {
		t.Fatalf("期望 3 条记录，实际 %d 条", len(got))
	}
	want := []string{"disk1", "disk0", "disk2"}
	for i, name := range want {
		if got[i].Name != name {
			t.Fatalf("第 %d 条应为 %s，实际 %s（全部：%v）", i, name, got[i].Name, got)
		}
	}
}

// TestDarwinDiskRatesBusyCap 累计耗时在并发下可能超过墙钟时间，busy 必须封顶 100。
func TestDarwinDiskRatesBusyCap(t *testing.T) {
	prev := map[string]diskCounter{"disk0": {name: "disk0", readOps: 0}}
	cur := map[string]diskCounter{
		"disk0": {
			name: "disk0", readOps: 10,
			readTimeNs: 5_000_000_000, // 5s，远超 1s 的采样间隔
		},
	}

	got := darwinDiskRates(prev, cur, 1)
	if len(got) != 1 {
		t.Fatalf("期望 1 条记录，实际 %d 条", len(got))
	}
	if got[0].Busy != 100 {
		t.Fatalf("busy 应封顶 100，实际 %v", got[0].Busy)
	}
	if got[0].AwaitMS != 500 {
		t.Fatalf("await 错误：%v", got[0].AwaitMS)
	}
}

// TestDarwinDiskRatesSkips 首次出现的设备没有差分基准，必须跳过而不是用累计值除以 dt。
func TestDarwinDiskRatesSkips(t *testing.T) {
	prev := map[string]diskCounter{}
	cur := map[string]diskCounter{
		"disk0": {name: "disk0", readBytes: 1 << 40, readOps: 1000},
	}
	if got := darwinDiskRates(prev, cur, 1); len(got) != 0 {
		t.Fatalf("无基准的设备不应产出记录，实际 %d 条", len(got))
	}
	if got := darwinDiskRates(cur, cur, 0); len(got) != 0 {
		t.Fatalf("dt 非正时不应产出记录，实际 %d 条", len(got))
	}
}

// TestDarwinDiskRatesNegativeDelta 计数器回绕或设备被替换时差分为负，速率必须夹到 0。
func TestDarwinDiskRatesNegativeDelta(t *testing.T) {
	prev := map[string]diskCounter{"disk0": {name: "disk0", readBytes: 5000, readOps: 50}}
	cur := map[string]diskCounter{"disk0": {name: "disk0", readBytes: 1000, readOps: 10}}

	got := darwinDiskRates(prev, cur, 1)
	if len(got) != 1 {
		t.Fatalf("期望 1 条记录，实际 %d 条", len(got))
	}
	if got[0].ReadBPS != 0 || got[0].ReadIOPS != 0 {
		t.Fatalf("负差分应夹到 0：read_bps=%v read_iops=%v", got[0].ReadBPS, got[0].ReadIOPS)
	}
}

// TestReadDarwinDiskCounters 在真实机器上跑一遍 IOKit 读取：
// 计数器必须单调不减，且只应返回物理块设备（APFS 容器视图已被过滤掉）。
func TestReadDarwinDiskCounters(t *testing.T) {
	first, ok := readDarwinDiskCounters()
	if !ok {
		t.Skip("IOKit 绑定不可用，跳过")
	}
	if len(first) == 0 {
		t.Fatal("至少应读到一块磁盘")
	}
	if len(first) > 8 {
		t.Fatalf("设备数异常（疑似未过滤 APFS 容器视图）：%d", len(first))
	}
	for _, d := range first {
		if d.name == "" {
			t.Fatal("设备名不应为空")
		}
	}

	second, ok := readDarwinDiskCounters()
	if !ok {
		t.Fatal("第二次读取失败")
	}
	byName := map[string]diskCounter{}
	for _, d := range second {
		byName[d.name] = d
	}
	for _, p := range first {
		c, ok := byName[p.name]
		if !ok {
			continue // 设备可能刚被移除
		}
		if c.readBytes < p.readBytes || c.writeBytes < p.writeBytes {
			t.Fatalf("%s 累计字节数回退：read %d→%d write %d→%d",
				p.name, p.readBytes, c.readBytes, p.writeBytes, c.writeBytes)
		}
		if c.readOps < p.readOps || c.writeOps < p.writeOps {
			t.Fatalf("%s 累计操作数回退：read %d→%d write %d→%d",
				p.name, p.readOps, c.readOps, p.writeOps, c.writeOps)
		}
	}
}
