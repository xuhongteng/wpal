package collector

import (
	"fmt"
	"testing"
)

// TestSortDiskIOByThroughputKeepsAll 设备数超过旧的 8 条上限时必须全量保留。
//
// 截断会让 /metrics 的 device series 随负载时有时无、rate() 断档，
// 也会让看板 KPI 与历史曲线里的总吞吐漏算排在后面的设备。
// 该函数由 Linux 与 macOS / Windows 三条采集路径共用，因此不带 build tag。
func TestSortDiskIOByThroughputKeepsAll(t *testing.T) {
	const total = 12
	list := make([]DiskIO, 0, total)
	for i := 0; i < total; i++ {
		// 吞吐随序号递增，最后一台最忙
		list = append(list, DiskIO{
			Name:     fmt.Sprintf("disk%02d", i),
			WriteBPS: float64(i+1) * 1000,
		})
	}

	sortDiskIOByThroughput(list)

	if len(list) != total {
		t.Fatalf("期望全量保留 %d 台设备，实际 %d 台", total, len(list))
	}
	if list[0].Name != fmt.Sprintf("disk%02d", total-1) {
		t.Fatalf("吞吐最高的设备应排首位，实际为 %s", list[0].Name)
	}
	for i := 1; i < len(list); i++ {
		prev := list[i-1].ReadBPS + list[i-1].WriteBPS
		cur := list[i].ReadBPS + list[i].WriteBPS
		if prev < cur {
			t.Fatalf("未按吞吐降序排列：第 %d 条 %v 小于第 %d 条 %v", i-1, prev, i, cur)
		}
	}
}

// TestSortDiskIOByThroughputTieBreak 吞吐相同的设备按名称升序，保证输出顺序确定，
// 避免 map 遍历顺序让前端块设备列表逐帧跳变。
func TestSortDiskIOByThroughputTieBreak(t *testing.T) {
	list := []DiskIO{
		{Name: "sdb", ReadBPS: 1000},
		{Name: "sda", ReadBPS: 1000},
		{Name: "sdc", ReadBPS: 1000},
	}

	sortDiskIOByThroughput(list)

	want := []string{"sda", "sdb", "sdc"}
	for i, name := range want {
		if list[i].Name != name {
			t.Fatalf("同吞吐应按名称升序：第 %d 条期望 %s，实际 %s", i, name, list[i].Name)
		}
	}
}
