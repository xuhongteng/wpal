# Prometheus 接入

[中文](PROMETHEUS.md) · [English](PROMETHEUS.en.md)

Wpal 的 `/metrics` 是一个零依赖的 Prometheus 文本协议端点（`text/plain; version=0.0.4`）。

定位是**轻量 exporter**：在已经跑了 Prometheus 的机器上补一个占用极小的采集点，
与 node_exporter 共存，而不是取代它。

---

## 快速接入

```yaml
scrape_configs:
  - job_name: 'wpal'
    scrape_interval: 15s
    metrics_path: '/metrics'
    static_configs:
      - targets: ['10.0.0.11:8891', '10.0.0.12:8891']
```

要点：

- 端点固定为 `/metrics`；部署在子路径下时是 `<base_path>/metrics`。
- 启用 `server.auth_token` 后 `/metrics` 同样需要令牌，抓取端要配
  `authorization: { type: Bearer, credentials: '<token>' }`。
- 只要指标不要看板：`--no-ui`（或 `server.web_ui: false`）；纯探针形态用 `--headless`。
- 抓取间隔建议不低于 5s。热档采样默认 1s，所有速率类指标的差分窗口就是一个采集周期。
- `/api/health` 始终匿名可达，可用于探活与负载均衡健康检查。

---

## 指标清单

### 探针自身

| 指标 | 类型 | 说明 |
|---|---|---|
| `wpal_build_info{version,commit,go,os,arch}` | gauge | 恒为 1，版本信息挂在标签上 |
| `wpal_exporter_resident_memory_bytes` | gauge | 探针进程常驻内存 |
| `wpal_exporter_goroutines` | gauge | 探针进程 goroutine 数 |
| `wpal_collect_interval_seconds` | gauge | 热档采样间隔，也是所有速率指标的差分窗口 |
| `wpal_snapshot_age_seconds` | gauge | 当前导出快照的年龄；采样循环卡住时会持续变大 |
| `wpal_uptime_seconds` | gauge | 主机运行时长 |

自身指标族始终输出：读取失败时上报 `0` 而不是省略整个指标族，避免告警表达式断档。

### CPU 与内存

| 指标 | 类型 | 说明 |
|---|---|---|
| `wpal_cpu_usage_ratio` | gauge | 总占用 0~1 |
| `wpal_cpu_core_usage_ratio{cpu}` | gauge | 单核占用 0~1 |
| `wpal_cpu_mode_ratio{mode}` | gauge | user / system / iowait / steal / idle 占比 |
| `wpal_cpu_cores`、`wpal_cpu_ctx_switches_per_second` | gauge | 逻辑核数、上下文切换速率 |
| `node_load1` / `node_load5` / `node_load15` | gauge | 负载均值 |
| `node_memory_MemTotal_bytes` / `MemUsed` / `MemAvailable` / `MemFree` / `Cached` / `Buffers` | gauge | 内存构成 |
| `node_memory_SwapTotal_bytes` / `SwapUsed` / `SwapFree` | gauge | 交换区（无交换区时整族不输出） |
| `wpal_memory_usage_ratio` | gauge | 内存占用率 0~1 |

### 磁盘 I/O（每设备一个 `device` 标签）

| 指标 | 类型 | 说明 |
|---|---|---|
| `node_disk_read_bytes_per_second` / `node_disk_written_bytes_per_second` | gauge | 瞬时吞吐，窗口 = 采集间隔 |
| `node_disk_reads_per_second` / `node_disk_writes_per_second` | gauge | 瞬时 IOPS |
| `wpal_disk_read_bytes_total` / `wpal_disk_written_bytes_total` | counter | 自开机累计字节 |
| `wpal_disk_reads_total` / `wpal_disk_writes_total` | counter | 自开机累计操作数 |
| `wpal_disk_busy_ratio` | gauge | 设备繁忙率 0~1 |
| `wpal_disk_await_seconds` | gauge | 单次 IO 平均等待（秒） |
| `wpal_disk_await_ms` | gauge | 同上的毫秒口径，**已弃用**，新接入请用秒口径 |
| `wpal_disk_io_in_flight` | gauge | 在途 IO 数（macOS 无数据源，恒为 0） |

