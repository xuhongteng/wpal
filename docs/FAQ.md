# 常见问题

[中文](FAQ.md) · [English](FAQ.en.md)

---

### 为什么容器里显示的是容器自身的指标，而不是宿主机的？

因为容器内的 `/proc` 反映的是容器的 PID 命名空间。用 `--pid host --network host` 启动，
并把宿主根目录以只读方式挂载进来：

```bash
docker run -d --pid host --network host -v /:/host/root:ro -v data:/data \
  --entrypoint /wpal ghcr.io/xuhongteng/wpal \
  --listen 127.0.0.1:8891 --data-dir /data --host-root /host/root
```

`--host-root` 让 Wpal 能读到**宿主机**的挂载表，因此分区容量和 inode 用量是真实值，
而不是 overlay 文件系统的数值。

---

### 为什么磁盘占用和 `df` 显示的不一致？

Wpal 沿用 `free` 对 "available" 的定义：百分比按 `used / (used + 用户可用)` 计算，
其中 `available` 不含为 root 预留的部分。在默认预留 5% 的 ext4 上，这个数值会比 `df`
**低**大约 5 个百分点。`total`、`used` 和 `free` 是分别上报的，与 `df` 完全一致。

---

### 为什么刚重启完 swap 占用率就很高？

进程退出时，swap 并不会归还给操作系统——页面会一直留在 swap 里，直到有别的进程
需要那块内存为止。因此「swap 占用高但内存压力低」属于正常现象，本身不是问题；
真正需要关注的是在内存与交换区曲线上持续活跃的换入/换出（Swap I/O）抖动。

---

### Wpal 支持告警或外发通知吗？

为保持核心二进制足够小巧轻便，Wpal 不在进程内硬编码告警规则与通知渠道，提供两种接入方式：

1. **Prometheus Alertmanager（推荐）**：直接抓取 `GET /metrics` 在 Prometheus 侧统一配置告警与通知渠道；
2. **Go 插件钩子**：二次开发或嵌入集成时，可在采样器注册 `sampler.OnSnapshot(fn)` 回调外发告警。

---

### 看板有身份认证吗？

Wpal 默认绑定 `127.0.0.1`（零配置免密即插即用），同时提供按需开启的轻量令牌鉴权：

- 通过 `--token <密钥>`、环境变量 `WPAL_AUTH_TOKEN` 或 `server.auth_token` 开启（除 `/api/health` 保持匿名探活外，其余 HTTP/WS 请求均需认证）；
- 如不需要 Web 界面，可用 `--no-ui` 仅保留 `/metrics` 与 API，或用 `--no-server` / `unix://` 监听；
- 若需暴露到公网，推荐前置 nginx / Caddy 提供 TLS 加密与 OAuth / IP 白名单控制，详见[安装说明](INSTALL.md#对外暴露)。

---

### 没有公网 IP 的机器能跑吗？

能——只要能被需要访问它的浏览器访问到即可。用 SSH 隧道：

```bash
ssh -N -L 8891:127.0.0.1:8891 user@server
# 然后在本地打开 http://127.0.0.1:8891/
```

---

### 历史数据文件占多少磁盘？

`留存时长 / 落盘间隔 × 216 字节`，另加 16 条余量与 32 字节文件头，一次性分配：

| 留存时长 | 落盘间隔 | 占用 |
|---|---|---|
| 7 天 | 10s | ~13.1 MB |
| 24 小时 | 10s | ~1.9 MB |
| 7 天 | 60s | ~2.2 MB |

无论机器运行多久，该文件都不会超出这个大小。

> 单条记录 216 字节（v2 格式）。v1 是 344 字节，其中 74% 是逐核数据，
> 而历史回看并不消费逐核序列，因此 v2 把逐核槽位从 64 砍到 32。
> 升级到 v2 会重建文件，旧历史被清空。

---

### `load` 和 CPU 使用率有什么关系？

`load1` / `load5` / `load15` 表示过去 1 / 5 / 15 分钟系统可运行队列的平均长度；
在 N 核机器上，`load1` 达到 N 左右意味着核心接近满负荷，持续高于 N 则代表存在排队等待。

---

### 一个 Wpal 能监控多台机器吗？

暂时不能——一个进程监控一台机器。目前的预期做法是每台机器跑一个实例，
再用带路径前缀（或子域名）的代理聚合。中心化/agent 架构在路线图上，但尚未实现。

---

### 怎么确认 Wpal 实际采到了什么？

```bash
wpal --dump | python3 -m json.tool | head -40
```

`--dump` 输出的快照结构与 `/api/snapshot` 完全一致，是判断某个指标是"没采到"
还是"只是渲染方式不同"最快的方式。

---

### WebSocket 每隔几分钟就断一次

检查代理的读超时。nginx 需要：

```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_read_timeout 600s;
```

缺少 `Upgrade` 头时连接根本不是 WebSocket；`proxy_read_timeout` 过短则空闲连接会被切断。

---

### 怎么彻底卸载？

见[安装说明](INSTALL.md#卸载)。注意历史数据文件位于 `history.data_dir`，
除非执行 purge，否则包管理器不会删除它。

---

### API 契约在哪里看？

`internal/collector/collector.go` 是 JSON 结构的唯一真源，
HTTP 接口说明见 [CONFIGURATION.md](CONFIGURATION.md)。
