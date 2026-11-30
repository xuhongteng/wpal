package main

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// openListener 根据监听地址创建 TCP 或 Unix Domain Socket 监听器，
// 并返回退出时用于清理 socket 文件的回调。
func openListener(addr string) (net.Listener, func(), error) {
	if !strings.HasPrefix(addr, "unix://") {
		ln, err := net.Listen("tcp", addr)
		return ln, func() {}, err
	}

	if runtime.GOOS == "windows" {
		return nil, nil, fmt.Errorf("Windows 平台暂不支持 unix:// socket 监听")
	}

	sockPath := strings.TrimSpace(strings.TrimPrefix(addr, "unix://"))
	if sockPath == "" {
		return nil, nil, fmt.Errorf("unix:// 监听地址缺少 socket 路径")
	}
	if err := os.MkdirAll(filepath.Dir(sockPath), 0o755); err != nil {
		return nil, nil, fmt.Errorf("创建 socket 目录失败: %w", err)
	}

	// 只清理上次异常退出遗留的 socket 文件；如果路径上是普通文件或目录则拒绝覆盖，防止误删用户数据。
	if fi, err := os.Lstat(sockPath); err == nil {
		if fi.Mode()&os.ModeSocket == 0 {
			return nil, nil, fmt.Errorf("路径 %s 已存在且不是 Unix socket，拒绝覆盖", sockPath)
		}
		if err := os.Remove(sockPath); err != nil {
			return nil, nil, fmt.Errorf("清理残留 socket 失败: %w", err)
		}
	}

	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		return nil, nil, err
	}
	// 放宽组读写权限，便于不同用户的 nginx/Caddy 反代进程连接该 socket
	_ = os.Chmod(sockPath, 0o660)

	return ln, func() { _ = os.Remove(sockPath) }, nil
}
