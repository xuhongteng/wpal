package collector

import (
	"net"
	"strings"
)

// detectPrimaryIP 选择节点首选非回环 IPv4 地址，在采集器初始化时调用一次并缓存，
// 避免每秒遍历全部网卡地址。
func detectPrimaryIP() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return ""
	}
	fallback := ""
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		isVirtual := hasAnyPrefix(iface.Name, virtualNicPrefix)
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() {
				continue
			}
			v4 := ip.To4()
			if v4 == nil {
				continue
			}
			s := v4.String()
			if strings.HasPrefix(s, "169.254.") {
				if fallback == "" {
					fallback = s
				}
				continue
			}
			if !isVirtual {
				return s
			}
			if fallback == "" {
				fallback = s
			}
		}
	}
	return fallback
}
