# Configuration

[中文](CONFIGURATION.md) · [English](CONFIGURATION.en.md)

Wpal runs with zero configuration. This page documents every knob.

---

## Precedence

```
built-in defaults  <  config file  <  environment variables  <  command line flags
```

The command line always wins, so a flag can override a packaged config without
editing files.

---

## Command line flags

### Subcommands

- `wpal status`: sample and print an instant host health summary in the terminal without starting a daemon (supports `--config`, `--top`, `--host-root`, `--wait`, `--json`).

### Server flags

| Flag | Default | Description |
|---|---|---|
| `--config <path>` | – | path to a YAML config file |
| `--listen <addr>` | `127.0.0.1:8891` | listen address (`TCP` or `unix:///path.sock`) |
| `--base-path <path>` | – | deploy under a sub-path, e.g. `/monitor` |
| `--data-dir <dir>` | `data` | directory for `history.db` ring file |
| `--host-root <dir>` | – | host root when running in a container |
| `--label <name>` | – | override the displayed host name |
| `--top <n>` | `15` | number of entries in the process tables |
| `--no-server` | `false` | disable the HTTP/WS server and run in zero-port silent mode |
| `--no-ui` | `false` | disable the embedded WebUI dashboard (keep API and `/metrics`) |
| `--token <secret>` | – | set access token for lightweight HTTP/WS authentication |
| `--headless` | `false` | run as headless probe agent (no WebUI, no disk history) |
| `--cluster <name>` | – | cluster label attached to exported metrics |
| `--node-id <id>` | – | unique node identifier |
| `--dump` | – | print one snapshot as JSON and exit |
| `--dump-all` | – | print every sampled frame as a JSON array and exit |
| `--repeat <n>` | `1` | number of frames for `--dump` |
| `--interval <dur>` | `1s` | delay between `--dump` frames |
| `--version` | – | print version information and exit |

---

## Environment variables

| Variable | Maps to |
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

## File format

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

Durations accept Go's syntax: `s`, `m`, `h` (`30s`, `5m`, `168h`).

---

## Reference

### `server`

| Key | Type | Default | Description |
|---|---|---|---|
| `enabled` | bool | `true` | Enable HTTP/WebSocket server. Set `false` for zero-port silent mode. |
| `listen` | string | `127.0.0.1:8891` | Listen address. Supports TCP or `unix:///run/wpal/wpal.sock` (zero TCP port usage). Keep TCP on loopback unless behind a proxy. |
| `web_ui` | bool | `true` | Mount embedded WebUI dashboard. Set `false` to expose only `/api/*` and `/metrics`. |
| `base_path` | string | `""` | Sub-path prefix, e.g. `/monitor`. Must match the proxy's path handling. |
| `auth_token` | string | `""` | Optional access token (Bearer, Basic, `X-Wpal-Token`, or `?token=` Cookie exchange). `/api/health` remains anonymous. |

### `collect`

| Key | Type | Default | Description |
|---|---|---|---|
| `interval` | duration | `1s` | Hot-tier sampling period (CPU/memory/disk/network throughput). Faster means more CPU and traffic. |
| `process_interval` | duration | `3s` | Warm-tier sampling period (process rankings). |
| `slow_interval` | duration | `10s` | Cold-tier sampling period (TCP states and thread counts). |
| `include_virtual_nics` | bool | `false` | Include `docker0` / `veth*` / `br-*` in network totals. |
| `top_processes` | int | `15` | Length of the CPU and memory process tables. |
| `host_root` | string | `""` | Path to the mounted host root in a container (auto-detected if `/host/root` exists). |
| `label` | string | `""` | Overrides the displayed host name. |

### `history`

| Key | Type | Default | Description |
|---|---|---|---|
| `enabled` | bool | `true` | Disable to run without writing anything to disk. |
| `retain` | duration | `168h` | How much history to keep. Disk usage ≈ `retain / persist_interval × 216 bytes`. |
| `persist_interval` | duration | `10s` | How often a sample is written to disk. |
| `data_dir` | string | `data` | Where `history.db` lives. |

### Plugin & UI Extension Hooks

