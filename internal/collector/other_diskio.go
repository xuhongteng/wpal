//go:build !linux && !darwin

package collector

import (
	"github.com/shirou/gopsutil/v4/disk"
)

// diskCounter 是非 Linux、非 macOS 平台上单块设备的累计 IO 计数。
type diskCounter = disk.IOCountersStat

// collectDiskIO 用 gopsutil 的 IOCounters 做差分得到各设备读写速率。
//
// macOS 走 darwin 专有实现：CGO_ENABLED=0 下 gopsutil 的 disk.IOCounters()
// 直接返回未实现，改读 IOKit 注册表。
func (c *otherCollector) collectDiskIO(dt float64) []DiskIO {
	cur, err := disk.IOCounters()
	if err != nil {
		return []DiskIO{}
	}

	out := []DiskIO{}
	for name, c2 := range cur {
		p, ok := c.prevDisk[name]
		if !ok {
			continue
		}
		dReadCount := int64(c2.ReadCount) - int64(p.ReadCount)
		dWriteCount := int64(c2.WriteCount) - int64(p.WriteCount)
		readBPS := float64(int64(c2.ReadBytes)-int64(p.ReadBytes)) / dt
		writeBPS := float64(int64(c2.WriteBytes)-int64(p.WriteBytes)) / dt
		readIOPS := float64(dReadCount) / dt
		writeIOPS := float64(dWriteCount) / dt
		busy := 0.0
		awaitMS := 0.0
		dTime := float64(int64(c2.ReadTime)-int64(p.ReadTime)) + float64(int64(c2.WriteTime)-int64(p.WriteTime))
		if dTime > 0 {
			busy = dTime / 1000.0 / dt * 100.0
			if busy > 100 {
				busy = 100
			}
			dIOs := dReadCount + dWriteCount
			if dIOs > 0 {
				awaitMS = round2(dTime / float64(dIOs))
			}
		}
		out = append(out, DiskIO{
			Name:            name,
			ReadBPS:         max0(readBPS),
			WriteBPS:        max0(writeBPS),
			ReadIOPS:        max0(readIOPS),
			WriteIOPS:       max0(writeIOPS),
			Busy:            round2(busy),
			AwaitMS:         awaitMS,
			ReadBytesTotal:  c2.ReadBytes,
			WriteBytesTotal: c2.WriteBytes,
			ReadOpsTotal:    c2.ReadCount,
			WriteOpsTotal:   c2.WriteCount,
		})
	}
	c.prevDisk = cur
	return out
}
