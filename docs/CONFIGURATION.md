# 配置说明

[中文](CONFIGURATION.md) · [English](CONFIGURATION.en.md)

Wpal 零配置即可运行。本页列出所有可调项。

---

## 优先级

```
内置默认值  <  配置文件  <  环境变量  <  命令行参数
```

命令行永远最高，所以可以用参数临时覆盖安装包里的配置，不必改文件。

---

## 命令行参数

### 子命令

- `wpal status`：在终端直接采样并输出本机实时资源摘要（支持 `--config`、`--top`、`--host-root`、`--wait`、`--json`）。

### 服务参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--config <路径>` | – | YAML 配置文件路径 |
| `--listen <地址>` | `127.0.0.1:8891` | 监听地址（支持 TCP 或 `unix:///path.sock`） |
| `--base-path <路径>` | – | 部署在子路径下，如 `/monitor` |
| `--data-dir <目录>` | `data` | 历史环形文件 `history.db` 所在目录 |
| `--host-root <目录>` | – | 容器场景下的宿主根目录 |
| `--label <名称>` | – | 覆盖展示用的主机名 |
| `--top <n>` | `15` | 进程榜长度 |
| `--no-server` | `false` | 关闭 HTTP/WS 服务，以零端口静默模式运行 |
| `--no-ui` | `false` | 关闭内置 WebUI 看板，仅保留 API 与 `/metrics` |
| `--token <令牌>` | – | 设置访问令牌，开启轻量鉴权 |
| `--headless` | `false` | 以纯 Agent 探针模式运行（关闭 Web 看板与本地历史落盘） |
| `--cluster <名称>` | – | 归属集群或分组名，自动注入指标标签 |
| `--node-id <ID>` | – | 节点唯一标识（默认取 machine-id / hostname） |
| `--dump` | – | 打印一次快照 JSON 后退出 |
| `--dump-all` | – | 打印所有采样帧（JSON 数组）后退出 |
| `--repeat <n>` | `1` | `--dump` 的采样轮数 |
| `--interval <时长>` | `1s` | `--dump` 每轮之间的间隔 |
| `--version` | – | 打印版本信息后退出 |

---

## 环境变量

| 变量 | 对应配置 |
|---|---|
| `WPAL_SERVER_ENABLED` | `server.enabled` |
| `WPAL_LISTEN` | `server.listen` |
| `WPAL_WEB_UI` | `server.web_ui` |
| `WPAL_BASE_PATH` | `server.base_path` |
| `WPAL_AUTH_TOKEN` | `server.auth_token` |
| `WPAL_INTERVAL` | `collect.interval` |
| `WPAL_PROCESS_INTERVAL` | `collect.process_interval` |
| `WPAL_SLOW_INTERVAL` | `collect.slow_interval` |
| `WPAL_DATA_DIR` | `history.data_dir` |
| `WPAL_RETAIN` | `history.retain` |
| `WPAL_HOST_ROOT` | `collect.host_root` |
| `WPAL_LABEL` | `collect.label` |
| `WPAL_TOP_PROCESSES` | `collect.top_processes` |
| `WPAL_VIRTUAL_NICS` | `collect.include_virtual_nics` |
| `WPAL_HEADLESS` | `agent.headless` |
| `WPAL_CLUSTER` | `agent.cluster` |
| `WPAL_NODE_ID` | `agent.node_id` |

---

## 配置文件格式

```yaml
server:
  enabled: true
  listen: "127.0.0.1:8891"
  web_ui: true
  base_path: ""
  auth_token: ""

collect:
  interval: 1s
  process_interval: 3s
  slow_interval: 10s
  include_virtual_nics: false
  top_processes: 15
  host_root: ""
  label: ""

history:
  enabled: true
  retain: 168h
  persist_interval: 10s
  data_dir: "/var/lib/wpal"
```

时长用 Go 的写法：`s` / `m` / `h`（如 `30s`、`5m`、`168h`）。

---

## 配置项详解

### `server`

| 键 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | bool | `true` | 是否启动 HTTP/WebSocket 服务；设为 `false` 时以零端口静默模式运行，不占用任何端口。 |
| `listen` | string | `127.0.0.1:8891` | 监听地址。支持 TCP 或 `unix:///run/wpal/wpal.sock`（零 TCP 端口占用）。除非有代理保护，否则请保持回环。 |
| `web_ui` | bool | `true` | 是否挂载内置 Web 看板；设为 `false` 时仅提供 `/api/*` 与 `/metrics`。 |
| `base_path` | string | `""` | 子路径前缀，如 `/monitor`，需与代理的路径处理一致。 |
| `auth_token` | string | `""` | 访问令牌。非空时启用鉴权（支持 Bearer、Basic、`X-Wpal-Token` 与首跳 `?token=` Cookie）；`/api/health` 保持匿名探活。 |

### `collect`

