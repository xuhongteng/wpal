//go:build linux

package collector

import (
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// collectTemps 枚举 /sys/class/hwmon 下的温度传感器。
//
// 只读 hwmon，不读 /sys/class/thermal：thermal_zone 是 ACPI 的粗粒度热区，
// 多数机器上只有一两个，且与 CPU 实际温度没有对应关系，混进来只会误导。
//
// 任何一步读失败都只跳过该传感器，绝不让整帧快照失败：
// 虚拟机与容器里 /sys/class/hwmon 常常整个不存在，此时返回空切片。
func (c *linuxCollector) collectTemps() []TempSensor {
	root := c.sysPath("class", "hwmon")
	dirs, err := os.ReadDir(root)
	if err != nil {
		return []TempSensor{}
	}

	// 先读全部芯片名：同名芯片（同一型号的多块设备）必须区分开，
	// 否则 /metrics 里 (chip, sensor) 会撞成重复 series。
	chipOf := make(map[string]string, len(dirs))
	nameCount := make(map[string]int, len(dirs))
	for _, d := range dirs {
		chip := d.Name()
		if v, err := readSysFile(filepath.Join(root, d.Name(), "name")); err == nil && v != "" {
			chip = v
		}
		chipOf[d.Name()] = chip
		nameCount[chip]++
	}

	out := make([]TempSensor, 0, len(dirs)*2)
	for _, d := range dirs {
		dir := filepath.Join(root, d.Name())
		chip := chipOf[d.Name()]
		if nameCount[chip] > 1 {
			chip = chip + "_" + d.Name()
		}

		// hwmonN 在 /sys/class 下是符号链接，ReadDir 的 DirEntry.IsDir() 为 false，
		// 因此这里不做类型判断，直接尝试列目录，读不到就跳过。
		files, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, f := range files {
			name := f.Name()
			if !strings.HasPrefix(name, "temp") || !strings.HasSuffix(name, "_input") {
				continue
			}
			sensor := strings.TrimSuffix(name, "_input")
			celsius, ok := readTempValue(filepath.Join(dir, name))
			if !ok {
				continue
			}
			t := TempSensor{Chip: chip, Sensor: sensor, Celsius: celsius}
			if v, err := readSysFile(filepath.Join(dir, sensor+"_label")); err == nil {
				t.Label = v
			}
			// 阈值缺失就保持 0：0 表示「驱动没给阈值」，不是「0 度」。
			if v, ok := readTempValue(filepath.Join(dir, sensor+"_high")); ok {
				t.High = v
			}
			if v, ok := readTempValue(filepath.Join(dir, sensor+"_crit")); ok {
				t.Crit = v
			}
			out = append(out, t)
		}
	}

	// 输出顺序必须稳定：先芯片名，再传感器编号（temp2 排在 temp10 前面），
	// 否则前端列表与 /metrics 的样本顺序会随目录遍历顺序抖动。
	sort.Slice(out, func(i, j int) bool {
		if out[i].Chip != out[j].Chip {
			return out[i].Chip < out[j].Chip
		}
		return sensorIndex(out[i].Sensor) < sensorIndex(out[j].Sensor)
	})
	return out
}

// readTempValue 读取 hwmon 的毫摄氏度文件并换算成摄氏度（保留 1 位小数）。
func readTempValue(path string) (float64, bool) {
	raw, err := readSysFile(path)
	if err != nil {
		return 0, false
	}
	milli, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return 0, false
	}
	return round1(milli / 1000.0), true
}

// sensorIndex 取 tempN 里的 N，用于自然排序；解析不出来时排在最后。
func sensorIndex(sensor string) int {
	n, err := strconv.Atoi(strings.TrimPrefix(sensor, "temp"))
	if err != nil {
		return 1 << 30
	}
	return n
}

// readSysFile 读取 sysfs 里的单值文件。
//
// 不用 os.ReadFile：部分 hwmon 驱动在读 temp*_input 时会返回 EAGAIN，
// 而 os.ReadFile 打开的是带 poller 的 fd，遇到 EAGAIN 会等待可读，
// 在 1Hz 的采样循环里表现为整帧被拖住。这里直接用 open/read 系统调用，
// 读不到就立刻失败，由调用方跳过该传感器。
func readSysFile(path string) (string, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return "", err
	}
	defer unix.Close(fd)

	buf := make([]byte, 64)
	var n int
	for {
		n, err = unix.Read(fd, buf)
		if err == unix.EINTR {
			continue
		}
		break
	}
	if err != nil {
		return "", err
	}
	if n <= 0 {
		return "", io.ErrUnexpectedEOF
	}
	return strings.TrimSpace(string(buf[:n])), nil
}
