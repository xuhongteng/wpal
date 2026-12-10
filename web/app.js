/* ==========================================================================
   Wpal · 科幻大屏遥测指挥台前端引擎
   无第三方库依赖：联动 themes.js（主题/布局）、hero.js（视觉核）、chart.js（流光/柱状曲线）
   ========================================================================== */
(() => {
  'use strict';

  // ---------------------------------------------------------------- 路由与基础工具
  const BASE = (() => {
    const p = location.pathname;
    const i = p.lastIndexOf('/');
    return i > 0 ? p.slice(0, i) : '';
  })();
  const api = (p) => `${BASE}${p}`;
  const wsUrl = () =>
    `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${BASE}/ws/stream`;

  const $ = (id) => document.getElementById(id);
  const t = (key, params) => (window.I18N ? window.I18N.t(key, params) : key);
  const nf = (v, d = 1) =>
    v === undefined || v === null || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(d);

  // 对快照与进程动态文本统一进行 HTML 转义，防止恶意命令行或挂载点引发 DOM XSS
  function escapeHTML(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function bytes(b) {
    if (b === undefined || b === null) return '—';
    const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let i = 0; let n = Number(b);
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i += 1; }
    return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
  }

  function rate(bps) {
    if (bps === undefined || bps === null) return '—';
    const u = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    let i = 0; let n = Number(bps) || 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i += 1; }
    return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
  }

  function compactRate(v) {
    const n = Number(v) || 0;
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)}G`;
    if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)}M`;
    if (n >= 1024) {
      const k = n / 1024;
      return `${k.toFixed(k < 10 ? 1 : 0)}K`;
    }
    return `${n.toFixed(0)}B`;
  }

  function niceRateMax(v) {
    const n = Number(v) || 0;
    if (n <= 0) return 1024;
    return 2 ** Math.ceil(Math.log2(n));
  }

  function dur(sec) {
    if (!sec && sec !== 0) return '—';
    const s = Math.floor(sec);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return d > 0 ? `${d}d ${h}h${String(m).padStart(2, '0')}m`
                 : `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  const toDate = (v) => {
    if (v instanceof Date) return v;
    const n = Number(v);
    if (!Number.isFinite(n)) return new Date();
    return new Date(n < 1e12 ? n * 1000 : n);
  };

  const clockText = (d) => {
    const x = toDate(d);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(x.getHours())}:${p(x.getMinutes())}:${p(x.getSeconds())}`;
  };

  const historyTimeFmt = (range, spanSec) => {
    const p = (n) => String(n).padStart(2, '0');
    if (range === '24h' || range === '7d' || spanSec >= 12 * 3600) {
      return (ts) => {
        const x = toDate(ts);
        return `${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`;
      };
    }
    return (ts) => {
      const x = toDate(ts);
      return `${p(x.getHours())}:${p(x.getMinutes())}:${p(x.getSeconds())}`;
    };
  };

  const historyLabelGap = (spanSec) => (spanSec >= 12 * 3600 ? 48 : 30);

  function hexRgba(hex, a) {
    if (!hex || hex[0] !== '#') return `rgba(0,240,255,${a})`;
    let h = hex.slice(1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const r = parseInt(h.slice(0, 2), 16) || 0;
    const g = parseInt(h.slice(2, 4), 16) || 0;
    const b = parseInt(h.slice(4, 6), 16) || 0;
    return `rgba(${r},${g},${b},${a})`;
  }

  // ---------------------------------------------------------------- 数字平滑动画
  const numAnimState = new Map();
  function animateNumber(el, targetVal, decimals = 1, suffix = '') {
    if (!el) return;
    const next = Number(targetVal);
    if (!Number.isFinite(next)) { el.textContent = `—${suffix}`; return; }
    const entry = numAnimState.get(el) || { current: next, raf: 0 };
    const startVal = entry.current;
    if (Math.abs(next - startVal) < 0.05) {
      entry.current = next;
      el.textContent = `${next.toFixed(decimals)}${suffix}`;
      numAnimState.set(el, entry);
      return;
    }
    if (entry.raf) cancelAnimationFrame(entry.raf);
    const t0 = performance.now();
    const duration = 360;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / duration);
      const ease = 1 - (1 - k) ** 3;
      const cur = startVal + (next - startVal) * ease;
      entry.current = cur;
      el.textContent = `${cur.toFixed(decimals)}${suffix}`;
      if (k < 1) entry.raf = requestAnimationFrame(step);
      else entry.raf = 0;
    };
    entry.raf = requestAnimationFrame(step);
    numAnimState.set(el, entry);
  }

  // ---------------------------------------------------------------- 状态管理
  let mode = 'live';
  let paused = false;
  let last = null;
  let drawerOpen = false;
  let procSearchQuery = '';
  let procSortCol = 'cpu';
  let procSortAsc = false;
  const expandedList = { net: false, disk: false };

  const MAX_PTS = 180;
  const live = {
    ts: [],
    cpu: [], cpuUser: [], cpuSys: [], cpuIO: [], cpuSteal: [],
    mem: [], swap: [],
    diskR: [], diskW: [],
    netRx: [], netTx: [],
  };

  function pushLive(s) {
    const br = (s.cpu || {}).breakdown || {};
    const io = (s.disk || {}).io || [];
    const ifs = (s.net || {}).interfaces || [];
    live.ts.push(s.ts);
    live.cpu.push(s.cpu ? s.cpu.total : 0);
    live.cpuUser.push(br.user || 0);
    live.cpuSys.push(br.system || 0);
    live.cpuIO.push(br.iowait || 0);
    live.cpuSteal.push(br.steal || 0);
    live.mem.push(s.mem ? s.mem.percent : 0);
    live.swap.push(s.mem ? s.mem.swap_percent : 0);
    live.diskR.push(io.reduce((a, d) => a + (d.read_bps || 0), 0));
    live.diskW.push(io.reduce((a, d) => a + (d.write_bps || 0), 0));
    live.netRx.push(ifs.reduce((a, x) => a + (x.rx_bps || 0), 0));
    live.netTx.push(ifs.reduce((a, x) => a + (x.tx_bps || 0), 0));
    if (live.ts.length > MAX_PTS) {
      Object.values(live).forEach((arr) => arr.shift());
    }
  }

  function isLiveFlowActive() {
    return mode === 'live' && !paused;
  }

  // ---------------------------------------------------------------- 四路流光/柱状图表
  const charts = {};
  let chartsReady = false;
  const GRID = { left: 46, right: 12, top: 10, bottom: 20 };

  function makeTip(valFmt) {
    return (params) => {
      if (!params || !params.length) return '';
      const head = `<div style="margin-bottom:3px;font-weight:700">${escapeHTML(params[0].axisValueLabel)}</div>`;
      const rows = params.map((p) =>
        `<div style="display:flex;justify-content:space-between;gap:12px">` +
        `<span><i style="display:inline-block;width:6px;height:6px;border-radius:50%;background:${escapeHTML(p.color)};margin-right:5px"></i>${escapeHTML(p.seriesName)}</span>` +
        `<b style="font-family:monospace">${escapeHTML(valFmt(p.value))}</b></div>`
      ).join('');
      return head + rows;
    };
  }

  function flatArea(hex, topA, botA) {
    return {
      color: {
        type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
        colorStops: [
          { offset: 0, color: hexRgba(hex, topA) },
          { offset: 1, color: hexRgba(hex, botA) },
        ],
      },
    };
  }

  function catAxis(data, formatter, interval) {
    const label = { color: window.WpalTheme.getColors().muted, formatter };
    if (typeof interval === 'number') label.interval = interval;
    return { type: 'category', data, boundaryGap: false, axisLabel: label };
  }

  function rateAxis(arrA, arrB) {
    const c = window.WpalTheme.getColors();
    let peak = 0;
    for (let i = 0; i < arrA.length; i += 1) {
      if (arrA[i] > peak) peak = arrA[i];
      if (arrB && arrB[i] > peak) peak = arrB[i];
    }
    return {
      min: 0,
      max: niceRateMax(peak * 1.15),
      axisLabel: { color: c.muted, formatter: (v) => `${compactRate(v)}/s` },
      splitLine: { lineStyle: { color: c.grid } },
    };
  }

  function initCharts() {
    if (chartsReady) return;
    chartsReady = true;
    charts.cpu = window.WpalChart.init($('chart-cpu'));
    charts.mem = window.WpalChart.init($('chart-mem'));
    charts.disk = window.WpalChart.init($('chart-disk'));
    charts.net = window.WpalChart.init($('chart-net'));
    updateChartTheme();
  }

  function updateChartTheme() {
    if (!chartsReady) return;
    const skinSpec = window.WpalTheme.getSkin();
    const colors = skinSpec.colors;
    const renderStyle = skinSpec.chartMode === 'bars' ? 'bars' : 'area';
    const flow = isLiveFlowActive();

    const base = {
      group: 'telemetry',
      liveFlow: flow,
      renderStyle,
      // 内置皮肤统一采用克制语言：关闭曲线外晕与流光束，只留一根干净的线
      softLine: true,
      // 极致简约再进一步：连压低后的外晕与端点呼吸光环都去掉
      bareLine: skinSpec.id === 'minimal',
      emptyText: t('chart.waiting'),
      grid: GRID,
      axisPointer: { lineStyle: { color: colors.pointer } },
    };
    // 极致简约：面积填充压到几乎不可见，图表只留线条；其余皮肤沿用原浓度
    const areaK = skinSpec.id === 'minimal' ? 0.2 : 1;
    const area = (hex, topA, botA) => flatArea(hex, topA * areaK, botA * areaK);
    const tip = (valFmt) => ({
      backgroundColor: colors.tooltipBg,
      borderColor: colors.tooltipBorder,
      textStyle: { color: colors.text },
      formatter: makeTip(valFmt),
    });

    charts.cpu.setOption({
      ...base,
      tooltip: tip((v) => `${nf(v, 1)}%`),
      xAxis: catAxis([], (ts) => clockText(ts * 1000)),
      yAxis: {
        min: 0,
        max: (v) => Math.min(100, Math.max(25, Math.ceil((v.max * 1.25) / 10) * 10)),
        axisLabel: { color: colors.muted, formatter: '{value}%' },
        splitLine: { lineStyle: { color: colors.grid } },
      },
      series: [
        { name: t('lg.user'), renderStyle, stack: 'c', lineStyle: { width: 0 }, areaStyle: area(colors.cpuUser, 0.44, 0.04), data: [] },
        { name: t('lg.system'), renderStyle, stack: 'c', lineStyle: { width: 0 }, areaStyle: area(colors.cpuSys, 0.36, 0.04), data: [] },
        { name: 'I/O', renderStyle, stack: 'c', lineStyle: { width: 0 }, areaStyle: area(colors.iowait, 0.42, 0.04), data: [] },
        { name: 'Total', renderStyle, lineStyle: { width: 2, color: colors.cpu }, data: [] },
      ],
    }, true);

    charts.mem.setOption({
      ...base,
      tooltip: tip((v) => `${nf(v, 1)}%`),
      xAxis: catAxis([], (ts) => clockText(ts * 1000)),
      yAxis: {
        min: 0,
        max: 100,
        axisLabel: { color: colors.muted, formatter: '{value}%' },
        splitLine: { lineStyle: { color: colors.grid } },
      },
      series: [
        { name: t('lg.used'), renderStyle, lineStyle: { width: 2, color: colors.mem }, areaStyle: area(colors.mem, 0.28, 0.03), data: [] },
        { name: t('lg.swap'), renderStyle, lineStyle: { width: 1.5, color: colors.swap, type: 'dashed' }, areaStyle: area(colors.swap, 0.08, 0.01), data: [] },
      ],
    }, true);

    charts.disk.setOption({
      ...base,
      tooltip: tip((v) => rate(v)),
      xAxis: catAxis([], (ts) => clockText(ts * 1000)),
      yAxis: {
        min: 0,
        axisLabel: { color: colors.muted, formatter: (v) => `${compactRate(v)}/s` },
        splitLine: { lineStyle: { color: colors.grid } },
      },
      series: [
        { name: t('lg.read'), renderStyle, lineStyle: { width: 2, color: colors.diskRead }, areaStyle: area(colors.diskRead, 0.26, 0.02), data: [] },
        { name: t('lg.write'), renderStyle, lineStyle: { width: 1.8, color: colors.diskWrite }, areaStyle: area(colors.diskWrite, 0.22, 0.02), data: [] },
      ],
    }, true);

    charts.net.setOption({
      ...base,
      tooltip: tip((v) => rate(v)),
      xAxis: catAxis([], (ts) => clockText(ts * 1000)),
      yAxis: {
        min: 0,
        axisLabel: { color: colors.muted, formatter: (v) => `${compactRate(v)}/s` },
        splitLine: { lineStyle: { color: colors.grid } },
      },
      series: [
        { name: 'RX', renderStyle, lineStyle: { width: 2, color: colors.netRx }, areaStyle: area(colors.netRx, 0.28, 0.02), data: [] },
        { name: 'TX', renderStyle, lineStyle: { width: 1.8, color: colors.netTx }, areaStyle: area(colors.netTx, 0.22, 0.02), data: [] },
      ],
    }, true);

    if (mode === 'live' && live.ts.length) flushLiveCharts();
  }

  function flushLiveCharts() {
    if (!chartsReady || mode !== 'live') return;
    const flow = isLiveFlowActive();
    const ax = catAxis(live.ts, (ts) => clockText(ts * 1000));
    charts.cpu.setOption({
      liveFlow: flow,
      xAxis: ax,
      series: [{ data: live.cpuUser }, { data: live.cpuSys }, { data: live.cpuIO }, { data: live.cpu }],
    });
    charts.mem.setOption({
      liveFlow: flow,
      xAxis: ax,
      series: [{ data: live.mem }, { data: live.swap }],
    });
    charts.disk.setOption({
      liveFlow: flow,
      xAxis: ax,
      yAxis: rateAxis(live.diskR, live.diskW),
      series: [{ data: live.diskR }, { data: live.diskW }],
    });
    charts.net.setOption({
      liveFlow: flow,
      xAxis: ax,
      yAxis: rateAxis(live.netRx, live.netTx),
      series: [{ data: live.netRx }, { data: live.netTx }],
    });
  }

  // ---------------------------------------------------------------- 模式切换与历史回放
  function updateModeUI() {
    const flow = isLiveFlowActive();
    if (window.WpalVisuals) window.WpalVisuals.setLiveFlow(flow);
    Object.values(charts).forEach((c) => c && c.setOption({ liveFlow: flow }));

    const badge = $('status-badge');
    const lbl = $('status-label');
    if (badge && lbl) {
      badge.classList.toggle('is-paused', paused && mode === 'live');
      lbl.textContent = mode !== 'live' ? mode.toUpperCase() : (paused ? t('nav.pause') : t('status.live'));
    }

    const pBtn = $('pause-btn');
    const pLbl = $('pause-label');
    if (pBtn) pBtn.classList.toggle('active', paused);
    if (pLbl) pLbl.textContent = paused ? t('nav.resume') : t('nav.pause');

    const pBanner = $('pause-banner');
    const pText = $('pause-banner-text');
    if (pBanner && pText) {
      const showPause = mode === 'live' && paused;
      pBanner.classList.toggle('hidden', !showPause);
      if (showPause) pText.textContent = t('status.paused', { time: last ? clockText(last.ts) : '—' });
    }
  }

  async function loadHistory(range) {
    mode = range;
    updateModeUI();
    try {
      const h = await (await fetch(api(`/api/history?range=${encodeURIComponent(range)}`))).json();
      if (!chartsReady || mode !== range) return;
      const ts = h.ts || [];
      const brk = h.cpu_brk || [];
      const spanSec = ts.length > 1 ? ts[ts.length - 1] - ts[0] : 0;
      const fmt = historyTimeFmt(range, spanSec);
      const ax = catAxis(ts, (v) => fmt(v), historyLabelGap(spanSec));

      const pick = (key) => ts.map((_, i) => (brk[i] || {})[key] || 0);
      charts.cpu.setOption({
        liveFlow: false,
        xAxis: ax,
        series: [{ data: pick('user') }, { data: pick('system') }, { data: pick('iowait') }, { data: h.cpu || [] }],
      });
      charts.mem.setOption({
        liveFlow: false,
        xAxis: ax,
        series: [{ data: h.mem || [] }, { data: h.swap || [] }],
      });

      const ioR = []; const ioW = [];
      (h.diskio || []).forEach((m) => {
        let r = 0; let w = 0;
        Object.values(m || {}).forEach((v) => { r += v[0] || 0; w += v[1] || 0; });
        ioR.push(r); ioW.push(w);
      });
      charts.disk.setOption({ liveFlow: false, xAxis: ax, yAxis: rateAxis(ioR, ioW), series: [{ data: ioR }, { data: ioW }] });

      const netRx = []; const netTx = [];
      (h.net || []).forEach((m) => {
        let rx = 0; let tx = 0;
        Object.values(m || {}).forEach((v) => { rx += v[0] || 0; tx += v[1] || 0; });
        netRx.push(rx); netTx.push(tx);
      });
      charts.net.setOption({ liveFlow: false, xAxis: ax, yAxis: rateAxis(netRx, netTx), series: [{ data: netRx }, { data: netTx }] });

      const hBanner = $('history-banner');
      const hText = $('history-banner-text');
      if (hBanner && hText) {
        hBanner.classList.remove('hidden');
        hText.textContent = t('status.history', { range: t(`nav.${range}`), n: h.count || 0 });
      }
      const hint = t('hint.history', { range: t(`nav.${range}`), n: h.count || 0 });
      ['cpu-panel-meta', 'mem-panel-meta', 'disk-chart-meta', 'net-chart-meta'].forEach((id) => {
        if ($(id)) $(id).textContent = hint;
      });
    } catch (err) {
      console.error('[wpal] 历史数据加载失败:', err);
    }
  }

  function backToLive() {
    mode = 'live';
    const hBanner = $('history-banner');
    if (hBanner) hBanner.classList.add('hidden');
    document.querySelectorAll('#range-group .seg').forEach((b) => {
      b.classList.toggle('active', b.dataset.range === 'live');
    });
    updateModeUI();
    flushLiveCharts();
    if (last) renderAllViews(last);
  }

  // ---------------------------------------------------------------- 分区聚合并行列表辅助
  function groupPartitions(parts) {
    const map = new Map();
    for (const p of (parts || [])) {
      const key = `${p.device || ''}|${p.total || 0}|${p.used || 0}|${p.free || 0}`;
      const hit = map.get(key);
      if (!hit) {
        map.set(key, { ...p, count: 1 });
        continue;
      }
      hit.count += 1;
      if (String(p.mount).length < String(hit.mount).length) {
        const n = hit.count;
        Object.assign(hit, p, { count: n });
      }
    }
    return [...map.values()].sort((a, b) => (b.percent || 0) - (a.percent || 0));
  }

  function barClass(pct) {
    if (pct >= 88) return 'is-danger';
    if (pct >= 72) return 'is-warn';
    return '';
  }

  function rowHTML(k, pct, val, title) {
    const p = Math.min(100, Math.max(0, Number(pct) || 0));
    return `<div class="row"${title ? ` title="${escapeHTML(title)}"` : ''}>` +
      `<span class="row-key">${escapeHTML(k)}</span>` +
      `<span class="row-bar"><div class="row-bar-fill ${barClass(p)}" style="width:${p.toFixed(1)}%"></div></span>` +
      `<span class="row-val">${escapeHTML(val)}</span></div>`;
  }

  // ---------------------------------------------------------------- 视图渲染
  function renderTop(s) {
    const host = s.host || {};
    if ($('node-host')) $('node-host').textContent = host.label || host.hostname || '—';
    if ($('node-meta')) {
      $('node-meta').textContent = host.ip || '';
      $('node-meta').classList.toggle('hidden', !host.ip);
    }
    if ($('uptime-val')) $('uptime-val').textContent = `${t('top.uptime')} ${dur(host.uptime)}`;
  }

  function renderTelemetry(s) {
    const cpu = s.cpu || {};
    const br = cpu.breakdown || {};
    const mem = s.mem || {};
    const disk = s.disk || {};
    const parts = disk.partitions || [];
    const ios = disk.io || [];
    const net = s.net || {};
    const ifs = net.interfaces || [];
    const tcp = net.tcp || {};
    const sys = s.sys || {};

    const cpuPct = Math.min(100, Math.max(0, cpu.total || 0));
    const memPct = Math.min(100, Math.max(0, mem.percent || 0));
    const groups = groupPartitions(parts);
    const worst = groups.length ? groups[0] : null;
    const diskPct = worst ? Math.min(100, Math.max(0, worst.percent || 0)) : 0;

    const rBps = ios.reduce((a, d) => a + (d.read_bps || 0), 0);
    const wBps = ios.reduce((a, d) => a + (d.write_bps || 0), 0);
    const rxBps = ifs.reduce((a, x) => a + (x.rx_bps || 0), 0);
    const txBps = ifs.reduce((a, x) => a + (x.tx_bps || 0), 0);
    const rIOPS = ios.reduce((a, d) => a + (d.read_iops || 0), 0);
    const wIOPS = ios.reduce((a, d) => a + (d.write_iops || 0), 0);

    // 左侧紧凑 KPI 读数
    animateNumber($('kpi-cpu'), cpuPct, 1, '%');
    if ($('kpi-cpu-sub')) $('kpi-cpu-sub').textContent = t('quad.cpu.sub', { l1: nf(cpu.load1, 2), l5: nf(cpu.load5, 2), cores: cpu.cores || 0 });
    animateNumber($('kpi-mem'), memPct, 1, '%');
    if ($('kpi-mem-sub')) $('kpi-mem-sub').textContent = `${compactRate(mem.used)}/${compactRate(mem.total)} · Swap ${nf(mem.swap_percent || 0, 0)}%`;
    animateNumber($('kpi-disk'), diskPct, 1, '%');
    if ($('kpi-disk-sub')) $('kpi-disk-sub').textContent = worst ? `${worst.mount} · ${bytes(worst.free)}` : '—';
    if ($('kpi-net')) $('kpi-net').textContent = `↓${compactRate(rxBps)} ↑${compactRate(txBps)}`;
    if ($('kpi-net-sub')) $('kpi-net-sub').textContent = t('kpi.tcp', { total: net.tcp_total || 0, estab: tcp.ESTABLISHED || 0 });
    if ($('gauges-meta')) $('gauges-meta').textContent = `U ${nf(br.user, 0)}% · S ${nf(br.system, 0)}%`;

    // 中央舞台底部系统摘要读数（四维明细已集成在 Canvas 翼展标尺中）
    if ($('hero-sys-meta')) $('hero-sys-meta').textContent = t('sys.procs', { procs: sys.procs || 0, threads: sys.threads || 0 });
    if ($('hero-tcp-meta')) {
      $('hero-tcp-meta').textContent = sys.fd_max > 0
        ? t('sys.fd', { used: sys.fd_used || 0, max: sys.fd_max })
        : t('kpi.tcp', { total: net.tcp_total || 0, estab: tcp.ESTABLISHED || 0 });
    }

    // 底部与曲线头部摘要
    if (mode === 'live') {
      if ($('cpu-panel-meta')) $('cpu-panel-meta').textContent = `${nf(cpuPct, 1)}%`;
      if ($('mem-panel-meta')) $('mem-panel-meta').textContent = `${nf(memPct, 1)}%`;
      if ($('disk-chart-meta')) $('disk-chart-meta').textContent = `R ${compactRate(rBps)} · W ${compactRate(wBps)}`;
      if ($('net-chart-meta')) $('net-chart-meta').textContent = `↓${compactRate(rxBps)} ↑${compactRate(txBps)}`;
    }
    if ($('disk-panel-meta')) $('disk-panel-meta').textContent = t('kpi.iops', { r: Math.round(rIOPS), w: Math.round(wIOPS) });
    if ($('net-panel-meta')) $('net-panel-meta').textContent = t('kpi.tcp', { total: net.tcp_total || 0, estab: tcp.ESTABLISHED || 0 });
    if ($('st-meta')) {
      const h = s.host || {};
      $('st-meta').textContent = `${h.os || h.kernel || ''} · ${cpu.cores || 0}C · ${t('kpi.procs', { procs: sys.procs || 0, threads: sys.threads || 0 })}`;
    }

    // 核心拓扑微缩条与画布状态同步
    const cores = cpu.percore || [];
    if ($('cores-meta')) {
      let cm = t('cores.load', { load1: nf(cpu.load1, 2), cores: cpu.cores || 0 });
      if ((br.steal || 0) >= 0.5) cm += ` · ${t('cores.steal', { v: nf(br.steal, 1) })}`;
      $('cores-meta').textContent = cm;
    }
    const coreGrid = $('core-grid');
    if (coreGrid) {
      coreGrid.innerHTML = cores.map((c, idx) => {
        const b = Math.min(100, Math.max(0, c.busy || 0));
        return `<div class="core" title="C${idx}: ${nf(b, 1)}%"><div class="core-fill" style="width:${b.toFixed(0)}%"></div></div>`;
      }).join('');
    }

    // 右翼存储水位与块设备 I/O
    const diskRows = $('disk-rows');
    if (diskRows) {
      const limit = expandedList.disk ? groups.length : 4;
      const shown = groups.slice(0, limit);
      let html = shown.map((p) => {
        const label = p.count > 1 ? `${p.mount} (${t('disk.sharepool', { n: p.count })})` : p.mount;
        const val = `${nf(p.percent, 0)}% · ${bytes(p.free)}`;
        const tip = `${p.device || ''} · ${p.fstype || ''} · ${t('disk.inode', { pct: nf(p.inode_percent || 0, 1) })}`;
        return rowHTML(label, p.percent, val, tip);
      }).join('');
      if (groups.length > 4) {
        html += `<button class="list-toggle" data-list="disk" type="button">${escapeHTML(expandedList.disk ? t('list.collapse') : t('list.expand', { n: groups.length }))}</button>`;
      }
      diskRows.innerHTML = html || `<div class="card-meta">${escapeHTML(t('empty.data'))}</div>`;
    }

    if ($('disk-io-label')) $('disk-io-label').classList.toggle('hidden', ios.length === 0);
    const diskIoList = $('disk-io-list');
    if (diskIoList) {
      diskIoList.innerHTML = ios.slice(0, 4).map((d) =>
        `<div class="io-row"><span class="io-dev">${escapeHTML(d.name)}</span>` +
        `<span class="io-stat">R ${escapeHTML(compactRate(d.read_bps))} W ${escapeHTML(compactRate(d.write_bps))} · ${Math.round((d.read_iops || 0) + (d.write_iops || 0))} IO/s · ${nf(d.busy, 0)}%</span></div>`
      ).join('');
    }

    // 右翼网卡明细、TCP 状态与内存构成
    const netRows = $('net-rows');
    if (netRows) {
      const sorted = [...ifs].sort((a, b) => ((b.rx_bps || 0) + (b.tx_bps || 0)) - ((a.rx_bps || 0) + (a.tx_bps || 0)));
      const maxRate = Math.max(1024, ...sorted.map((x) => (x.rx_bps || 0) + (x.tx_bps || 0)));
      const limit = expandedList.net ? sorted.length : 4;
      let html = sorted.slice(0, limit).map((x) => {
        const tot = (x.rx_bps || 0) + (x.tx_bps || 0);
        const pct = Math.min(100, (tot / maxRate) * 100);
        const tip = `${x.name}${x.speed_mbps ? ` (${x.speed_mbps}M)` : ''} · Err ${x.err_in || 0}/${x.err_out || 0}`;
        return rowHTML(x.name, pct, `↓${compactRate(x.rx_bps)} ↑${compactRate(x.tx_bps)}`, tip);
      }).join('');
      if (sorted.length > 4) {
        html += `<button class="list-toggle" data-list="net" type="button">${escapeHTML(expandedList.net ? t('list.collapse') : t('list.expand', { n: sorted.length }))}</button>`;
      }
      netRows.innerHTML = html || `<div class="card-meta">${escapeHTML(t('empty.data'))}</div>`;
    }

    const tcpStrip = $('tcp-strip');
    if (tcpStrip) {
      const keys = ['ESTABLISHED', 'LISTEN', 'TIME_WAIT', 'CLOSE_WAIT'];
      tcpStrip.innerHTML = keys
        .filter((k) => (tcp[k] || 0) > 0 || k === 'ESTABLISHED')
        .map((k) => `<span class="tcp-chip">${escapeHTML(k)}<strong>${tcp[k] || 0}</strong></span>`)
        .join('');
    }

    const memRows = $('mem-rows');
    if (memRows) {
      const total = mem.total || 1;
      const rows = [
        rowHTML(t('row.used'), memPct, `${bytes(mem.used)} / ${bytes(mem.total)}`),
        rowHTML(t('row.cached'), ((mem.cached || 0) / total) * 100, bytes(mem.cached)),
      ];
      if ((mem.swap_total || 0) > 0) {
        rows.push(rowHTML(t('row.swap'), mem.swap_percent || 0, `${bytes(mem.swap_used)} / ${bytes(mem.swap_total)}`));
      }
      memRows.innerHTML = rows.join('');
    }

    // 同步 Canvas 2D 中央视觉核与双组件实测状态
    if (window.WpalVisuals) {
      window.WpalVisuals.updateState({
        cpu: cpuPct,
        mem: memPct,
        swap: mem.swap_percent || 0,
        diskMax: diskPct,
        diskReadBps: rBps,
        diskWriteBps: wBps,
        netRxBps: rxBps,
        netTxBps: txBps,
        load1: cpu.load1 || 0,
        tcpEstab: tcp.ESTABLISHED || 0,
        tcpTotal: net.tcp_total || 0,
        cores: cores.map((c) => c.busy || 0),
        labels: {
          cpu: t('metric.cpu'),
          mem: t('metric.memory'),
          disk: t('metric.disk'),
          net: t('metric.network'),
          swap: t('lg.swap'),
          totalLoad: t('hero.total_load'),
          bottleneck: t('hero.bottleneck'),
          tierOptimal: t('hero.tier.optimal'),
          tierActive: t('hero.tier.active'),
          tierHeavy: t('hero.tier.heavy'),
          tierCritical: t('hero.tier.critical'),
        },
      });
    }

    // 仅在进程抽屉打开时才渲染表格 DOM，避免后台空转重绘
    if ($('proc-badge')) $('proc-badge').textContent = String(sys.procs || (s.procs || []).length || 0);
    if (drawerOpen) renderProcs(s);
  }

  // ---------------------------------------------------------------- 按需进程抽屉渲染
  function openDrawer() {
    drawerOpen = true;
    $('drawer-backdrop')?.classList.remove('hidden');
    $('proc-drawer')?.classList.remove('hidden');
    $('proc-drawer-toggle')?.setAttribute('aria-expanded', 'true');
    if (last) renderProcs(last);
    $('proc-search')?.focus();
  }

  function closeDrawer() {
    drawerOpen = false;
    $('drawer-backdrop')?.classList.add('hidden');
    $('proc-drawer')?.classList.add('hidden');
    $('proc-drawer-toggle')?.setAttribute('aria-expanded', 'false');
  }

  function renderProcs(s) {
    const tbody = $('proc-tbody');
    if (!tbody) return;

    const merged = new Map();
    [...(s.procs || []), ...(s.procs_mem || [])].forEach((p) => {
      if (p && p.pid != null && !merged.has(p.pid)) merged.set(p.pid, p);
    });
    const all = [...merged.values()];
    const q = procSearchQuery.toLowerCase();
    const filtered = q
      ? all.filter((p) =>
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.user || '').toLowerCase().includes(q) ||
          String(p.cmd || '').toLowerCase().includes(q) ||
          String(p.pid).includes(q)
        )
      : all;

    filtered.sort((a, b) => {
      let cmp = 0;
      if (procSortCol === 'name' || procSortCol === 'user' || procSortCol === 'state') {
        const av = String(procSortCol === 'state' ? (a.status || '') : (a[procSortCol] || ''));
        const bv = String(procSortCol === 'state' ? (b.status || '') : (b[procSortCol] || ''));
        cmp = av.localeCompare(bv);
      } else {
        const key = procSortCol === 'mem' ? 'mem_pct' : procSortCol;
        cmp = (Number(a[key]) || 0) - (Number(b[key]) || 0);
      }
      return procSortAsc ? cmp : -cmp;
    });

    if ($('proc-drawer-count')) {
      $('proc-drawer-count').textContent = t('drawer.procs.count', { shown: filtered.length, total: all.length });
    }

    tbody.innerHTML = filtered.map((p) => {
      const rawName = String(p.name || '—');
      const shortName = rawName.includes('/') ? (rawName.split('/').pop() || rawName) : rawName;
      const cmdText = p.cmd || p.name || '—';
      return `<tr class="prow" title="${escapeHTML(cmdText)}">` +
        `<td class="num">${escapeHTML(p.pid)}</td>` +
        `<td>${escapeHTML(shortName)}</td>` +
        `<td>${escapeHTML(p.user || '—')}</td>` +
        `<td><span class="state-tag">${escapeHTML(p.status || '—')}</span></td>` +
        `<td class="num">${nf(p.cpu || 0, 1)}%</td>` +
        `<td class="num">${nf(p.mem_pct || 0, 1)}%</td>` +
        `<td class="num">${escapeHTML(bytes(p.rss))}</td>` +
        `<td class="num">${escapeHTML(p.threads || 0)}</td>` +
        `<td class="td-cmd">${escapeHTML(cmdText)}</td>` +
        `</tr>`;
    }).join('');
  }

  function renderAllViews(s) {
    renderTop(s);
    renderTelemetry(s);
  }

  // ---------------------------------------------------------------- 主题与布局选择器
  function syncThemeUI() {
    const theme = window.WpalTheme;
    if (!theme) return;
    const spec = theme.getSkin();

    if (window.WpalVisuals) window.WpalVisuals.setSkin(spec.id);
    if ($('skin-current')) $('skin-current').textContent = t(spec.nameKey);
    if ($('hero-title') && spec.heroTitleKey) $('hero-title').textContent = t(spec.heroTitleKey);

    const menu = $('skin-menu');
    if (menu) {
      menu.innerHTML = theme.listSkins().map((sk) => {
        const dots = (sk.swatch || []).map((col) => `<i style="background:${escapeHTML(col)}"></i>`).join('');
        return `<button class="picker-item${sk.id === spec.id ? ' active' : ''}" data-skin-id="${escapeHTML(sk.id)}" type="button" role="menuitem">` +
          `<span>${escapeHTML(t(sk.nameKey))}</span><span class="swatches">${dots}</span></button>`;
      }).join('');
    }

    const layLbl = $('layout-label');
    if (layLbl) {
      layLbl.textContent = t(theme.layout === 'compact' ? 'layout.compact' : 'layout.bigscreen');
    }
  }

  function applyStaticText() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
    });
    document.title = t('app.title');
    syncThemeUI();
    updateModeUI();
  }

  // ---------------------------------------------------------------- 数据传输（REST + WS）
  function applySnapshot(s) {
    if (!s) return;
    last = s;
    pushLive(s);
    if (isLiveFlowActive()) {
      flushLiveCharts();
      renderAllViews(s);
    } else if (!paused) {
      renderTop(s);
    }
  }

  function setConn(on) {
    const banner = $('conn-banner');
    const badge = $('status-badge');
    if (banner) banner.classList.toggle('hidden', on);
    if (badge) badge.classList.toggle('is-off', !on);
  }

  let ws = null;
  let retry = 0;
  function connect() {
    try { ws = new WebSocket(wsUrl()); } catch (_) { setConn(false); return; }
    ws.onopen = () => { retry = 0; setConn(true); };
    ws.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.type === 'error') { setConn(false); return; }
        setConn(true);
        applySnapshot(d);
      } catch (_) { /* ignore */ }
    };
    ws.onclose = () => {
      setConn(false);
      retry += 1;
      setTimeout(connect, Math.min(8000, 800 * retry));
    };
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  }

  async function bootstrap() {
    try {
      applySnapshot(await (await fetch(api('/api/snapshot'))).json());
    } catch (e) {
      console.error('[wpal] 初始快照加载失败:', e);
    }
    connect();
  }

  // ---------------------------------------------------------------- 交互事件绑定
  function bindEvents() {
    $('range-group')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-range]');
      if (!btn) return;
      $('range-group').querySelectorAll('.seg').forEach((b) => b.classList.toggle('active', b === btn));
      const r = btn.dataset.range;
      if (r === 'live') backToLive(); else loadHistory(r);
    });

    $('pause-btn')?.addEventListener('click', () => {
      paused = !paused;
      updateModeUI();
      if (!paused && last && mode === 'live') {
        flushLiveCharts();
        renderAllViews(last);
      }
    });

    $('resume-inline')?.addEventListener('click', () => {
      paused = false;
      updateModeUI();
      if (last && mode === 'live') { flushLiveCharts(); renderAllViews(last); }
    });

    $('back-live')?.addEventListener('click', backToLive);

    // 皮肤下拉选择
    const skinBtn = $('skin-btn');
    const skinMenu = $('skin-menu');
    skinBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = skinMenu?.classList.toggle('open');
      skinBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
    skinMenu?.addEventListener('click', (e) => {
      const item = e.target.closest('[data-skin-id]');
      if (!item) return;
      window.WpalTheme?.applySkin(item.dataset.skinId);
      skinMenu.classList.remove('open');
      skinBtn?.setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('click', () => {
      if (skinMenu?.classList.contains('open')) {
        skinMenu.classList.remove('open');
        skinBtn?.setAttribute('aria-expanded', 'false');
      }
    });

    // 布局切换（全景大屏 <-> 紧凑运维）
    $('layout-toggle')?.addEventListener('click', () => {
      const next = window.WpalTheme?.layout === 'compact' ? 'bigscreen' : 'compact';
      window.WpalTheme?.applyLayout(next);
      setTimeout(() => {
        window.WpalVisuals?.resize();
        Object.values(charts).forEach((c) => c && c.resize && c.resize());
      }, 30);
    });

    // 进程抽屉交互与排序
    $('proc-drawer-toggle')?.addEventListener('click', () => (drawerOpen ? closeDrawer() : openDrawer()));
    $('proc-drawer-close')?.addEventListener('click', closeDrawer);
    $('drawer-backdrop')?.addEventListener('click', closeDrawer);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawerOpen) closeDrawer();
    });

    $('proc-search')?.addEventListener('input', (e) => {
      procSearchQuery = (e.target.value || '').trim();
      if (drawerOpen && last) renderProcs(last);
    });

    document.querySelectorAll('#proc-table th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const col = th.dataset.sort;
        if (procSortCol === col) procSortAsc = !procSortAsc;
        else {
          procSortCol = col;
          procSortAsc = col === 'pid' || col === 'name' || col === 'user' || col === 'state';
        }
        document.querySelectorAll('#proc-table th.sortable').forEach((el) => {
          el.classList.remove('is-sorted-asc', 'is-sorted-desc');
          if (el.dataset.sort === procSortCol) {
            el.classList.add(procSortAsc ? 'is-sorted-asc' : 'is-sorted-desc');
          }
        });
        if (drawerOpen && last) renderProcs(last);
      });
    });

    // 右翼可展开详情列表（磁盘/网卡）
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('.list-toggle[data-list]');
      if (!btn) return;
      const k = btn.dataset.list;
      expandedList[k] = !expandedList[k];
      if (last) renderTelemetry(last);
    });

    $('lang-toggle')?.addEventListener('click', async () => {
      if (window.I18N) await window.I18N.toggle();
    });

    // 时钟与窗口缩放
    const updateClock = () => { if ($('clock')) $('clock').textContent = clockText(new Date()); };
    updateClock();
    setInterval(updateClock, 1000);

    let rt = null;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        window.WpalVisuals?.resize();
        Object.values(charts).forEach((c) => c && c.resize && c.resize());
      }, 120);
    });
  }

  // ---------------------------------------------------------------- 启动入口
  async function start() {
    if (window.I18N) {
      await window.I18N.init();
      window.I18N.onChange(() => {
        applyStaticText();
        updateChartTheme();
        if (last) renderAllViews(last);
        if (mode !== 'live') loadHistory(mode);
      });
    }

    if (window.WpalTheme) {
      window.WpalTheme.onChange(() => {
        syncThemeUI();
        updateChartTheme();
        if (mode !== 'live') loadHistory(mode);
      });
    }

    if (window.WpalVisuals) {
      window.WpalVisuals.initHero($('hero-canvas'));
      window.WpalVisuals.initGauges($('viz-gauges'));
      window.WpalVisuals.initCoreViz($('viz-cores'));
    }

    applyStaticText();
    initCharts();
    bindEvents();
    bootstrap();
  }

  start();
})();
