//go:build darwin

package collector

import (
	"sort"
	"strings"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

// diskCounter 是 macOS 上单块物理盘的累计 IO 计数（自开机起）。
//
// CGO_ENABLED=0 的 macOS 构建里 gopsutil 走 disk_darwin_nocgo，
// disk.IOCounters() 直接返回未实现，所以这里改读 IOKit 注册表里块设备驱动的
// Statistics 字典 —— iostat 内部用的就是同一份数据。
type diskCounter struct {
	name       string
	readBytes  uint64
	writeBytes uint64
	readOps    uint64
	writeOps   uint64
	// 累计 IO 耗时（纳秒），用于换算 await 与 busy
	readTimeNs  uint64
	writeTimeNs uint64
}

const (
	kCFStringEncodingUTF8 = 0x08000100
	kCFNumberSInt64Type   = 4
	kCFNumberDoubleType   = 13
	// 向上找统计信息时最多走的层数：物理盘与 APFS 容器都在 2 层以内
	maxRegistryDepth = 4
)

// iokit 持有 IOKit / CoreFoundation 的函数指针。
//
// 绑定只在首次使用时建立一次；dlopen 失败（理论上不会发生）时 ok 为 false，
// 采集器按契约上报空列表而不是让整帧快照失败。
type iokitBinding struct {
	ok bool

	IOServiceMatching               func(string) uintptr
	IOServiceGetMatchingServices    func(uint32, uintptr, *uint32) int32
	IOIteratorNext                  func(uint32) uint32
	IORegistryEntryCreateCFProperty func(uint32, uintptr, uintptr, uint32) uintptr
	IORegistryEntryGetParentEntry   func(uint32, string, *uint32) int32
	IOObjectGetClass                func(uint32, *byte) int32
	IOObjectRelease                 func(uint32) int32
	CFStringCreateWithCString       func(uintptr, string, uint32) uintptr
	CFStringGetCString              func(uintptr, *byte, int64, uint32) bool
	CFDictionaryGetValue            func(uintptr, uintptr) uintptr
	CFNumberGetValue                func(uintptr, uint32, unsafe.Pointer) bool
	CFBooleanGetValue               func(uintptr) bool
	CFRelease                       func(uintptr)
}

var (
	iokitOnce sync.Once
	iokit     iokitBinding
)

func loadIOKit() *iokitBinding {
	iokitOnce.Do(func() {
		iokitLib, err := purego.Dlopen("/System/Library/Frameworks/IOKit.framework/IOKit",
			purego.RTLD_LAZY|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		cfLib, err := purego.Dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
			purego.RTLD_LAZY|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}

		purego.RegisterLibFunc(&iokit.IOServiceMatching, iokitLib, "IOServiceMatching")
		purego.RegisterLibFunc(&iokit.IOServiceGetMatchingServices, iokitLib, "IOServiceGetMatchingServices")
		purego.RegisterLibFunc(&iokit.IOIteratorNext, iokitLib, "IOIteratorNext")
		purego.RegisterLibFunc(&iokit.IORegistryEntryCreateCFProperty, iokitLib, "IORegistryEntryCreateCFProperty")
		purego.RegisterLibFunc(&iokit.IORegistryEntryGetParentEntry, iokitLib, "IORegistryEntryGetParentEntry")
		purego.RegisterLibFunc(&iokit.IOObjectGetClass, iokitLib, "IOObjectGetClass")
		purego.RegisterLibFunc(&iokit.IOObjectRelease, iokitLib, "IOObjectRelease")
		purego.RegisterLibFunc(&iokit.CFStringCreateWithCString, cfLib, "CFStringCreateWithCString")
		purego.RegisterLibFunc(&iokit.CFStringGetCString, cfLib, "CFStringGetCString")
		purego.RegisterLibFunc(&iokit.CFDictionaryGetValue, cfLib, "CFDictionaryGetValue")
		purego.RegisterLibFunc(&iokit.CFNumberGetValue, cfLib, "CFNumberGetValue")
		purego.RegisterLibFunc(&iokit.CFBooleanGetValue, cfLib, "CFBooleanGetValue")
		purego.RegisterLibFunc(&iokit.CFRelease, cfLib, "CFRelease")
		iokit.ok = true
	})
	return &iokit
}

// cfstr 把 Go 字符串包成 CFStringRef，调用方负责 CFRelease。
func (b *iokitBinding) cfstr(s string) uintptr {
	return b.CFStringCreateWithCString(0, s, kCFStringEncodingUTF8)
}

// prop 读取注册表条目的属性，返回的 CFTypeRef 由调用方负责 CFRelease。
func (b *iokitBinding) prop(entry uint32, name string) uintptr {
	key := b.cfstr(name)
	v := b.IORegistryEntryCreateCFProperty(entry, key, 0, 0)
	b.CFRelease(key)
	return v
}

func (b *iokitBinding) propString(entry uint32, name string) string {
	ref := b.prop(entry, name)
	if ref == 0 {
		return ""
	}
	defer b.CFRelease(ref)

	buf := make([]byte, 128)
	if !b.CFStringGetCString(ref, &buf[0], int64(len(buf)), kCFStringEncodingUTF8) {
		return ""
	}
	if i := strings.IndexByte(string(buf), 0); i >= 0 {
		return string(buf[:i])
	}
	return string(buf)
}

func (b *iokitBinding) propBool(entry uint32, name string) bool {
	ref := b.prop(entry, name)
	if ref == 0 {
		return false
	}
	defer b.CFRelease(ref)
	return b.CFBooleanGetValue(ref)
}

// dictUint 读字典里的数值项；缺失或类型不符时返回 0。
func (b *iokitBinding) dictUint(dict uintptr, key string) uint64 {
	k := b.cfstr(key)
	v := b.CFDictionaryGetValue(dict, k)
	b.CFRelease(k)
	if v == 0 {
		return 0
	}
	var i64 uint64
	if b.CFNumberGetValue(v, kCFNumberSInt64Type, unsafe.Pointer(&i64)) {
		return i64
	}
	var f64 float64
	if b.CFNumberGetValue(v, kCFNumberDoubleType, unsafe.Pointer(&f64)) {
		if f64 > 0 {
			return uint64(f64)
		}
	}
	return 0
}

func (b *iokitBinding) objectClass(entry uint32) string {
	buf := make([]byte, 128)
	if b.IOObjectGetClass(entry, &buf[0]) != 0 {
		return ""
	}
	if i := strings.IndexByte(string(buf), 0); i >= 0 {
		return string(buf[:i])
	}
	return string(buf)
}

// readDarwinDiskCounters 枚举整盘并读出各自的累计 IO 计数。
func readDarwinDiskCounters() ([]diskCounter, bool) {
	b := loadIOKit()
	if !b.ok {
		return nil, false
	}

	matching := b.IOServiceMatching("IOMedia")
	if matching == 0 {
		return nil, false
	}
	var iter uint32
	if kr := b.IOServiceGetMatchingServices(0, matching, &iter); kr != 0 {
		return nil, false
	}
	defer b.IOObjectRelease(iter)

	out := []diskCounter{}
	for {
		entry := b.IOIteratorNext(iter)
		if entry == 0 {
			break
		}
		if c, ok := readDarwinDiskEntry(b, entry); ok {
			out = append(out, c)
		}
		b.IOObjectRelease(entry)
	}
	return out, true
}

// readDarwinDiskEntry 读单个 IOMedia 条目的统计。
//
// 只收整盘（Whole=true），分区条目的父节点本来就没有统计。
// 统计可能挂在两类祖先上：
//   - IOBlockStorageDriver：物理块设备，要收；
//   - AppleAPFSContainerScheme：APFS 容器视图，计数与底层物理盘几乎相同，
//     收进来会让吞吐翻倍，按驱动类名过滤掉。
func readDarwinDiskEntry(b *iokitBinding, entry uint32) (diskCounter, bool) {
	if !b.propBool(entry, "Whole") {
		return diskCounter{}, false
	}
	name := b.propString(entry, "BSD Name")
	if name == "" {
		return diskCounter{}, false
	}

	cur := entry
	owned := false // cur 是否需要本函数释放（entry 由调用方释放）
	defer func() {
		if owned {
			b.IOObjectRelease(cur)
		}
	}()

	for depth := 0; depth < maxRegistryDepth; depth++ {
		var parent uint32
		if b.IORegistryEntryGetParentEntry(cur, "IOService", &parent) != 0 || parent == 0 {
			return diskCounter{}, false
		}
		stat := b.prop(parent, "Statistics")
		if stat != 0 {
			cls := b.objectClass(parent)
			var c diskCounter
			ok := false
			if cls == "IOBlockStorageDriver" {
				c = diskCounter{
					name:        name,
					readBytes:   b.dictUint(stat, "Bytes (Read)"),
					writeBytes:  b.dictUint(stat, "Bytes (Write)"),
					readOps:     b.dictUint(stat, "Operations (Read)"),
					writeOps:    b.dictUint(stat, "Operations (Write)"),
					readTimeNs:  b.dictUint(stat, "Total Time (Read)"),
					writeTimeNs: b.dictUint(stat, "Total Time (Write)"),
				}
				ok = true
			}
			b.CFRelease(stat)
			b.IOObjectRelease(parent)
			return c, ok
		}
		if owned {
			b.IOObjectRelease(cur)
		}
		cur, owned = parent, true
	}
	return diskCounter{}, false
}

// darwinDiskRates 把两次累计计数换算成速率，口径与 gopsutil / Linux 版一致：
// busy 为「累计 IO 耗时 / 墙钟时间」并封顶 100，await 为单次 IO 平均耗时。
func darwinDiskRates(prev, cur map[string]diskCounter, dt float64) []DiskIO {
	out := []DiskIO{}
	if dt <= 0 {
		return out
	}
	for name, c2 := range cur {
		p, ok := prev[name]
		if !ok {
			continue
		}
		dReadCount := int64(c2.readOps) - int64(p.readOps)
		dWriteCount := int64(c2.writeOps) - int64(p.writeOps)
		readBPS := float64(int64(c2.readBytes)-int64(p.readBytes)) / dt
		writeBPS := float64(int64(c2.writeBytes)-int64(p.writeBytes)) / dt
		readIOPS := float64(dReadCount) / dt
		writeIOPS := float64(dWriteCount) / dt

		busy := 0.0
		awaitMS := 0.0
		// IOKit 的累计耗时是纳秒，先换成毫秒再套用与 gopsutil 路径相同的公式
		dTime := float64(int64(c2.readTimeNs)-int64(p.readTimeNs)+
			int64(c2.writeTimeNs)-int64(p.writeTimeNs)) / 1e6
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
			ReadBytesTotal:  c2.readBytes,
			WriteBytesTotal: c2.writeBytes,
			ReadOpsTotal:    c2.readOps,
			WriteOpsTotal:   c2.writeOps,
		})
	}
	// map 遍历顺序随机，必须显式排序：否则块设备列表每帧都在跳，
	// 前端取前几条展示时会闪动。口径与 Linux 版一致，按吞吐降序、同吞吐按名称。
	sort.Slice(out, func(i, j int) bool {
		ti := out[i].ReadBPS + out[i].WriteBPS
		tj := out[j].ReadBPS + out[j].WriteBPS
		if ti != tj {
			return ti > tj
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// collectDiskIO 读 IOKit 统计并做差分。读取失败时保留上次的差分基准，
// 下一帧恢复后仍能算出速率。
func (c *otherCollector) collectDiskIO(dt float64) []DiskIO {
	list, ok := readDarwinDiskCounters()
	if !ok {
		return []DiskIO{}
	}
	cur := make(map[string]diskCounter, len(list))
	for _, d := range list {
		cur[d.name] = d
	}
	out := darwinDiskRates(c.prevDisk, cur, dt)
	c.prevDisk = cur
	return out
}
