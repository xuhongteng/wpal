<div align="center">

# Wpal

**Lightweight, cross-platform server resource monitoring — one static binary, no runtime dependencies.**

[![Go](https://img.shields.io/badge/go-1.23%2B-00ADD8E?logo=go&logoColor=white)](https://go.dev)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![CI](https://github.com/xuhongteng/wpal/actions/workflows/ci.yml/badge.svg)](https://github.com/xuhongteng/wpal/actions/workflows/ci.yml)
[![Go Report Card](https://goreportcard.com/badge/github.com/xuhongteng/wpal)](https://goreportcard.com/report/github.com/xuhongteng/wpal)
[![Security](https://img.shields.io/badge/security-policy-blue.svg)](SECURITY.md)

[中文](README.md) · [English](README.en.md)

</div>

---

Wpal is a server monitoring dashboard that ships as **a single static binary**.
Copy it to any Linux, macOS or Windows machine, run it, and you get a live
dashboard in the browser — no Python, no Node, no container runtime, no database.

| | |
|---|---|
| **Binary size** | ~6.7 MB (Linux amd64, static, no cgo); ~6.5 MB with `-tags noweb` |
| **Idle memory** | ~11.5 MB RSS on Linux, ~17 MB on macOS (measured; see note below) |
| **Dependencies** | none — native Canvas dashboard embedded (optional `noweb` build tag) |
| **Datastore** | bounded ring file on disk, never grows |
| **Refresh** | 1 s sampling, WebSocket push, optional zero-port daemon, and `wpal status` CLI |

> Memory note: the Go runtime baseline and resident code pages are noticeably
> higher on macOS than on Linux. On one machine we measured a bare Go
> `net/http` server at ~9.9 MB, Wpal headless at ~17 MB, and full mode at
> ~20 MB, versus ~11.5 MB on Linux.

---

## Features

- **Sci-fi bigscreen dashboard** — zero-dependency native Canvas 2D visual engine with **5 built-in styles** (Cyber Fluid, Holographic Orbit, Quantum Dynamic, Kinetic Data HUD, Minimal) and **2 layouts** (Bigscreen / Compact Ops), plus an on-demand Process Drawer
- **Toggleable WebUI & zero-port mode** — disable only the UI (`--no-ui`) to keep `/metrics` + API, disable the HTTP server completely (`--no-server`), or bind a `unix://` domain socket
- **CLI quick view** — `wpal status` prints an instant host health summary right in SSH without a daemon
- **WebSocket streaming** — one shared sampling loop, all clients get the same frame
- **Plugin-ready hooks** — telemetry-focused core with `Sampler.OnSnapshot` Go hook and declarative `WpalTheme` registry for future alerting or custom UI plugins
- **Prometheus exporter** — native `/metrics` endpoint, `--headless` probe mode, and cluster/custom labels
- **Optional auth** — `--token` / `server.auth_token` enables lightweight token protection (disabled by default)
- **History** — 7 days by default in a bounded on-disk ring file; instant replay from 5 min to 7 days
- **Bilingual UI** — Chinese by default, English one click away
- **Runs anywhere** — bare metal, systemd, launchd, Windows Service, Docker, or `curl | sh`

---

## Screenshots

| Cyber Fluid | Holographic Orbit |
|---|---|
| ![Cyber Fluid](docs/images/style-cyber-fluid.png) | ![Holographic Orbit](docs/images/style-holo-orbit.png) |
| **Quantum Dynamic** | **Kinetic Data HUD** |
| ![Quantum Dynamic](docs/images/style-quantum.png) | ![Kinetic Data HUD](docs/images/style-kinetic-hud.png) |
| **Minimal** | |
| ![Minimal](docs/images/style-minimal.png) | |

---

## Install

### Linux

```bash
curl -fsSL https://raw.githubusercontent.com/xuhongteng/wpal/main/packaging/scripts/install.sh | sh
```

Or from a release tarball:

```bash
tar -xzf wpal_1.0.0_linux_amd64.tar.gz
sudo install -m 0755 wpal /usr/local/bin/wpal
wpal
```

The dashboard is then available at <http://127.0.0.1:8891/>.

> The service listens on loopback by default. Put it behind nginx / Caddy / IIS
> to expose it, and terminate TLS there.

### macOS

```bash
curl -fsSL https://raw.githubusercontent.com/xuhongteng/wpal/main/packaging/scripts/install.sh | sh
```

Or download the `.tar.gz` archive from [releases](https://github.com/xuhongteng/wpal/releases) and run `./wpal` (or `./wpal status`).

### Windows

Download `wpal_<version>_windows_amd64.zip` from [releases](https://github.com/xuhongteng/wpal/releases) and run `wpal.exe` (or `wpal.exe status`).

### Docker

```bash
docker run -d --name wpal \
  --pid host --network host \
  -v wpal-data:/data \
  -v /:/host/root:ro \
  ghcr.io/xuhongteng/wpal
```

`--pid host` and `--network host` let the container observe the *host's*
processes and interfaces; mounting `/` read-only at `/host/root` is
automatically detected so Wpal reads the real host mount table and disk usage
(or pass `--host-root` for a custom path).

### Packages

`.deb`, `.rpm` and `.tar.gz`/`.zip` archives are attached to every
[release](https://github.com/xuhongteng/wpal/releases), together with
SHA256 checksums and an SBOM.

A Windows MSI installer is also supported — its WiX template lives in
`packaging/windows/` and is enabled in `.goreleaser.yml` for
goreleaser ≥ 2.8 (the `wix` block ships commented out so the config stays
compatible with goreleaser 2.7).

---

## Configuration

Wpal works out of the box. To customise, drop a YAML file at
`/etc/wpal/config.yaml` (Linux) or pass `--config`:

```yaml
server:
  enabled: true
  listen: "127.0.0.1:8891"   # supports "unix:///run/wpal/wpal.sock" for zero TCP port usage
  web_ui: true               # set false to disable WebUI and serve only API + /metrics
  base_path: ""              # deploy under a sub-path, e.g. /monitor
  auth_token: ""             # optional bearer/basic/cookie token

collect:
  interval: 1s
  process_interval: 3s
  slow_interval: 10s
  include_virtual_nics: false
  top_processes: 15
  host_root: ""              # container: point at the mounted host root

history:
  enabled: true
  retain: 168h               # 7 days
  persist_interval: 10s
  data_dir: "/var/lib/wpal"
```

Every value can also be set via environment variable (`WPAL_LISTEN`,
`WPAL_DATA_DIR`, …) or command line flag. See
[docs/CONFIGURATION.en.md](docs/CONFIGURATION.en.md).

---

## Metrics

| Area | Metrics |
|---|---|
| CPU | total usage, per-core usage, user / system / iowait / steal breakdown, load 1/5/15, context switch rate, frequency |
| Memory | total / used / available / free / cached / buffers / shared, swap usage |
| Disk | per-mount capacity and inode usage, per-device read & write throughput, IOPS, busy ratio, average wait and cumulative counters |
| Network | per-interface up/down throughput and packet rate, errors, drops, TCP connection states |
| Processes | top processes by CPU and by memory, with PID, user, threads and command line |
| System | uptime, process/thread counts, file descriptor usage, entropy pool |

### Platform support

| Metric | Linux | macOS | Windows |
|---|:---:|:---:|:---:|
| CPU / memory / load | ✅ | ✅ | ✅ |
| Per-core CPU | ✅ | ✅ | ✅ |
| Disk partition capacity | ✅ | ✅ | ✅ |
| Per-device disk I/O (throughput / IOPS / busy) | ✅ | ✅ (via IOKit) | ⚠️ depends on PDH counters |
| Network throughput & TCP states | ✅ | ✅ | ✅ |
| NIC link speed `speed_mbps` | ✅ | ❌ always 0 | ❌ always 0 |
| CPU frequency `freq_mhz` | ✅ | ⚠️ always 0 on Apple Silicon | ⚠️ depends on WMI |
| Context switch rate `ctx_switch_rate` | ✅ | ❌ always 0 | ❌ always 0 |
| Entropy pool `entropy` | ✅ | ❌ always 0 | ❌ always 0 |
| inode usage | ✅ | n/a | n/a |
| steal time | ✅ | n/a | n/a |

Missing platform-specific metrics are reported as `0` rather than failing the
whole snapshot.

> Per-device disk I/O on macOS does not go through gopsutil: with `CGO_ENABLED=0`
> its `disk.IOCounters()` returns "not implemented", so the collector reads the
> block storage driver statistics from the IOKit registry instead (the same data
> `iostat` uses). Only physical block devices are reported; APFS container views
> are filtered out. `in_flight` is always 0, `busy` is approximated from cumulative
> I/O time, and `await_ms` is 0 for devices that do not expose cumulative time.

---

## HTTP API

| Endpoint | Description |
|---|---|
| `GET /api/health` | health check (always anonymous even when auth is enabled) |
| `GET /api/snapshot` | current snapshot (served from cache, never re-collects) |
| `GET /api/history?range=1h` | history series (`5m`/`1h`/`6h`/`24h`/`7d`) |
| `GET /api/procs?sort=mem` | process details on demand |
| `GET /metrics` | Prometheus text exposition (`node_exporter` conventions); see [docs/PROMETHEUS.en.md](docs/PROMETHEUS.en.md) |
| `WS /ws/stream` | live frames, one per second |

---

## Build from source

```bash
git clone https://github.com/xuhongteng/wpal.git
cd wpal
make build       # ./bin/wpal (full dashboard)
make build-noweb # ./bin/wpal-headless (-tags noweb, no embedded frontend)
make test        # unit tests
make cross       # cross-compile every target
make release     # goreleaser: all packages + checksums + SBOM
```

Requires Go 1.23 or newer. `make help` lists every target.

---

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
By participating you agree to abide by the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE) © Wpal Contributors
