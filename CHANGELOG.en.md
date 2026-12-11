# Changelog

[中文](CHANGELOG.md) · [English](CHANGELOG.en.md)

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Linux hardware temperature: enumerate `/sys/class/hwmon` into `temps[]` (`chip` / `sensor` / `label` / `celsius` / `high` / `crit`), sampled on the slow tier; `/metrics` gains `wpal_hwmon_temp_celsius` plus `wpal_hwmon_temp_crit_celsius` / `wpal_hwmon_temp_high_celsius`. Threshold families only emit samples for sensors whose driver reports a threshold and are never padded with `0`. macOS and Windows have no reliable non-privileged path, so `temps` is always an empty array there.

## [1.1.0] - 2026-12-11

### Added

- Zero-dependency native Canvas 2D chart & bigscreen visual engine (`web/chart.js`, `web/hero.js`) replacing the 1.0 MB `echarts.min.js` bundle, plus `-tags noweb` build tag for a stripped probe binary.
- Five built-in bigscreen UI styles (`Cyber Fluid`, `Holographic Orbit`, `Quantum Dynamic`, `Kinetic Data HUD`, `Minimal`) and two layouts (`Bigscreen`, `Compact Ops`), backed by an extensible declarative registry (`web/themes.js`).
- Added the `Minimal` style: neutral grayscale palette, cards reduced to a single top hairline, a one-line hero driven by system load, and line-only charts.
- macOS per-device disk I/O now reads block storage driver statistics from the IOKit registry (the same source `iostat` uses) through purego, requiring neither cgo nor an external command; only physical block devices are reported and `in_flight` is always 0.
- Process explorer moved into an on-demand slide-over drawer (DOM skipped when closed) and built-in alerts / node hardware profile removed from the homepage for a focused telemetry cockpit.
- `server.enabled` (`--no-server`) zero-port silent mode and `server.web_ui` (`--no-ui`) toggle to serve `/metrics` and APIs without the dashboard.
- `unix://` domain socket listener support with automatic socket cleanup on exit.
- Optional lightweight token authentication (`server.auth_token` / `--token`) while keeping `/api/health` anonymous.
- Added `Sampler.OnSnapshot` Go plugin hook and removed built-in hardcoded alert rules, `events.jsonl`, and webhook delivery in favor of external plugins or Prometheus alerting rules.
- `wpal status` subcommand for instant terminal host summaries.
- Native Prometheus `/metrics` exposition and `--headless` probe mode with `iowait`, `steal`, inode, IOPS, TCP state, and FD metrics grouped strictly by metric family.
- Snapshot `disk.io[]` gained four cumulative counter fields (`read_bytes_total` / `write_bytes_total` / `read_ops_total` / `write_ops_total`), exported as same-named counters on `/metrics` so Prometheus can aggregate over any window with `rate()`; the existing rate families (`*_per_second`) are unchanged.
- `/metrics` now exports in-flight I/O (`wpal_disk_io_in_flight`) and average wait in seconds (`wpal_disk_await_seconds`); the millisecond variant is kept and marked deprecated in its HELP text.
- `/metrics` now exports exporter self-observability: resident memory, goroutine count, hot-tier sampling interval and snapshot age, so a stalled sampling loop is visible to the scraper.
- Added [docs/PROMETHEUS.en.md](docs/PROMETHEUS.en.md): full metric reference, name-collision handling when running alongside node_exporter, label conventions, alerting examples and deliberate boundaries.

### Fixed & Improved