- **Post-snapshot Go hook**: Wpal keeps alerting out of the core binary. External plugins or alerting pipelines can subscribe via `sampler.OnSnapshot(fn)`, or pair `/metrics` with Prometheus Alertmanager rules.
- **Built-in WebUI styles & layouts**: Ships with `cyber-fluid`, `holo-orbit`, `quantum`, `kinetic-hud`, and `minimal` styles alongside `bigscreen` and `compact` layouts (persisted in `localStorage`), extensible via `window.WpalTheme.registerSkin()` and `registerLayout()`.

### `agent`

Edge collector / node exporter configuration, designed for Prometheus ingestion and cluster management:

| Key | Type | Default | Description |
|---|---|---|---|
| `headless` | bool | `false` | Run as a headless probe agent (disables web UI and disk history file, minimizing resource usage). CLI flag: `--headless` |
| `cluster` | string | `""` | Cluster or group identifier (e.g. `prod-k8s`, `edge-beijing`), injected as `cluster` label into exported metrics. CLI flag: `--cluster` |
| `node_id` | string | `""` | Unique node identifier. Defaults to hostname if empty. CLI flag: `--node-id` |
| `labels` | map[string]string | empty | Custom key-value labels injected into all exported metrics. Must match `^[a-zA-Z_][a-zA-Z0-9_]*$` |

Example:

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

## Prometheus Ingestion & Scraping

Wpal exposes a standard Prometheus text format endpoint at `/metrics` (version 0.0.4) with zero external dependencies.
It can be scraped directly by Prometheus, VictoriaMetrics, or vmagent.

For the full metric reference, name-collision handling when running alongside node_exporter,
label conventions, alerting examples and the deliberate boundaries, see
[docs/PROMETHEUS.en.md](PROMETHEUS.en.md).

### Prometheus Scrape Configuration

Add a job in `prometheus.yml`:

```yaml
scrape_configs:
  - job_name: 'wpal_nodes'
    scrape_interval: 5s
    metrics_path: '/metrics'
    static_configs:
      - targets: ['192.168.1.10:8891', '192.168.1.11:8891']
```

When `server.auth_token` is set, `/metrics` requires the token as well, so the scrape config needs
`authorization: { type: Bearer, credentials: '<token>' }`.

Key metrics exported include:
- `wpal_cpu_usage_ratio`, `wpal_cpu_core_usage_ratio{cpu="0"}`, `node_load1`
- `node_memory_MemTotal_bytes`, `node_memory_MemUsed_bytes`, `node_memory_MemAvailable_bytes`
- `node_filesystem_size_bytes`, `node_filesystem_free_bytes`, `node_filesystem_usage_ratio`
- `node_disk_read_bytes_per_second`, `node_disk_written_bytes_per_second`
- `wpal_disk_read_bytes_total`, `wpal_disk_written_bytes_total`, `wpal_disk_reads_total`, `wpal_disk_writes_total`
- `wpal_disk_busy_ratio`, `wpal_disk_await_seconds`, `wpal_disk_io_in_flight`
- `node_network_receive_bytes_total`, `wpal_network_receive_bytes_per_second`
- `wpal_snapshot_age_seconds`, `wpal_collect_interval_seconds`, `wpal_exporter_resident_memory_bytes`
- `wpal_uptime_seconds`, `wpal_build_info`

Disk and network metrics come in two forms: `*_per_second` is the collector's own instantaneous
value (window fixed at one sampling interval), while `*_total` is the cumulative counter since
boot, meant for `rate()` aggregation over any window on the Prometheus side.

---

## Platform differences

| Metric | Linux | macOS | Windows |
|---|---|---|---|
| inode usage | ✅ | field exists but always 0 (APFS barely caps inodes) | depends on volume format |
| steal time | ✅ | n/a | n/a |
| Per-device disk I/O (throughput / IOPS / busy) | ✅ | ✅ (via IOKit, `in_flight` always 0) | depends on PDH counters |
| NIC link speed `speed_mbps` | ✅ | ❌ always 0 | ❌ always 0 |
| CPU frequency `freq_mhz` | ✅ | ⚠️ always 0 on Apple Silicon | ⚠️ depends on WMI |
| Context switch rate `ctx_switch_rate` | ✅ | ❌ always 0 | ❌ always 0 |
| Entropy pool `entropy` | ✅ | ❌ always 0 | ❌ always 0 |
| open file descriptors | ✅ | ✅ (kern.num_files) | not yet exposed |
| swap | ✅ | ✅ (swapfile) | ✅ (pagefile) |
| Hardware temperature `temps[]` | ✅ (reads `/sys/class/hwmon`) | ❌ empty array | ❌ empty array |

