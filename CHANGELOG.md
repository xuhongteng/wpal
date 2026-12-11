# 变更日志

本文件记录本项目所有值得关注的变更。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循[语义化版本](https://semver.org/lang/zh-CN/spec/v2.0.0.html)。

[中文](CHANGELOG.md) · [English](CHANGELOG.en.md)

## [未发布]

### 新增

- Linux 硬件温度采集：枚举 `/sys/class/hwmon` 输出 `temps[]`（`chip` / `sensor` / `label` / `celsius` / `high` / `crit`），按冷档采样；`/metrics` 新增 `wpal_hwmon_temp_celsius` 与 `wpal_hwmon_temp_crit_celsius` / `wpal_hwmon_temp_high_celsius`。阈值族只为驱动上报了阈值的传感器输出样本，缺失不补 `0`。macOS 与 Windows 没有可靠的非特权读取路径，`temps` 恒为空数组。

## [1.1.0] - 2026-12-11

### 新增

- 原生 Canvas 零依赖图表与大屏视觉引擎（`web/chart.js`、`web/hero.js`），移除 1.0 MB `echarts.min.js`，并新增 `-tags noweb` 无前端极简探针构建目标。
- 内置五套大屏视觉皮肤（`赛博流体` / `全息星轨` / `量子动态` / `动能战术 HUD` / `极致简约`）与两套驾驶舱布局（`全景大屏` / `紧凑运维`），基于声明式注册中心 `web/themes.js`，方便后续以插件形式扩展自定义皮肤。
- 新增 `极致简约` 皮肤：中性灰阶调色板、卡片只留顶部发丝线、中央视觉核只有一条随负载起伏的线、图表只保留线条。
- macOS 逐设备磁盘 I/O 改读 IOKit 注册表的块设备统计（与 `iostat` 同源），经 purego 调用，不需要 cgo 也不依赖外部命令；只收物理块设备，`in_flight` 恒为 0。
- 进程监控转为顶部按钮按需滑出抽屉（关闭时不渲染 DOM），移除主页内置告警与硬件画像面板，聚焦核心遥测态势。
- `server.enabled`（`--no-server`）零端口静默模式与 `server.web_ui`（`--no-ui`）独立开关，支持完全不占端口或仅暴露 API 与 `/metrics`。
- 支持 `unix://` Domain Socket 监听与退出清理。
- 支持可选轻量访问令牌鉴权（`server.auth_token` / `--token`），保持 `/api/health` 匿名探活。
- 采样器新增 `Sampler.OnSnapshot` 插件扩展钩子；全面移除内置硬编码告警引擎、`events.jsonl` 与 Webhook，改由上层插件或 Prometheus 外部规则承接告警。
- 新增 `wpal status` 终端快速摘要子命令。
- 原生 Prometheus `/metrics` 导出与 `--headless` 纯探针模式，补齐 `iowait`/`steal`/inode/IOPS/TCP/FD 等指标并严格按指标族分组输出。
- 快照 `disk.io[]` 新增四个累计计数字段（`read_bytes_total` / `write_bytes_total` / `read_ops_total` / `write_ops_total`），`/metrics` 据此导出同名 counter，使 Prometheus 侧可以用 `rate()` 按任意窗口聚合；速率族（`*_per_second`）保持不变。
- `/metrics` 新增在途 IO（`wpal_disk_io_in_flight`）与秒口径平均等待（`wpal_disk_await_seconds`，毫秒口径保留并在 HELP 中标注弃用）。
- `/metrics` 新增探针自身指标：常驻内存、goroutine 数、热档采样间隔与快照年龄，采样循环卡住时抓取端可直接发现数据陈旧。
- 新增 [docs/PROMETHEUS.md](docs/PROMETHEUS.md)：完整指标清单、与 node_exporter 共存时的同名冲突处理、标签约定、告警示例与能力边界。

### 修复与优化

- Linux 采集器实现 `SkipProcessDetails` 轻量计数路径、两阶段 Top-N 进程详情补全、网卡首帧去尖刺与 `/host/root` 自动探测。
- 前端所有动态渲染内容补充 HTML 转义防御 DOM XSS；静态资源服务按 `Accept-Encoding` 协商 gzip，首页占位符改为启动时预替换缓存。
- 环形历史存储改用 `RWMutex` 缩小锁粒度，并在留存容量变化时自动迁移历史记录。
- 修复 `packaging/scripts/install.sh` 的最新版本解析、SHA256 校验与 systemd `ExecStart` 路径替换，移除 `Makefile` 与 `Dockerfile` 对个人本机路径或特定代理的硬绑定。
- 四套原有皮肤统一为克制视觉语言：页眉与卡片去掉辉光和四角折角、只留发丝边框，主视觉重写为哑光形体，负载只做隐式表达（转速、起伏、微粒密度、边缘色温），图表关闭曲线外晕与流光束。
- 修正 macOS 上 `utun` / `awdl` / `llw` 等虚拟网卡未被过滤、混入网卡列表与吞吐统计的问题。
- macOS 块设备列表改为按吞吐降序输出（此前直接按 map 遍历顺序，前端块设备列表会逐帧跳变）。
- Linux、macOS 与 Windows 三端的逐设备磁盘 I/O 均不再截断到前 8 块设备，统一全量输出并按吞吐降序排列（同吞吐按设备名）。截断会让 `/metrics` 的 `device` series 随负载时有时无、`rate()` 断档，也会让看板 KPI 与历史曲线里的总吞吐漏算排在后面的设备。
- 空闲 RSS 预算按平台实测校准：AGENTS.md、CONTRIBUTING 与 docs/DEVELOPMENT 原先写的单一「≤ 12 MiB」与实测不符（macOS 默认配置约 19 MiB、headless 约 18 MiB），现改为分平台上限并与 README 口径统一；同时修正 CONTRIBUTING 中「用 `make verify` 校验 RSS」的错误说明 —— `make verify` 并不测量内存占用。

## [1.0.0] - 2026-10-27

### 新增

- Linux、macOS、Windows 跨平台指标采集。
  - Linux 直接读取 `/proc`（含逐核分解的 CPU、内存、swap、diskstats、网络、TCP 状态、进程）。
  - macOS 与 Windows 以 gopsutil 作为跨平台后端。
- 单个静态二进制，Web 看板通过 `embed.FS` 一并嵌入。
- 实时看板通过 WebSocket 每秒推送一帧。
- 六条内置阈值规则（CPU、内存、swap、磁盘、inode、按核负载），带 hold/recover 窗口，
  在看板内以高亮呈现，并提供事件流。
- 有界的磁盘环形文件保存历史（默认 7 天，大小固定，永不增长），
  支持从 5 分钟到 7 天的即时回看。
- 中英双语界面：默认中文，一键切换英文。
- 接口清单：`/api/health`、`/api/snapshot`、`/api/history`、`/api/events`、
  `/api/procs`、`WS /ws/stream`。
- 打包形态：Linux（`.deb`、`.rpm`、tarball、systemd unit）、macOS（tarball、launchd agent）、
  Windows（`.zip`、服务注册助手）以及 Docker。
- Linux 与 macOS 的 `curl | sh` 一键安装脚本。
- CI：lint、Linux/macOS/Windows 三平台测试、带 12 MB 体积预算的交叉编译矩阵、
  actionlint 工作流校验、CodeQL 扫描。
- 字段级验证脚本，将采集器与参考实现逐字段对比；另有截图级前端比对。

### 界面

- macOS 27 Retina 风格看板：统一标题栏配红绿灯窗口控件、毛玻璃卡片，
  浅色/深色主题跟随系统外观。
- 2×2 实时象限矩阵——CPU（逐核分解）、内存与 swap、网络吞吐、磁盘 I/O
  同屏流式展示，无需切换标签页。
- 以按需抽屉替代常驻面板：iStat Menus 风格的资源占用 Top 榜，
  以及通知中心风格的告警/事件流。
- 环境变量统一使用 `WPAL_*` 前缀；改名前的 `LITESIGHT_*` 仍可作为兼容回退。

### 说明

- 服务默认监听回环地址。需要对外暴露看板时请在前置反向代理。
- 平台本身不存在的指标（macOS/Windows 的 inode、非 Linux 的 steal time）
  上报为 `0`，而不是让快照失败。

[1.1.0]: https://github.com/xuhongteng/wpal/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/xuhongteng/wpal/releases/tag/v1.0.0