### 文件系统、网络与系统

| 指标 | 类型 | 说明 |
|---|---|---|
| `node_filesystem_size_bytes` / `free_bytes` / `avail_bytes` / `usage_ratio` | gauge | 挂载点容量，`{device,mountpoint,fstype}` |
| `node_filesystem_files` / `files_free`、`wpal_filesystem_inode_usage_ratio` | gauge | inode（平台不提供 inode 时整族不输出） |
| `node_network_receive_bytes_total` / `transmit_bytes_total` | counter | 网卡累计流量，`{device,virtual}` |
| `node_network_receive_errs_total` / `transmit_errs_total` / `receive_drop_total` / `transmit_drop_total` | counter | 错误与丢包 |
| `wpal_network_receive_bytes_per_second` / `transmit_bytes_per_second` | gauge | 网卡瞬时速率 |
| `wpal_net_tcp_connections_total`、`wpal_net_tcp_connections{state}` | gauge | TCP 连接总数与状态分布 |
| `wpal_system_processes` / `threads` / `procs_running` / `procs_blocked` / `fd_used` / `fd_max` | gauge | 系统级计数 |
| `wpal_psi_cpu_some_avg10` / `memory` / `io` | gauge | Linux PSI 百分比，非 Linux 恒为 0 |
| `node_boot_time_seconds` | gauge | 开机时刻（Unix 秒） |

### 硬件温度（仅 Linux，标签 `{chip,sensor,label}`）

| 指标 | 类型 | 说明 |
|---|---|---|
| `wpal_hwmon_temp_celsius` | gauge | 传感器当前温度（摄氏度），每个传感器一条样本 |
| `wpal_hwmon_temp_crit_celsius` | gauge | 驱动上报的临界阈值，**只为提供了阈值的传感器输出** |
| `wpal_hwmon_temp_high_celsius` | gauge | 驱动上报的高温阈值，**只为提供了阈值的传感器输出** |

口径与边界：

- 用 `wpal_hwmon_` 前缀而不是 node_exporter 的 `node_hwmon_*`：两者共存时同名同标签会撞成重复 series。
- 阈值族刻意不补 `0`：把缺失的阈值写成 0 会被告警表达式当成「0 度阈值」，一比较就必然误报，
  因此宁可少一条 series。一个传感器都没提供阈值时，整族不输出。
- `temps` 为空（macOS / Windows、虚拟机、未挂宿主 `/sys` 的容器）时三个族都不输出，
  与 swap / inode 族的条件输出口径一致。
- 只导出温度，不导出风扇转速、电压与功耗：这三类在 hwmon 里的命名与单位更杂，
  跨机器几乎没有可比性。

---

## 速率 gauge 还是累计 counter

磁盘与网卡都同时提供两种口径，用途不同：

- **瞬时速率（`*_per_second`）**：采集器已经按自己的采样间隔做完差分，窗口固定为一个周期。
  适合直接看图、做即时阈值判断；不能做更长窗口的聚合，也无法跨重启比较。
- **累计计数（`*_total`）**：自开机起单调递增的原始计数。Prometheus 侧用
  `rate()` / `increase()` 可以按任意窗口聚合，是长期趋势与容量规划的正规做法。

```promql
# 任意窗口的平均吞吐（推荐）
rate(wpal_disk_read_bytes_total[5m])

# 采集器算好的瞬时值（窗口 = wpal_collect_interval_seconds）
node_disk_read_bytes_per_second
```

计数器在换盘或设备复位时会归零，`rate()` 会自动把这种回绕视为重置。

---

## 与 node_exporter 共存

Wpal 的命名刻意对齐 node_exporter，因此下列指标族**同名**：

