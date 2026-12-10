package collector

import (
	"testing"
)

// 本文件只放跨平台通用的单元测试。
// Linux 专属实现的测试见 collector_linux_test.go（带 //go:build linux）。

func TestRoundHelpers(t *testing.T) {
	// 只用无歧义的值：1.005 这类边界在浮点里本身就无法精确表示，
	// Go 与 Python 在那里会得到同样的结果（都是 1.0），行为一致。
	if round1(1.2) != 1.2 || round1(1.26) != 1.3 || round1(1.24) != 1.2 {
		t.Errorf("round1 不对: %v %v %v", round1(1.2), round1(1.26), round1(1.24))
	}
	if round2(1.2) != 1.2 || round2(1.26) != 1.26 || round2(1.234) != 1.23 {
		t.Errorf("round2 不对: %v %v %v", round2(1.2), round2(1.26), round2(1.234))
	}
	if round3(1.2345) != 1.235 || round3(1.2) != 1.2 {
		t.Errorf("round3 不对: %v %v", round3(1.2345), round3(1.2))
	}
}

func TestHasAnyPrefix(t *testing.T) {
	prefixes := []string{"docker", "veth", "br-"}
	if !hasAnyPrefix("veth123abc", prefixes) {
		t.Error("veth123abc 应匹配")
	}
	if hasAnyPrefix("eth0", prefixes) {
		t.Error("eth0 不应匹配")
	}
}

// 虚拟网卡前缀表必须覆盖三套平台的命名，漏判会让 VPN/容器流量被算进总流量。
func TestVirtualNicPrefix(t *testing.T) {
	virtual := []string{
		// Linux 容器网络与隧道
		"docker0", "veth1a2b3c", "br-abc123", "virbr0", "cni0", "flannel.1", "tun0", "tap0",
		// macOS/BSD 系统接口
		"utun0", "utun4", "gif0", "stf0", "awdl0", "llw0", "bridge0", "anpi0", "p2p0",
		// 桌面虚拟化
		"vboxnet0", "vmnet1", "vnic0",
	}
	for _, name := range virtual {
		if !hasAnyPrefix(name, virtualNicPrefix) {
			t.Errorf("%s 应被识别为虚拟网卡", name)
		}
	}

	// 真实链路不得被误杀：macOS 的 en0/en1、Linux 的 eth/ens/wl、无线 wlan
	real := []string{"eth0", "ens192", "enp3s0", "wlan0", "wlp2s0", "en0", "en1", "em1"}
	for _, name := range real {
		if hasAnyPrefix(name, virtualNicPrefix) {
			t.Errorf("%s 是真实网卡，不应被识别为虚拟网卡", name)
		}
	}
}

func TestRealFSFilter(t *testing.T) {
	for _, fs := range []string{"ext4", "xfs", "btrfs", "vfat", "ntfs"} {
		if !realFS[fs] {
			t.Errorf("%s 应被视为真实文件系统", fs)
		}
	}
	for _, fs := range []string{"tmpfs", "overlay", "squashfs", "proc", "sysfs"} {
		if realFS[fs] {
			t.Errorf("%s 不应被视为真实文件系统", fs)
		}
	}
}
