# Prometheus Integration

[中文](PROMETHEUS.md) · [English](PROMETHEUS.en.md)

Wpal exposes `/metrics`, a dependency-free Prometheus text endpoint
(`text/plain; version=0.0.4`).

It is meant to be a **lightweight exporter**: a very small additional scrape target on hosts
that already run Prometheus, living alongside node_exporter rather than replacing it.

---

## Quick start

```yaml
scrape_configs:
  - job_name: 'wpal'
    scrape_interval: 15s
    metrics_path: '/metrics'
    static_configs:
      - targets: ['10.0.0.11:8891', '10.0.0.12:8891']
```

Notes:

- The path is always `/metrics`; behind a base path it becomes `<base_path>/metrics`.
- When `server.auth_token` is set, `/metrics` requires the token too, so the scrape config needs
  `authorization: { type: Bearer, credentials: '<token>' }`.
- Metrics only, no dashboard: `--no-ui` (or `server.web_ui: false`); use `--headless` for the
  pure probe form.
- Keep the scrape interval at 5s or longer. The hot tier samples every 1s by default, and every
  rate metric is differenced over exactly one sampling interval.
- `/api/health` is always reachable anonymously, for liveness probes and load balancer checks.

---

## Metric reference

### Exporter self-observability

| Metric | Type | Description |
|---|---|---|
| `wpal_build_info{version,commit,go,os,arch}` | gauge | Always 1; version details live in labels |
| `wpal_exporter_resident_memory_bytes` | gauge | Resident memory of the Wpal process |
| `wpal_exporter_goroutines` | gauge | Goroutine count of the Wpal process |
| `wpal_collect_interval_seconds` | gauge | Hot-tier sampling interval, i.e. the window of every exported rate metric |
| `wpal_snapshot_age_seconds` | gauge | Age of the exported snapshot; keeps growing if the sampling loop stalls |
| `wpal_uptime_seconds` | gauge | Host uptime |

Self-observability families are always emitted: on read failure the value is `0` rather than
dropping the family, so alerting expressions never see a gap.

### CPU and memory

| Metric | Type | Description |
|---|---|---|
| `wpal_cpu_usage_ratio` | gauge | Total CPU usage, 0~1 |
| `wpal_cpu_core_usage_ratio{cpu}` | gauge | Per-core usage, 0~1 |
| `wpal_cpu_mode_ratio{mode}` | gauge | user / system / iowait / steal / idle share |
| `wpal_cpu_cores`, `wpal_cpu_ctx_switches_per_second` | gauge | Logical cores, context switch rate |
| `node_load1` / `node_load5` / `node_load15` | gauge | Load averages |
| `node_memory_MemTotal_bytes` / `MemUsed` / `MemAvailable` / `MemFree` / `Cached` / `Buffers` | gauge | Memory composition |
| `node_memory_SwapTotal_bytes` / `SwapUsed` / `SwapFree` | gauge | Swap (family omitted when there is no swap) |
| `wpal_memory_usage_ratio` | gauge | Memory usage ratio, 0~1 |

### Disk I/O (one `device` label per device)

| Metric | Type | Description |
|---|---|---|
| `node_disk_read_bytes_per_second` / `node_disk_written_bytes_per_second` | gauge | Instantaneous throughput, window = sampling interval |
| `node_disk_reads_per_second` / `node_disk_writes_per_second` | gauge | Instantaneous IOPS |
| `wpal_disk_read_bytes_total` / `wpal_disk_written_bytes_total` | counter | Bytes since boot |
| `wpal_disk_reads_total` / `wpal_disk_writes_total` | counter | Operations since boot |
| `wpal_disk_busy_ratio` | gauge | Device busy ratio, 0~1 |
| `wpal_disk_await_seconds` | gauge | Average I/O wait per operation (seconds) |
| `wpal_disk_await_ms` | gauge | Same value in milliseconds, **deprecated**; new integrations should use seconds |
| `wpal_disk_io_in_flight` | gauge | In-flight I/O requests (no data source on macOS, always 0) |

### Filesystems, network and system

| Metric | Type | Description |
|---|---|---|
| `node_filesystem_size_bytes` / `free_bytes` / `avail_bytes` / `usage_ratio` | gauge | Mount capacity, `{device,mountpoint,fstype}` |
| `node_filesystem_files` / `files_free`, `wpal_filesystem_inode_usage_ratio` | gauge | Inodes (family omitted when the platform reports none) |
| `node_network_receive_bytes_total` / `transmit_bytes_total` | counter | Cumulative traffic, `{device,virtual}` |
| `node_network_receive_errs_total` / `transmit_errs_total` / `receive_drop_total` / `transmit_drop_total` | counter | Errors and drops |
| `wpal_network_receive_bytes_per_second` / `transmit_bytes_per_second` | gauge | Instantaneous interface rates |
| `wpal_net_tcp_connections_total`, `wpal_net_tcp_connections{state}` | gauge | TCP socket total and per-state breakdown |
| `wpal_system_processes` / `threads` / `procs_running` / `procs_blocked` / `fd_used` / `fd_max` | gauge | System-level counters |
| `wpal_psi_cpu_some_avg10` / `memory` / `io` | gauge | Linux PSI percentages; always 0 off Linux |
| `node_boot_time_seconds` | gauge | Boot time (Unix seconds) |

### Hardware temperature (Linux only, labels `{chip,sensor,label}`)

| Metric | Type | Description |
|---|---|---|
| `wpal_hwmon_temp_celsius` | gauge | Current sensor reading in degrees Celsius, one sample per sensor |
| `wpal_hwmon_temp_crit_celsius` | gauge | Critical threshold from the driver, **only for sensors that report one** |
| `wpal_hwmon_temp_high_celsius` | gauge | High threshold from the driver, **only for sensors that report one** |

