package collector

import "sort"

// 本文件放置各平台共用的工具函数。
//
// 注意：不要把这里的东西放进带 build tag 的文件里——
// 非 Linux 平台的实现（other.go）同样要用它们。

// round1 四舍五入到 1 位小数。
func round1(v float64) float64 { return float64(int64(v*10+0.5)) / 10 }

// round2 四舍五入到 2 位小数。
func round2(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }

// round3 四舍五入到 3 位小数。
func round3(v float64) float64 { return float64(int64(v*1000+0.5)) / 1000 }

// max0 把负数归零（计数器回绕时可能出现负差值）。
func max0(v float64) float64 {
	if v < 0 {
		return 0
	}
	return v
}

// hasAnyPrefix 判断字符串是否以任一前缀开头。
func hasAnyPrefix(s string, prefixes []string) bool {
	for _, p := range prefixes {
		if len(s) >= len(p) && s[:len(p)] == p {
			return true
		}
	}
	return false
}

// sortDiskIOByThroughput 按读写总吞吐降序排列块设备，吞吐相同时按设备名升序。
//
// 三平台共用这一套排序，且一律全量输出、不做条数截断：截断会让设备集合随负载
// 变化，/metrics 里的 device series 时有时无、rate() 在设备掉出榜单时断档，
// 看板 KPI 与历史曲线里的总吞吐也会漏算排在后面的设备。排序仍然保留，
// 前端只展示最忙的几条，需要的正是排在前面的那几个。
func sortDiskIOByThroughput(list []DiskIO) {
	sort.Slice(list, func(i, j int) bool {
		ti := list[i].ReadBPS + list[i].WriteBPS
		tj := list[j].ReadBPS + list[j].WriteBPS
		if ti != tj {
			return ti > tj
		}
		return list[i].Name < list[j].Name
	})
}

// realFS 是计入容量看板的真实文件系统，其余（tmpfs/overlay/squashfs…）忽略。
var realFS = map[string]bool{
	"ext2": true, "ext3": true, "ext4": true, "xfs": true, "btrfs": true,
	"zfs": true, "f2fs": true, "jfs": true, "reiserfs": true, "ufs": true,
	"vfat": true, "ntfs": true, "ntfs3": true, "exfat": true, "apfs": true,
}

// virtualNicPrefix 是容器/虚拟化与系统内部产生的网卡，默认不计入总流量。
// 前缀表必须覆盖三类命名，否则对应平台上的虚拟网卡会被当成真实链路：
//   - Linux 容器网络：docker / veth / br- / virbr / cni / flannel
//   - 通用隧道：tun / tap（注意 macOS 的 utun 以 u 开头，不会被 tun 命中）
//   - macOS/BSD 系统接口：utun / gif / stf / awdl / llw / bridge / anpi / p2p
//   - 桌面虚拟化：vboxnet / vmnet / vnic
var virtualNicPrefix = []string{
	"docker", "veth", "br-", "virbr", "cni", "flannel", "tun", "tap",
	"utun", "gif", "stf", "awdl", "llw", "bridge", "anpi", "p2p",
	"vboxnet", "vmnet", "vnic",
}