Scalar metrics a platform cannot provide are reported as `0`; list metrics (`temps[]`) get an empty
array. Neither ever aborts a snapshot.

### Where Linux hardware temperature comes from

Temperatures are read from hwmon only — the same source `lm-sensors` / `sensors` uses, with nothing
to install:

- Enumerate `/sys/class/hwmon/hwmon*/`; the `name` file becomes `chip` (e.g. `coretemp-isa-0000`,
  `nvme`), and every `tempN_input` in that directory is one sensor, converted from millidegrees to
  degrees Celsius with one decimal.
- `tempN_label` becomes the human-readable name (e.g. `Package id 0`, `Core 0`); empty when the
  driver does not provide one.
- `tempN_high` / `tempN_crit` are the high and critical thresholds. They are `0` when the driver
  does not expose them, which means "no threshold", not "0 °C" — compare only after checking they
  are greater than 0.
- Chips sharing a name (several devices of the same model) get the directory name appended on
  **every** member of the group (e.g. `coretemp-isa-0000_hwmon0`, `coretemp-isa-0000_hwmon2`) so
  that `(chip, sensor)` stays unique per host and `/metrics` never emits duplicate series; chips
  with a unique name keep it unchanged.
- Output order is fixed: chip name ascending, then sensor number in numeric order, so it never
  jitters with directory iteration order.
- Only hwmon is read, never `/sys/class/thermal`: thermal zones are coarse ACPI regions that on
  most machines do not correspond to actual CPU temperature.
- Temperature is a slow-tier item (`collect.slow_interval`, 10s by default); between samples the
  previous frame is reused, so the snapshot stays complete.
- On VMs and in containers without the host `/sys` mounted, `/sys/class/hwmon` does not exist at
  all and `temps` is an empty array.

macOS and Windows have no reliable non-privileged path to temperatures (Apple Silicon needs an
undocumented private HID interface; Windows WMI thermal zones usually require administrator rights
and often return invalid values), so temperature is deliberately not collected there and `temps`
is always an empty array.

### Where macOS per-device disk I/O comes from

With `CGO_ENABLED=0`, gopsutil compiles in `disk_darwin_nocgo` and
`disk.IOCounters()` returns `ErrNotImplementedError` outright. macOS therefore
reads the block storage driver `Statistics` dictionary from the IOKit registry
instead (the same data `iostat` uses), calling IOKit through purego — no cgo and
no external command.

Semantics and limits:

- Only whole disks whose statistics live on an `IOBlockStorageDriver` are
  reported. APFS container views (`AppleAPFSContainerScheme`) carry counters
  nearly identical to the underlying physical disk and would double the
  throughput, so they are filtered out.
- `read_bps` / `write_bps` / `read_iops` / `write_iops` come from differencing
  cumulative counters over the sampling interval, matching the Linux semantics.
- `read_bytes_total` / `write_bytes_total` / `read_ops_total` / `write_ops_total`
  pass IOKit's cumulative counters through untouched (no differencing), so external
  systems can aggregate over any window themselves.
- `await_ms` is cumulative I/O time divided by I/O count; devices that do not
  expose cumulative time report 0.
- `busy` is derived from cumulative I/O time against the sampling interval and
  capped at 100, so it is an approximation under concurrency.
- `in_flight` has no data source and is always 0.

---

## Files on disk

| File | Contents |
|---|---|
| `history.db` | fixed-size ring of samples; size is constant regardless of uptime |

It can be deleted while the service is stopped and is recreated on start.

A record is 216 bytes (v2 format; v1 used 344). The magic in the file header is
still the legacy `LITESGT1` — it is only a format identifier and has nothing to do
with the public product name. Renaming it would make every existing user's history
file fail the compatibility check and be rebuilt from scratch on upgrade, so it
stays frozen.

---

## Tuning notes

**Lower memory / less overhead** — raise `collect.interval` to `2s` or `5s`.
Sampling is the only recurring cost; dashboard animation loops automatically pause in background tabs or paused/replay mode.

**Less disk** — shorten `history.retain` (e.g. `24h` instead of `168h`) or set
`history.enabled: false`.

**Smoother charts** — lower `history.persist_interval` to `5s` for finer
history resolution (at the cost of a larger file).