Semantics and boundaries:

- The `wpal_hwmon_` prefix is deliberate instead of node_exporter's `node_hwmon_*`: with both
  exporters on one host, identical names and labels would collide into duplicate series.
- Threshold families are never padded with `0`: a missing threshold written as 0 reads as "0 °C
  threshold" to an alert expression and fires on every comparison, so a series is omitted instead.
  When no sensor reports a threshold, the whole family is omitted.
- When `temps` is empty (macOS / Windows, VMs, containers without the host `/sys`), none of the
  three families is emitted — the same conditional behaviour as the swap and inode families.
- Only temperature is exported, not fan speed, voltage or power: their hwmon naming and units are
  far less consistent and barely comparable across machines.

---

## Rate gauge or cumulative counter

Disk and network metrics are exported in both forms, for different jobs:

- **Instantaneous rate (`*_per_second`)**: the collector already differenced the raw counters over
  its own sampling interval, so the window is fixed at one period. Good for charts and immediate
  thresholds; it cannot be aggregated over longer windows or compared across restarts.
- **Cumulative counter (`*_total`)**: monotonically increasing raw counters since boot. Use
  `rate()` / `increase()` on the Prometheus side to aggregate over any window — the proper way to
  do long-term trends and capacity planning.

```promql
# Average throughput over any window (recommended)
rate(wpal_disk_read_bytes_total[5m])

# The collector's own instantaneous value (window = wpal_collect_interval_seconds)
node_disk_read_bytes_per_second
```

Counters reset when a disk is replaced or the device is reset; `rate()` treats such wrap-arounds
as resets automatically.

---

## Coexisting with node_exporter

Wpal deliberately follows node_exporter naming, so the following families share names:

- `node_boot_time_seconds`, `node_load1` / `node_load5` / `node_load15`
- `node_memory_*`
- `node_filesystem_*`
- `node_network_*`

Same name does not mean conflict: Prometheus distinguishes series by the full label set, so as
long as the two exporters carry different `instance` labels they are two independent series.
By default `instance` is the scrape target's `host:port`, and the two exporters listen on
different ports, so there is no conflict out of the box.

Real conflicts arise in two cases: rewriting `instance` to the same value in both jobs (for
example forcing it to the hostname), or enabling `honor_labels: true` while both sides write
`instance`. Same name plus same labels produces duplicate samples and the scrape fails.

Three ways to handle it:

1. **Do nothing** (ports differ by default) — fine when you only want one more scrape target.
2. **Keep only the Wpal-specific metrics** and drop the `node_*` families, leaving standard
   metrics to node_exporter:

   ```yaml
   metric_relabel_configs:
     - source_labels: [__name__]
       regex: 'node_.*'
       action: drop
   ```

3. **Let Wpal take node_exporter's place** (when you do not want a second process): keep the
   `node_*` families, and accept that node_exporter-only collectors (hardware temperature, SMART,
   systemd, textfile collector, …) are not available.

Disk counters intentionally use the `wpal_` prefix instead of node_exporter's
`node_disk_read_bytes_total`, so that scraping both at once never collides. To reuse existing
node_exporter rules, rename them with a relabel rule:

```yaml
metric_relabel_configs:
  - source_labels: [__name__]
    regex: 'wpal_disk_(read|written)_bytes_total'
    target_label: __name__
    replacement: 'node_disk_${1}_bytes_total'
```

---

## Labels

| Label | Source |
|---|---|
| `instance` | `agent.node_id`, falling back to the system hostname |
| `cluster` | `agent.cluster` |
| Custom labels | `agent.labels`, injected into every metric |

Avoid these label names in `agent.labels`, because metric families already use them: `device`,
`mountpoint`, `fstype`, `state`, `mode`, `cpu`, `virtual`, `chip`, `sensor`, `label`, plus
`wpal_build_info`'s `version` / `commit` / `go` / `os` / `arch`. On a name clash the per-sample
label silently overrides the global one.

---

## Boundaries

Wpal only does "respond to scrapes". The following are deliberately out of scope:

- **No per-process metrics**: the process leaderboard only feeds the dashboard and `/api/procs`.
  Exporting one series per process name makes cardinality grow with the process count, which is
  the most common way exporters go wrong.
- **No histogram / summary**: instantaneous values and counters only.
- **No remote write / pushgateway**: nothing is pushed anywhere.
- **No OpenMetrics negotiation**: only `text/plain; version=0.0.4` (compatible with Prometheus,
  VictoriaMetrics, vmagent and Grafana Alloy).
- **Metrics a platform cannot provide are reported as `0`**: families are never dropped, and a
  missing source never fails the whole snapshot. Hardware temperature is the one exception: the
  families are omitted when there is no temperature data, and missing thresholds are not padded
  with `0` (see "Hardware temperature" above).

---

## Alerting examples

```promql
# Scraped data is stale (sampling loop stalled or process wedged)
wpal_snapshot_age_seconds > 30

# Exporter memory anomaly
wpal_exporter_resident_memory_bytes > 64 * 1024 * 1024

# Disk saturated
wpal_disk_busy_ratio{device="disk0"} > 0.9 for 5m

# Disk latency too high (seconds)
wpal_disk_await_seconds > 0.05 for 5m

# Filesystem nearly full
node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"} < 0.1
```

---

## Platform differences

For which metrics each platform provides and which are always 0, see the "Platform differences"
section of [CONFIGURATION.en.md](CONFIGURATION.en.md).
