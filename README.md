<div align="center">

# Wpal

**轻量级、跨平台的服务器资源监控 —— 单个静态二进制，零运行时依赖。**

[![Go](https://img.shields.io/badge/go-1.23%2B-00ADD8E?logo=go&logoColor=white)](https://go.dev)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![CI](https://github.com/xuhongteng/wpal/actions/workflows/ci.yml/badge.svg)](https://github.com/xuhongteng/wpal/actions/workflows/ci.yml)
[![Go Report Card](https://goreportcard.com/badge/github.com/xuhongteng/wpal)](https://goreportcard.com/report/github.com/xuhongteng/wpal)
[![Security](https://img.shields.io/badge/security-policy-blue.svg)](SECURITY.md)

[中文](README.md) · [English](README.en.md)

</div>

---

Wpal 是一个服务器监控看板，交付形态是**一个静态二进制文件**。
把它拷到任意 Linux / macOS / Windows 机器上直接跑，浏览器里就有实时看板——
不需要 Python、不需要 Node、不需要容器运行时、不需要数据库。

| | |
|---|---|
| **二进制体积** | 约 6.7 MB（Linux amd64，静态链接，无 cgo）；`-tags noweb` 约 6.5 MB |
| **空闲内存** | Linux 约 11.5 MB / macOS 约 17 MB RSS（实测，见下方说明） |
| **依赖** | 无——原生 Canvas 看板已嵌入二进制（可选 `noweb` 剥离前端） |
| **存储** | 固定大小的环形文件，磁盘占用不会增长 |
| **刷新** | 每秒采样一次，WebSocket 推送；支持零端口静默模式与 `wpal status` 终端速览 |

> 内存口径说明：Go 运行时基线与常驻代码页在 macOS 上明显高于 Linux。
> 同一台机器实测：裸 Go `net/http` 服务约 9.9 MB，Wpal Headless 约 17 MB，
> Full 模式约 20 MB。Linux 上的对应数值约为 11.5 MB。

---

## 特性

- **科幻大屏实时看板** —— 原生 Canvas 2D 零依赖视觉核与流光引擎，内置 **5 套视觉风格**（赛博流体 / 全息星轨 / 量子动态 / 动能战术 HUD / 极致简约）与 **2 套布局**（全景大屏 / 紧凑运维）；进程排障转为顶部按钮按需侧滑呼出
- **WebUI 可按需开关** —— 支持 `--no-ui` 仅暴露 `/metrics` 与 API、`--no-server` 零端口静默采集、以及 `unix://` Domain Socket 零 TCP 端口监听
- **终端速览** —— `wpal status` 无需守护进程即可在 SSH 终端直接查看健康摘要
- **WebSocket 推送** —— 全局只有一个采样循环，所有客户端共享同一帧数据
- **插件化扩展钩子** —— 采集与看板聚焦纯粹遥测，提供 `Sampler.OnSnapshot` 钩子与声明式 `WpalTheme` 注册表供外部告警/主题插件接入
- **Prometheus 接入** —— 原生导出 `/metrics` 指标，支持 `--headless` 纯探针形态与多维集群标签
- **可选轻量鉴权** —— `--token` / `server.auth_token` 一键开启令牌校验（默认关闭，保持零配置体验）
- **历史回看** —— 默认留存 7 天，环形文件定长不增长；5 分钟到 7 天任意档位回放
- **中英双语** —— 默认中文，一键切英文
- **随处可跑** —— 裸机 / systemd / launchd / Windows 服务 / Docker / `curl | sh`

---

## 截图

| 赛博流体（Cyber Fluid） | 全息星轨（Holographic Orbit） |
|---|---|
| ![赛博流体](docs/images/style-cyber-fluid.png) | ![全息星轨](docs/images/style-holo-orbit.png) |
| **量子动态（Quantum Dynamic）** | **动能战术 HUD（Kinetic Data HUD）** |
| ![量子动态](docs/images/style-quantum.png) | ![动能战术 HUD](docs/images/style-kinetic-hud.png) |
| **极致简约（Minimal）** | |
| ![极致简约](docs/images/style-minimal.png) | |

---

## 安装

### Linux

```bash
curl -fsSL https://raw.githubusercontent.com/xuhongteng/wpal/main/packaging/scripts/install.sh | sh
```

或从发布页下载压缩包：

```bash
tar -xzf wpal_1.0.0_linux_amd64.tar.gz
sudo install -m 0755 wpal /usr/local/bin/wpal
wpal
```

随后访问 <http://127.0.0.1:8891/>。

> 服务默认只监听回环地址。需要对外暴露时用 nginx / Caddy / IIS 反代，并在那里做 TLS。

### macOS

```bash
curl -fsSL https://raw.githubusercontent.com/xuhongteng/wpal/main/packaging/scripts/install.sh | sh
```

或从[发布页](https://github.com/xuhongteng/wpal/releases)下载对应架构的 `.tar.gz` 压缩包，解压后运行 `./wpal`（或 `./wpal status`）。

### Windows

从[发布页](https://github.com/xuhongteng/wpal/releases)下载 `wpal_<version>_windows_amd64.zip`，解压后直接运行 `wpal.exe`（或 `wpal.exe status`）。

### Docker

```bash
docker run -d --name wpal \
  --pid host --network host \
  -v wpal-data:/data \
  -v /:/host/root:ro \
  ghcr.io/xuhongteng/wpal
```

`--pid host` 与 `--network host` 让容器能看到**宿主机**的进程与网卡；
只读挂载 `/` 到 `/host/root` 时会自动识别并读取宿主机真实挂载表与分区容量（也可显式传 `--host-root` 指定其他路径）。

### 安装包

每个[发布](https://github.com/xuhongteng/wpal/releases)都附带
`.deb`、`.rpm` 以及 `.tar.gz`/`.zip`，同时提供 SHA256 校验和与 SBOM。

Windows 的 MSI 安装包同样受支持——WiX 模板在 `packaging/windows/`，
在 `.goreleaser.yml` 中以注释形式保留，需要 goreleaser ≥ 2.8 时启用
（这样配置本身仍兼容 goreleaser 2.7）。

---

## 配置

Wpal 开箱即用。需要定制时，在 `/etc/wpal/config.yaml`（Linux）
放一份 YAML，或用 `--config` 指定：

```yaml
server:
  enabled: true
  listen: "127.0.0.1:8891"   # 支持 "unix:///run/wpal/wpal.sock" 零 TCP 端口监听
  web_ui: true               # false 时不挂载 Web 看板，仅提供 API 与 /metrics
  base_path: ""              # 部署在子路径下时填写，例如 /monitor
  auth_token: ""             # 可选：设置访问令牌开启轻量鉴权

collect:
  interval: 1s
  process_interval: 3s
  slow_interval: 10s
  include_virtual_nics: false
  top_processes: 15
  host_root: ""              # 容器场景：指向挂载进来的宿主根目录

history:
  enabled: true
  retain: 168h               # 7 天
  persist_interval: 10s
  data_dir: "/var/lib/wpal"
```

所有配置项也可用环境变量（`WPAL_LISTEN`、`WPAL_DATA_DIR` …）
或命令行参数覆盖，详见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

---

## 监控指标

| 维度 | 指标 |
|---|---|
| CPU | 总占用、每核占用、用户/系统/iowait/steal 分解、load 1/5/15、上下文切换速率、频率 |
| 内存 | 总量/已用/可用/空闲/缓存/缓冲/共享、Swap 使用 |
| 磁盘 | 各挂载点容量与 inode 使用率、逐设备读写吞吐、IOPS、繁忙率、平均等待与累计计数 |
| 网络 | 逐网卡上下行速率与包速率、错误包、丢包、TCP 连接状态分布 |
| 进程 | CPU / 内存 Top 榜，含 PID、用户、线程数与完整命令行 |
| 系统 | 运行时长、进程数、线程数、文件句柄占用、熵池 |

### 平台支持

| 指标 | Linux | macOS | Windows |
|---|:---:|:---:|:---:|
| CPU / 内存 / 负载 | ✅ | ✅ | ✅ |
| 每核 CPU | ✅ | ✅ | ✅ |
| 磁盘分区容量 | ✅ | ✅ | ✅ |
| 逐设备磁盘 I/O（吞吐 / IOPS / 繁忙率） | ✅ | ✅（读 IOKit） | ⚠️ 依赖 PDH 计数器 |
| 网络吞吐与 TCP 状态 | ✅ | ✅ | ✅ |
| 网卡协商速率 `speed_mbps` | ✅ | ❌ 恒为 0 | ❌ 恒为 0 |
| CPU 频率 `freq_mhz` | ✅ | ⚠️ Apple Silicon 恒为 0 | ⚠️ 依赖 WMI |
| 上下文切换速率 `ctx_switch_rate` | ✅ | ❌ 恒为 0 | ❌ 恒为 0 |
| 熵池 `entropy` | ✅ | ❌ 恒为 0 | ❌ 恒为 0 |
| inode 使用率 | ✅ | 不适用 | 不适用 |
| steal time | ✅ | 不适用 | 不适用 |

平台不支持的指标以 `0` 呈现，不会导致整次采集失败。

> macOS 的逐设备磁盘 I/O 不走 gopsutil：`CGO_ENABLED=0` 下它的 `disk.IOCounters()`
> 直接返回未实现，采集器改读 IOKit 注册表里块设备驱动的统计（`iostat` 用的同一份数据）。
> 只收物理块设备，APFS 容器视图会被过滤掉；`in_flight` 恒为 0，`busy` 由累计 IO 耗时近似，
> 部分设备不提供累计耗时，此时 `await_ms` 为 0。

---

## HTTP 接口

| 路径 | 说明 |
|---|---|
| `GET /api/health` | 健康检查（即使开启鉴权也保持匿名可达） |
| `GET /api/snapshot` | 当前快照（走缓存，不会重新采集） |
| `GET /api/history?range=1h` | 历史序列（`5m`/`1h`/`6h`/`24h`/`7d`） |
| `GET /api/procs?sort=mem` | 按需拉取进程明细 |
| `GET /metrics` | Prometheus 文本指标导出（`node_exporter` 命名约定），接入说明见 [docs/PROMETHEUS.md](docs/PROMETHEUS.md) |
| `WS /ws/stream` | 实时帧，每秒一帧 |

---

## 从源码构建

```bash
git clone https://github.com/xuhongteng/wpal.git
cd wpal
make build       # ./bin/wpal（完整版）
make build-noweb # ./bin/wpal-headless（无前端极简探针版）
make test        # 单元测试
make cross       # 交叉编译全部目标平台
make release     # goreleaser：全平台包 + 校验和 + SBOM
```

需要 Go 1.23 及以上。`make help` 可查看全部目标。

---

## 参与贡献

欢迎贡献代码，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。
参与即表示同意遵守 [行为准则](CODE_OF_CONDUCT.md)。

## 安全

请私下报告安全问题，流程见 [SECURITY.md](SECURITY.md)。

## 许可证

[Apache License 2.0](LICENSE) © Wpal Contributors
