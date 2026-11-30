// Command wpal 是轻量级服务器监控工具的命令行入口。
//
// 用法：
//
//	wpal                    # 以默认配置启动服务
//	wpal status             # 在终端快速查看本机实时状态摘要
//	wpal --no-server        # 零端口静默模式（只采集落盘与 Webhook 告警）
//	wpal --no-ui            # 仅开放 API 与 /metrics，不挂载 Web 看板
//	wpal --config /etc/wpal/config.yaml
//	wpal --dump             # 采集一次快照并输出 JSON（便于脚本/比对）
//	wpal --version
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"syscall"
	"time"

	"mon/internal/alerts"
	"mon/internal/collector"
	"mon/internal/config"
	"mon/internal/history"
	"mon/internal/i18n"
	"mon/internal/sampler"
	"mon/internal/server"
	"mon/internal/version"
	"mon/web"
)

func main() {
	os.Exit(run())
}

// run 是真正的入口，返回进程退出码。
//
// 这里刻意不让 main 直接 os.Exit：采集器用 defer 关闭，
// 在 main 里直接退出会让 defer 跳过，句柄泄漏。
func run() int {
	if len(os.Args) > 1 && os.Args[1] == "status" {
		return runStatus(os.Args[2:])
	}

	var (
		cfgPath    = flag.String("config", "", "配置文件路径（YAML）")
		showVer    = flag.Bool("version", false, "打印版本信息并退出")
		dump       = flag.Bool("dump", false, "采集一次快照并以 JSON 输出后退出")
		dumpAll    = flag.Bool("dump-all", false, "输出全部采样帧（JSON 数组）")
		listen     = flag.String("listen", "", "监听地址（支持 TCP 或 unix:///path.sock），覆盖配置文件")
		basePath   = flag.String("base-path", "", "部署子路径，如 /monitor")
		dataDir    = flag.String("data-dir", "", "数据目录")
		hostRoot   = flag.String("host-root", "", "宿主根目录挂载点（容器场景）")
		label      = flag.String("label", "", "展示用的主机名")
		topProcs   = flag.Int("top", 0, "进程榜长度")
		repeat     = flag.Int("repeat", 1, "--dump 的采样轮数")
		interval   = flag.Duration("interval", 0, "--dump 多轮采样之间的间隔")
		headless   = flag.Bool("headless", false, "以纯 Agent 探针模式运行（关闭 Web 界面与本地历史落盘，降低资源开销）")
		noServer   = flag.Bool("no-server", false, "关闭 HTTP/WS 服务，以零端口静默模式运行")
		noUI       = flag.Bool("no-ui", false, "关闭内置 WebUI 看板，仅保留 API 与 /metrics")
		authToken  = flag.String("token", "", "访问令牌，覆盖配置文件")
		webhookURL = flag.String("webhook", "", "告警外发 Webhook URL，覆盖配置文件")
		cluster    = flag.String("cluster", "", "归属的集群或分组名称，覆盖配置文件")
		nodeID     = flag.String("node-id", "", "节点唯一标识，覆盖配置文件")
	)
	flag.Parse()

	if *showVer {
		fmt.Println(version.Get().String())
		return 0
	}

	cfg, err := config.Load(*cfgPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "配置错误: %v\n", err)
		return 1
	}
	// 命令行覆盖配置文件
	if *listen != "" {
		cfg.Server.Listen = *listen
	}
	if *basePath != "" {
		cfg.Server.BasePath = *basePath
	}
	if *dataDir != "" {
		cfg.History.DataDir = *dataDir
	}
	if *hostRoot != "" {
		cfg.Collect.HostRoot = *hostRoot
	}
	if *label != "" {
		cfg.Collect.Label = *label
	}
	if *topProcs > 0 {
		cfg.Collect.TopProcesses = *topProcs
	}
	if *headless {
		cfg.Agent.Headless = true
	}
	if *noServer {
		f := false
		cfg.Server.Enabled = &f
	}
	if *noUI {
		f := false
		cfg.Server.WebUI = &f
	}
	if *authToken != "" {
		cfg.Server.AuthToken = *authToken
	}
	if *webhookURL != "" {
		cfg.Alerts.Webhook.URL = *webhookURL
	}
	if *cluster != "" {
		cfg.Agent.Cluster = *cluster
	}
	if *nodeID != "" {
		cfg.Agent.NodeID = *nodeID
	}
	if err := cfg.Validate(); err != nil {
		fmt.Fprintf(os.Stderr, "配置错误: %v\n", err)
		return 1
	}

	procDur, err := cfg.ProcessDuration()
	if err != nil {
		fmt.Fprintf(os.Stderr, "配置错误: %v\n", err)
		return 1
	}
	slowDur, err := cfg.SlowDuration()
	if err != nil {
		fmt.Fprintf(os.Stderr, "配置错误: %v\n", err)
		return 1
	}

	col := collector.New(collector.Options{
		HostRoot:           cfg.Collect.HostRoot,
		Label:              cfg.Collect.Label,
		TopProcesses:       cfg.Collect.TopProcesses,
		IncludeVirtualNics: cfg.Collect.IncludeVirtualNics,
		SkipProcessDetails: cfg.Agent.Headless,
		NodeID:             cfg.Agent.NodeID,
		ProcessInterval:    procDur,
		SlowInterval:       slowDur,
	})
	defer col.Close()

	if *dump || *dumpAll {
		if err := runDump(col, *dump, *dumpAll, *repeat, *interval); err != nil {
			fmt.Fprintf(os.Stderr, "采集失败: %v\n", err)
			return 1
		}
		return 0
	}

	if err := runServer(cfg, col); err != nil {
		fmt.Fprintf(os.Stderr, "启动失败: %v\n", err)
		return 1
	}
	return 0
}

