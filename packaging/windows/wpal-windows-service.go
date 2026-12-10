//go:build windows

// Command wpal-service 把 wpal 注册为 Windows 服务。
//
// 编译（需在 Windows 或带 mingw 工具链的环境）：
//
//	GOOS=windows GOARCH=amd64 go build -o wpal-service.exe ./packaging/windows
//
// 安装（管理员权限）：
//
//	wpal-service.exe install
//	wpal-service.exe start
//
// 卸载：
//
//	wpal-service.exe stop
//	wpal-service.exe remove
package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

const serviceName = "wpal"
const serviceDisplay = "Wpal - Server Resource Monitor"
const serviceDescription = "轻量级跨平台服务器资源监控看板。"

type wpalService struct{}

// main 只负责分发子命令并决定退出码。
//
// 各子命令以返回 error 代替自行调用 os.Exit：这样函数内的 defer（断开服务管理器、
// 关闭服务句柄）在失败路径上也能正常执行，不会被 os.Exit 直接跳过。
func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}

	var err error
	switch os.Args[1] {
	case "install":
		err = install()
	case "remove":
		err = remove()
	case "start":
		err = start()
	case "stop":
		err = stop()
	case "run":
		err = run()
	default:
		usage()
		os.Exit(2)
	}

	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "用法: wpal-service <install|remove|start|stop|run>")
}

func exePath() (string, error) {
	return filepath.Abs(os.Args[0])
}

// disconnect 断开与服务管理器的连接。
//
// 子命令返回后进程即退出，断开失败不影响命令结果，因此显式忽略返回值。
func disconnect(m *mgr.Mgr) {
	_ = m.Disconnect()
}

func install() error {
	exe, err := exePath()
	if err != nil {
		return fmt.Errorf("获取可执行文件路径失败: %w", err)
	}
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("连接服务管理器失败: %w", err)
	}
	defer disconnect(m)

	if s, err := m.OpenService(serviceName); err == nil {
		_ = s.Close()
		return errors.New("服务已存在，先执行 remove 再 install")
	}

	s, err := m.CreateService(serviceName, exe, mgr.Config{
		DisplayName: serviceDisplay,
		Description: serviceDescription,
		StartType:   mgr.StartAutomatic,
	})
	if err != nil {
		return fmt.Errorf("创建服务失败: %w", err)
	}
	defer s.Close()

	// 出错时自动回滚
	if err := s.SetRecoveryActions([]mgr.RecoveryAction{
		{Type: mgr.ServiceRestart, Delay: 5 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 15 * time.Second},
	}, 0); err != nil {
		fmt.Fprintln(os.Stderr, "警告: 设置恢复策略失败:", err)
	}

	fmt.Println("服务已安装。执行 'wpal-service start' 启动。")
	return nil
}

func remove() error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("连接服务管理器失败: %w", err)
	}
	defer disconnect(m)

	s, err := m.OpenService(serviceName)
	if err != nil {
		fmt.Println("服务不存在")
		return nil
	}
	defer s.Close()

	// 服务可能本就处于停止状态，停止失败不应阻断删除。
	_, _ = s.Control(svc.Stop)

	if err := s.Delete(); err != nil {
		return fmt.Errorf("删除服务失败: %w", err)
	}
	fmt.Println("服务已移除")
	return nil
}

func start() error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("连接服务管理器失败: %w", err)
	}
	defer disconnect(m)

	s, err := m.OpenService(serviceName)
	if err != nil {
		return fmt.Errorf("打开服务失败: %w", err)
	}
	defer s.Close()

	if err := s.Start(); err != nil {
		return fmt.Errorf("启动服务失败: %w", err)
	}
	fmt.Println("服务已启动")
	return nil
}

func stop() error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("连接服务管理器失败: %w", err)
	}
	defer disconnect(m)

	s, err := m.OpenService(serviceName)
	if err != nil {
		return fmt.Errorf("打开服务失败: %w", err)
	}
	defer s.Close()

	if _, err := s.Control(svc.Stop); err != nil {
		return fmt.Errorf("停止服务失败: %w", err)
	}
	fmt.Println("服务已停止")
	return nil
}

func run() error {
	// 服务控制管理器回调
	if err := svc.Run(serviceName, &wpalService{}); err != nil {
		return fmt.Errorf("服务运行失败: %w", err)
	}
	return nil
}

func (s *wpalService) Execute(args []string, r <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	const accepted = svc.AcceptStop | svc.AcceptShutdown
	changes <- svc.Status{State: svc.StartPending}
	changes <- svc.Status{State: svc.Running}
	for c := range r {
		switch c.Cmd {
		case svc.Interrogate:
			changes <- c.CurrentStatus
		case svc.Stop, svc.Shutdown:
			changes <- svc.Status{State: svc.StopPending}
			return false, uint32(accepted)
		}
	}
	return false, uint32(accepted)
}