| 键 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `interval` | duration | `1s` | 热档采样周期（CPU/内存/磁盘/网卡吞吐）。越快越耗 CPU、越费流量。 |
| `process_interval` | duration | `3s` | 温档采样周期（进程榜排名）。 |
| `slow_interval` | duration | `10s` | 冷档采样周期（TCP 连接状态与线程数）。 |
| `include_virtual_nics` | bool | `false` | 是否把 `docker0`/`veth*`/`br-*` 计入网络总量。 |
| `top_processes` | int | `15` | CPU / 内存进程榜长度。 |
| `host_root` | string | `""` | 容器场景下宿主根目录的挂载路径（留空时若存在 `/host/root` 会自动探测）。 |
| `label` | string | `""` | 覆盖展示用的主机名。 |

### `history`

| 键 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | bool | `true` | 关掉则完全不落盘。 |
| `retain` | duration | `168h` | 历史留存时长。磁盘占用 ≈ `retain / persist_interval × 216 字节`。 |
| `persist_interval` | duration | `10s` | 落盘周期。 |
| `data_dir` | string | `data` | `history.db` 所在目录。 |

### 插件与界面扩展点

- **采集后处理钩子**：核心不在进程内硬编码告警规则，可通过 `sampler.OnSnapshot(fn)` 注册外部告警、指标外发或自定义流水线插件；生产环境推荐对接 Prometheus Alertmanager 规则。
- **内置 UI 风格与布局**：WebUI 内置 `cyber-fluid`（赛博流体）、`holo-orbit`（全息星轨）、`quantum`（量子动态）、`kinetic-hud`（动能战术 HUD）四种大屏风格及 `bigscreen` / `compact` 两种布局（持久化于浏览器 `localStorage`），并可通过 `window.WpalTheme.registerSkin()` / `registerLayout()` 扩展。

### `agent`

标准化边缘采集探针配置，专为 Prometheus 纳管与集群集中监控设计：

| 键 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `headless` | bool | `false` | 纯探针模式。设为 `true` 时关闭 Web 看板挂载与本地历史落盘，大幅降低开销。命令行对应 `--headless` |
| `cluster` | string | 空 | 节点归属的集群或分组标识（例如 `prod-k8s`, `edge-beijing`），自动注入到指标的 `cluster` 标签中。命令行对应 `--cluster` |
| `node_id` | string | 空 | 节点唯一标识。留空默认使用系统 Hostname。命令行对应 `--node-id` |
| `labels` | map[string]string | 空 | 自定义标签键值对，必须符合 Prometheus 标签格式（`^[a-zA-Z_][a-zA-Z0-9_]*$`），自动注入到所有导出指标中 |

示例配置：

```yaml
agent:
  headless: true
  cluster: "prod-bj"
  node_id: "node-c2-01"
  labels:
    env: "production"
    role: "worker"
```

---

## Prometheus 接入与集群抓取

Wpal 原生提供遵循官方 `node_exporter` 规范的 `/metrics` 文本协议接口（无需外部依赖）。
任何兼容 Prometheus 协议的系统（Prometheus、VictoriaMetrics、vmagent 等）均可直接接入。

### Prometheus 抓取配置示例

在 `prometheus.yml` 中添加抓取作业：

```yaml
scrape_configs:
  - job_name: 'wpal_nodes'
    scrape_interval: 5s
    metrics_path: '/metrics'
    static_configs:
      - targets: ['192.168.1.10:8891', '192.168.1.11:8891']
```

核心导出指标涵盖：
- `wpal_cpu_usage_ratio`、`wpal_cpu_core_usage_ratio{cpu="0"}`、`node_load1`
- `node_memory_MemTotal_bytes`、`node_memory_MemUsed_bytes`、`node_memory_MemAvailable_bytes`
- `node_filesystem_size_bytes`、`node_filesystem_free_bytes`、`node_filesystem_usage_ratio`
- `node_disk_read_bytes_per_second`、`node_disk_written_bytes_per_second`
- `node_network_receive_bytes_total`、`wpal_network_receive_bytes_per_second`
- `wpal_uptime_seconds`、`wpal_build_info`

---

## 平台差异

| 指标 | Linux | macOS | Windows |
|---|---|---|---|
| inode 使用率 | ✅ | ✅（APFS 支持） | 取决于卷格式 |
| steal time | ✅ | 不适用 | 不适用 |
| 磁盘繁忙率 | ✅ | 不适用（记 0） | 取决于 PDH 计数器 |
| 文件句柄用量 | ✅ | ✅（kern.num_files） | 暂不提供 |
| 磁盘 I/O 读写速率 | ✅ | 不适用（内核不提供读/写拆分） | ✅ |
| swap | ✅ | ✅（交换文件） | ✅（页面文件） |

平台不具备的指标一律记 `0`，绝不会导致整次采集失败。

---

## 磁盘上的文件

| 文件 | 内容 |
|---|---|
| `history.db` | 定长采样环形文件，体积与运行时长无关，恒定 |

停服务后可以直接删，启动时会重建。

---

## 调优建议

**更省内存 / 更省开销** —— 把 `collect.interval` 调到 `2s` 或 `5s`。
采样是唯一的周期性开销，看板本身在后台或暂停态会自动停止动画帧循环。

**更省磁盘** —— 缩短 `history.retain`（例如 `24h` 代替 `168h`），或直接
`history.enabled: false`。

**曲线更细腻** —— 把 `history.persist_interval` 调到 `5s`，历史分辨率更高
（代价是文件更大）。