- `node_boot_time_seconds`、`node_load1` / `node_load5` / `node_load15`
- `node_memory_*`
- `node_filesystem_*`
- `node_network_*`

同名不等于冲突：Prometheus 用完整标签集区分 series，只要两个 exporter 的 `instance`
标签不同就是两条互不干扰的 series。默认 `instance` 取抓取目标的 `host:port`，
两个 exporter 端口不同，天然不冲突。

会真正出问题的是这两种情况：把两个 job 的 `instance` 重写成同一个值（例如统一改为主机名），
或者开启 `honor_labels: true` 且两边都写了 `instance`。此时同名同标签会产生重复样本，抓取直接报错。

三种处理方式：

1. **什么都不做**（默认端口不同即可），适合只是想在 Prometheus 里多一个采集点。
2. **只保留 Wpal 独有的指标**，把 `node_*` 族丢掉，让 node_exporter 继续负责标准指标：

   ```yaml
   metric_relabel_configs:
     - source_labels: [__name__]
       regex: 'node_.*'
       action: drop
   ```

3. **让 Wpal 顶替 node_exporter 的位置**（不想再跑第二个进程时）：保留 `node_*` 族，
   注意 node_exporter 独有的指标（硬件温度、SMART、systemd、文本文件采集等）不会有。

磁盘累计计数故意用 `wpal_` 前缀而不是 node_exporter 的 `node_disk_read_bytes_total`，
就是为了让两者同时抓取也不撞名。需要沿用既有 node_exporter 规则时，用 relabel 改名即可：

```yaml
metric_relabel_configs:
  - source_labels: [__name__]
    regex: 'wpal_disk_(read|written)_bytes_total'
    target_label: __name__
    replacement: 'node_disk_${1}_bytes_total'
```

---

## 标签

| 标签 | 来源 |
|---|---|
| `instance` | `agent.node_id`，留空时回退到系统主机名 |
| `cluster` | `agent.cluster` |
| 自定义标签 | `agent.labels`，注入到所有指标 |

`agent.labels` 里请避开下列已被指标族占用的标签名：`device`、`mountpoint`、`fstype`、
`state`、`mode`、`cpu`、`virtual`、`chip`、`sensor`、`label`，以及 `wpal_build_info` 的
`version` / `commit` / `go` / `os` / `arch`。同名时样本自身的标签会覆盖全局标签，导致维度被悄悄改写。

---

## 边界

Wpal 只做「被动响应抓取」这一件事，下列能力刻意不提供：

- **不导出进程级指标**：进程榜只进看板与 `/api/procs`。按进程名导出 series 会让基数随进程数膨胀，
  是 exporter 最常见的翻车方式。
- **不提供 histogram / summary**：只有瞬时值与累计值。
- **不支持 remote write / pushgateway**：不主动外发数据。
- **不协商 OpenMetrics**：只输出 `text/plain; version=0.0.4`（Prometheus、VictoriaMetrics、
  vmagent、Grafana Alloy 均兼容）。
- **平台无法提供的指标上报 `0`**，不省略指标族，也不让整帧快照失败。
  硬件温度是唯一例外：无温度数据时整族不输出，阈值缺失时不补 `0`（理由见上文「硬件温度」）。

---

## 告警示例

```promql
# 抓到的数据已经不新鲜（采样循环卡住或进程僵死）
wpal_snapshot_age_seconds > 30

# 探针自身内存异常
wpal_exporter_resident_memory_bytes > 64 * 1024 * 1024

# 磁盘持续繁忙
wpal_disk_busy_ratio{device="disk0"} > 0.9 for 5m

# 磁盘平均等待过高（秒）
wpal_disk_await_seconds > 0.05 for 5m

# 磁盘将满
node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"} < 0.1
```

---

## 平台差异

各平台能提供哪些指标、哪些恒为 0，见 [CONFIGURATION.md](CONFIGURATION.md) 的「平台差异」一节。