// runDump 执行一次或多次采样并输出 JSON。
func runDump(col collector.Collector, single, all bool, repeat int, interval time.Duration) error {
	if repeat <= 0 {
		repeat = 1
	}
	if interval <= 0 {
		interval = time.Second
	}
	samples := make([]*collector.Snapshot, 0, repeat)
	for i := 0; i < repeat; i++ {
		s, err := col.Collect()
		if err != nil {
			return err
		}
		samples = append(samples, s)
		if i < repeat-1 {
			time.Sleep(interval)
		}
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	var payload any = samples[len(samples)-1]
	if all {
		payload = samples
	}
	return enc.Encode(payload)
}

// runServer 启动 HTTP + WebSocket 服务。
func runServer(cfg config.Config, col collector.Collector) error {
	collectDur, err := cfg.CollectDuration()
	if err != nil {
		return err
	}
	persistDur, err := cfg.PersistDuration()
	if err != nil {
		return err
	}

	dataDir := cfg.ResolveDataDir()
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return err
	}

	// 历史环形存储（Headless 纯探针模式下不启用历史落盘，降低磁盘占用与后台 IO）
	var ring *history.Ring
	if cfg.History.Enabled && !cfg.Agent.Headless {
		ring, err = history.Open(filepath.Join(dataDir, "history.db"), cfg.HistoryCapacity(), 360)
		if err != nil {
			return fmt.Errorf("打开历史存储失败: %w", err)
		}
		defer ring.Close()
	}

	// Headless 探针不为本地告警事件落盘：事件流只服务于 Web 看板，
	// 探针模式没有看板，写盘只会产生无意义的磁盘 IO。
	var events *history.EventStore
	if cfg.Agent.Headless {
		events = history.NewMemoryEventStore(500)
	} else {
		events, err = history.OpenEventStore(filepath.Join(dataDir, "events.jsonl"), 500)
		if err != nil {
			return fmt.Errorf("打开事件存储失败: %w", err)
		}
		defer events.Close()
	}

	engine := alerts.New(buildRules(cfg))

	smp := sampler.New(col, collectDur, persistDur, ring, events, engine)
	if cfg.Alerts.Webhook.URL != "" {
		webhookTimeout, err := cfg.WebhookTimeoutDuration()
		if err != nil {
			return err
		}
		notifier := alerts.NewWebhookNotifier(alerts.WebhookOptions{
			URL:     cfg.Alerts.Webhook.URL,
			Timeout: webhookTimeout,
			Headers: cfg.Alerts.Webhook.Headers,
			Cluster: cfg.Agent.Cluster,
		})
		defer notifier.Close()
		smp.SetNotifier(notifier)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go smp.Run(ctx)

	// 零端口静默模式：不启动 HTTP/WS 服务、不挂载前端、不占用任何端口，仅后台采集落盘与外发告警
	if !cfg.Server.IsEnabled() {
		debug.FreeOSMemory()
		debug.SetGCPercent(40)

		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

		fmt.Printf("wpal %s\n", version.Get().String())
		fmt.Printf("  模式   : 零端口静默模式（HTTP/WebUI 已关闭，不占用任何端口）\n")
		fmt.Printf("  采样   : 每 %s\n", collectDur)
		if ring != nil {
			fmt.Printf("  历史   : %s（留存 %s）\n", filepath.Join(dataDir, "history.db"), cfg.History.Retain)
		}
		if cfg.Alerts.Webhook.URL != "" {
			fmt.Printf("  告警   : Webhook 已启用\n")
		}
		<-sigCh
		fmt.Fprintln(os.Stderr, "\n收到退出信号，正在关闭…")
		cancel()
		return nil
	}

	// Headless 模式或显式关闭 WebUI 时不挂载前端静态文件，进一步收敛常驻内存
	var webFS = web.Sub()
	if !cfg.WebUIEnabled() {
		webFS = nil
	}

	srv := server.New(smp, ring, events, webFS, server.Options{
		BasePath:  cfg.Server.BasePath,
		AuthToken: cfg.Server.AuthToken,
		Agent:     cfg.Agent,
	})

	// Headless 探针每秒只做一两次 ps 调用，几乎没有并行负载。
	// 把可用 P 数压到 2 可以省下每个 P 的分配缓存，并减少空闲调度开销。
	if cfg.Agent.Headless {
		runtime.GOMAXPROCS(2)
	}

	// 启动阶段（前端解压/压缩等）产生的临时堆内存还给操作系统，
	// 让常驻 RSS 贴近真实工作集。
	debug.FreeOSMemory()

	// 服务是"每秒采一帧、其余时间空闲"的形态，实时堆很小。
	// 收紧 GC 阈值（默认 100 → 40）几乎不增加 CPU（采样本身才有开销），
	// 但能把常驻 RSS 压到接近真实工作集的水平。
	debug.SetGCPercent(40)

	ln, cleanup, err := openListener(cfg.Server.Listen)
	if err != nil {
		return fmt.Errorf("监听 %s 失败: %w", cfg.Server.Listen, err)
	}
	defer cleanup()

	httpSrv := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		// 不设 WriteTimeout：WebSocket 是长连接，由 IdleTimeout 之外的连接自行管理
		IdleTimeout: 120 * time.Second,
	}

	// 优雅退出
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		fmt.Fprintln(os.Stderr, "\n收到退出信号，正在关闭…")
		cancel()
		shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer shutCancel()
		_ = httpSrv.Shutdown(shutCtx)
	}()

	isUnix := strings.HasPrefix(cfg.Server.Listen, "unix://")
	fmt.Printf("wpal %s\n", version.Get().String())
	if isUnix {
		fmt.Printf("  监听   : %s（Unix Socket，零 TCP 端口占用）\n", cfg.Server.Listen)
	} else {
		fmt.Printf("  监听   : %s%s\n", cfg.Server.Listen, cfg.Server.BasePath)
	}
	fmt.Printf("  采样   : 每 %s\n", collectDur)
	if cfg.Server.AuthToken != "" {
		fmt.Printf("  鉴权   : 已开启令牌校验\n")
	}
	if cfg.Alerts.Webhook.URL != "" {
		fmt.Printf("  告警   : Webhook 已启用\n")
	}
	if cfg.Agent.Headless {
		fmt.Printf("  模式   : Headless 纯探针模式（关闭 Web 看板与磁盘历史）\n")
		if !isUnix {
			fmt.Printf("  指标   : http://%s%s/metrics\n", cfg.Server.Listen, cfg.Server.BasePath)
		}
	} else {
		if ring != nil {
			fmt.Printf("  历史   : %s（留存 %s）\n", filepath.Join(dataDir, "history.db"), cfg.History.Retain)
		}
		if !cfg.WebUIEnabled() {
			fmt.Printf("  看板   : 已关闭（仅提供 API 与 /metrics）\n")
		} else if !isUnix {
			fmt.Printf("  看板   : http://%s%s/\n", cfg.Server.Listen, cfg.Server.BasePath)
		}
		if !isUnix {
			fmt.Printf("  指标   : http://%s%s/metrics\n", cfg.Server.Listen, cfg.Server.BasePath)
		}
	}

	if err := httpSrv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// buildRules 依据配置生成告警规则。