- Linux collector now honors `SkipProcessDetails`, uses two-phase Top-N process detail lookup, zeroes initial NIC rates to avoid boot-counter spikes, and auto-detects `/host/root`.
- Added HTML escaping across dashboard DOM rendering to prevent XSS; static handler now negotiates `Accept-Encoding: gzip` and pre-renders `index.html` at startup.
- History ring store now uses `RWMutex` outside decoding/downsampling and migrates existing samples automatically when capacity changes.
- Fixed `packaging/scripts/install.sh` latest version resolution, SHA256 verification, and systemd `ExecStart` path; removed hardcoded local `GOROOT` / `GOPROXY` defaults from `Makefile` and `Dockerfile`.
- Unified the four existing styles under a restrained visual language: header and cards drop glow and corner brackets for hairline borders, heroes are rewritten as matte forms, system load is expressed implicitly (speed, amplitude, particle density, edge color temperature), and charts disable the curve halo and flow beam.
- Fixed virtual NICs such as `utun` / `awdl` / `llw` not being filtered on macOS, which leaked them into the interface list and throughput totals.
- The macOS block device list is now sorted by throughput; it previously followed Go map iteration order, so the dashboard's device list jumped around every frame.
- Per-device disk I/O is no longer truncated to the busiest 8 devices on Linux, macOS or Windows; all three now emit every device sorted by throughput (ties broken by device name). Truncation made the `device` series on `/metrics` appear and disappear with load (breaking `rate()`), and made the dashboard KPI and history curve under-count total throughput.
- Calibrated the idle RSS budget per platform: AGENTS.md, CONTRIBUTING and docs/DEVELOPMENT stated a flat "≤ 12 MiB", which does not match measurements (about 19 MiB in the default config and 18 MiB headless on macOS). They now carry per-platform limits consistent with the README, and CONTRIBUTING no longer claims `make verify` checks RSS — it does not measure memory at all.

## [1.0.0] - 2026-10-27

### Added

- Cross-platform metric collection for Linux, macOS and Windows.
  - Linux reads `/proc` directly (CPU with per-core breakdown, memory, swap,
    diskstats, network, TCP states, processes).
  - macOS and Windows use gopsutil as the cross-platform backend.
- Single static binary with the web dashboard embedded (`embed.FS`).
- Live dashboard streamed over WebSocket at one frame per second.
- Six built-in threshold rules (CPU, memory, swap, disk, inode, load per core)
  with hold/recover windows, rendered as in-dashboard highlights and an event
  stream.
- Bounded on-disk ring file for history (7 days by default, fixed size, never
  grows), with instant replay from 5 minutes to 7 days.
- Bilingual UI: Chinese by default, English one click away.
- API surface: `/api/health`, `/api/snapshot`, `/api/history`, `/api/events`,
  `/api/procs`, `WS /ws/stream`.
- Packaging for Linux (`.deb`, `.rpm`, tarball, systemd unit), macOS (tarball,
  launchd agent), Windows (`.zip`, service registration helper) and Docker.
- `curl | sh` installer for Linux and macOS.
- CI: lint, tests on Linux/macOS/Windows, cross-compile matrix with a 12 MB
  binary size budget, actionlint workflow validation, CodeQL scanning.
- Field-level verification scripts comparing the collector against a reference
  implementation, plus screenshot-level front-end comparison.

### Interface

- macOS 27 Retina inspired dashboard: unified title bar with traffic-light
  window controls, frosted-glass cards, and a light/dark theme that follows the
  system appearance.
- 2x2 live quadrant matrix — CPU (per-core breakdown), memory & swap, network
  throughput and disk I/O all stream on one screen, no tab switching required.
- On-demand drawers instead of permanent panels: a top-resource-consumer list in
  the style of iStat Menus, and a notification-centre style alert/event stream.
- Environment variables are prefixed `WPAL_*`; the pre-rename `LITESIGHT_*`
  names still work as a fallback.

### Notes

- The service listens on loopback by default. Put a reverse proxy in front of
  it to expose the dashboard.
- Platform metrics that do not exist (inode on macOS/Windows, steal time on
  non-Linux) are reported as `0` instead of failing the snapshot.

[1.1.0]: https://github.com/xuhongteng/wpal/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/xuhongteng/wpal/releases/tag/v1.0.0
