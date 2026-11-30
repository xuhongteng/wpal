package main

import (
	"net"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestOpenListenerUnixSocket(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows 不支持 unix:// socket")
	}

	// 使用 /tmp 下短路径，避免 macOS t.TempDir() 过长触发 Unix socket 104 字节上限
	dir, err := os.MkdirTemp("/tmp", "wpal-sock-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)

	sockPath := filepath.Join(dir, "wpal.sock")
	ln, cleanup, err := openListener("unix://" + sockPath)
	if err != nil {
		t.Fatalf("创建 unix socket 失败: %v", err)
	}
	if _, err := os.Stat(sockPath); err != nil {
		t.Fatalf("socket 文件应存在: %v", err)
	}

	// 模拟上次残留 socket：先关闭监听但不删文件，再重新 openListener 应能自动接管
	ln.Close()
	ln2, cleanup2, err := openListener("unix://" + sockPath)
	if err != nil {
		t.Fatalf("接管残留 unix socket 失败: %v", err)
	}
	ln2.Close()
	cleanup2()
	cleanup()

	if _, err := os.Stat(sockPath); !os.IsNotExist(err) {
		t.Fatalf("cleanup 后 socket 文件应被删除，err=%v", err)
	}

	// 路径上是普通文件时必须拒绝覆盖
	regularFile := filepath.Join(dir, "keep.txt")
	if err := os.WriteFile(regularFile, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := openListener("unix://" + regularFile); err == nil {
		t.Fatal("普通文件不应被 unix:// 监听覆盖")
	}
}

func TestOpenListenerTCP(t *testing.T) {
	ln, cleanup, err := openListener("127.0.0.1:0")
	if err != nil {
		t.Fatalf("TCP 监听失败: %v", err)
	}
	defer cleanup()
	defer ln.Close()

	if _, ok := ln.Addr().(*net.TCPAddr); !ok {
		t.Fatalf("期望 TCPAddr，得到 %T", ln.Addr())
	}
}