//
// 显式 `enabled: false` 的规则会从最终结果中移除，
// 而不是保留一条永远不触发的假规则。
func buildRules(cfg config.Config) []alerts.Rule {
	rules := alerts.DefaultRules()
	byKey := map[string]alerts.Rule{}
	for _, r := range rules {
		byKey[r.Key] = r
	}
	apply := func(key string, th config.Threshold) {
		r, ok := byKey[key]
		if !ok {
			return
		}
		if !th.IsEnabled() {
			delete(byKey, key)
			return
		}
		r.Warn = th.Warn
		r.Crit = th.Crit
		if d, err := time.ParseDuration(th.Hold); err == nil && d > 0 {
			r.Hold = d
		}
		if d, err := time.ParseDuration(th.Recover); err == nil && d > 0 {
			r.Recover = d
		}
		byKey[key] = r
	}
	apply("cpu", cfg.Alerts.CPU)
	apply("mem", cfg.Alerts.Memory)
	apply("swap", cfg.Alerts.Swap)
	apply("disk", cfg.Alerts.Disk)
	apply("inode", cfg.Alerts.Inode)
	apply("load", cfg.Alerts.Load)

	out := make([]alerts.Rule, 0, len(byKey))
	for _, r := range rules {
		if updated, ok := byKey[r.Key]; ok {
			out = append(out, updated)
		}
	}
	// 让标签文案走 i18n 包，避免中文散落在各处
	for i := range out {
		out[i].Label = i18n.Label(out[i].LabelKey)
	}
	return out
}
