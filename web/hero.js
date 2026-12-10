// Wpal 纯原生 Canvas 2D 高级光学动效视觉引擎：
// 通过离屏径向辉光精灵图缓存 + 加法混合（lighter）实现零依赖体积光晕；
// 仅驱动当前激活皮肤与可见标签页，暂停/历史回放时自动冻帧以节省 CPU。
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;

  // Canvas 内文字统一走与 CSS 相同的字体栈，避免与 DOM 文本出现字形断层
  var FONT_NUM = '"SF Mono", "JetBrains Mono", Menlo, Monaco, Consolas, monospace';
  var FONT_SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function hash01(seed) {
    var x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  }

  function hexToRgb(hex) {
    if (!hex || hex.charAt(0) !== '#') return { r: 0, g: 240, b: 255 };
    var h = hex.slice(1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return {
      r: parseInt(h.slice(0, 2), 16) || 0,
      g: parseInt(h.slice(2, 4), 16) || 0,
      b: parseInt(h.slice(4, 6), 16) || 0
    };
  }

  function hexToRgba(hex, alpha) {
    var rgb = hexToRgb(hex);
    return 'rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' + alpha + ')';
  }

  // 在两个十六进制色之间按比例混合，用于负载升高时的连续色温偏移
  function mixHex(a, b, t) {
    var ca = hexToRgb(a);
    var cb = hexToRgb(b);
    var k = clamp(t, 0, 1);
    return {
      r: Math.round(lerp(ca.r, cb.r, k)),
      g: Math.round(lerp(ca.g, cb.g, k)),
      b: Math.round(lerp(ca.b, cb.b, k))
    };
  }

  // 颜色入参既可能是 mixHex 产出的 rgb 对象，也可能是主题里的十六进制串，这里统一成 rgba() 字符串
  function rgbaOf(color, alpha) {
    var rgb = typeof color === 'string' ? hexToRgb(color) : color;
    return 'rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' + alpha + ')';
  }

  function fmtCompactBytes(b) {
    var v = Number(b) || 0;
    var units = ['B', 'K', 'M', 'G', 'T'];
    var i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)) + units[i] + '/s';
  }

  // 共享真实采样状态
  var target = {
    cpu: 18,
    mem: 42,
    swap: 8,
    diskMax: 35,
    diskReadBps: 0,
    diskWriteBps: 0,
    netRxBps: 0,
    netTxBps: 0,
    load1: 0.4,
    tcpEstab: 0,
    tcpTotal: 0,
    cores: [15, 22, 18, 12, 24, 19, 14, 16],
    labels: {
      cpu: 'CPU', mem: 'RAM', disk: 'DISK', net: 'NET', swap: 'SWAP',
      totalLoad: 'TOTAL LOAD', bottleneck: 'PEAK',
      tierOptimal: 'OPTIMAL', tierActive: 'ACTIVE', tierHeavy: 'HEAVY', tierCritical: 'CRITICAL'
    }
  };

  var smooth = {
    cpu: 18,
    mem: 42,
    swap: 8,
    diskMax: 35,
    diskReadBps: 0,
    diskWriteBps: 0,
    netRxBps: 0,
    netTxBps: 0,
    load1: 0.4,
    cores: [15, 22, 18, 12, 24, 19, 14, 16]
  };

  // Style C 连续热力光谱时序缓冲 + Style D 重力峰值保持状态
  var thermalHistory = [];
  var gaugePeaks = [0, 0, 0, 0];
  var corePeaks = [];

  var currentSkin = 'cyber-fluid';
  var liveFlow = true;
  var simTime = 0;
  // 流体带专用相位时钟：流速随负载连续积分，避免直接缩放 simTime 造成相位跳变
  var loadClock = 0;
  var lastTs = 0;
  var rafId = 0;

  var slots = { hero: null, gauges: null, cores: null };

  // Style A: 6 条带景深的层叠流体带（depth 越小越远，越大越近、越亮、越粗）
  var flowBands = (function () {
    var spec = [
      { depth: 0.00, yBase: 0.80, amp: 0.050, lw: 1.0, alpha: 0.22, fill: 0.045, speed: 0.42, tone: 0 },
      { depth: 0.22, yBase: 0.71, amp: 0.066, lw: 1.1, alpha: 0.28, fill: 0.060, speed: 0.56, tone: 1 },
      { depth: 0.44, yBase: 0.62, amp: 0.084, lw: 1.3, alpha: 0.36, fill: 0.075, speed: 0.72, tone: 0 },
      { depth: 0.64, yBase: 0.53, amp: 0.102, lw: 1.6, alpha: 0.46, fill: 0.090, speed: 0.88, tone: 1 },
      { depth: 0.82, yBase: 0.44, amp: 0.120, lw: 1.9, alpha: 0.58, fill: 0.105, speed: 1.04, tone: 0 },
      { depth: 1.00, yBase: 0.35, amp: 0.138, lw: 2.2, alpha: 0.74, fill: 0.120, speed: 1.22, tone: 2 }
    ];
    return spec.map(function (b, i) {
      return {
        depth: b.depth,
        yBase: b.yBase,
        amp: b.amp,
        lw: b.lw,
        alpha: b.alpha,
        fill: b.fill,
        speed: b.speed,
        tone: b.tone,
        freq: 0.86 + i * 0.09,
        phase: hash01(i * 3.7 + 1.3) * TAU
      };
    });
  })();

  // Style A: 46 颗沿所属流体带顺流漂移的微粒（负载越高，可见数量越多）
  var flowMotes = (function () {
    var arr = [];
    for (var i = 0; i < 46; i++) {
      arr.push({
        u: hash01(i * 3.1 + 1),
        band: Math.floor(hash01(i * 5.7 + 2) * 6),
        offY: (hash01(i * 7.3 + 3) - 0.5) * 16,
        speed: 0.020 + hash01(i * 11.9 + 4) * 0.045,
        r: 0.7 + hash01(i * 13.7 + 5) * 1.1,
        phase: hash01(i * 17.1 + 6) * TAU
      });
    }
    return arr;
  })();

  // Style B: 宇宙星尘 + 220 颗球面全息光簇（按经纬密度模拟数字大陆）
  var cosmicStars = (function () {
    var arr = [];
    for (var i = 0; i < 95; i++) {
      arr.push({
        x: hash01(i * 2.9 + 11),
        y: hash01(i * 4.7 + 23),
        r: 1.8 + hash01(i * 6.1 + 31) * 3.8,
        phase: hash01(i * 7.9 + 41) * TAU
      });
    }
    return arr;
  })();

  var globePoints = (function () {
    var arr = [];
    var golden = Math.PI * (3 - Math.sqrt(5));
    var N = 220;
    for (var i = 0; i < N; i++) {
      var y = 1 - (i / (N - 1)) * 2;
      var rad = Math.sqrt(Math.max(0, 1 - y * y));
      var theta = golden * i;
      var cluster = Math.sin(theta * 2.2 + y * 3.1) + Math.cos(theta * 3.7 - y * 2.4);
      arr.push({
        x: Math.cos(theta) * rad,
        y: y,
        z: Math.sin(theta) * rad,
        continent: cluster > -0.25,
        seed: hash01(i * 3.3)
      });
    }
    return arr;
  })();

  // Style D: 128 顶点 3D 测地网 + 邻接边表 + 沿边高速穿行的 20 颗能量脉冲包
  var geodesicMesh = (function () {
    var N = 128;
    var pts = [];
    var golden = Math.PI * (3 - Math.sqrt(5));
    for (var i = 0; i < N; i++) {
      var y = 1 - (i / (N - 1)) * 2;
      var radius = Math.sqrt(Math.max(0, 1 - y * y));
      var theta = golden * i;
      pts.push({ x: Math.cos(theta) * radius, y: y, z: Math.sin(theta) * radius });
    }
    var edges = [];
    for (var a = 0; a < N; a++) {
      for (var b = a + 1; b < N; b++) {
        var dx = pts[a].x - pts[b].x;
        var dy = pts[a].y - pts[b].y;
        var dz = pts[a].z - pts[b].z;
        if (dx * dx + dy * dy + dz * dz < 0.185) edges.push([a, b]);
      }
    }
    var packets = [];
    for (var p = 0; p < 20; p++) {
      packets.push({
        edgeIdx: Math.floor(hash01(p * 7.7 + 3) * edges.length),
        t: hash01(p * 3.9 + 5),
        speed: 0.75 + hash01(p * 5.1 + 7) * 0.9
      });
    }
    return { pts: pts, edges: edges, packets: packets };
  })();

  function getPalette() {
    if (global.WpalTheme && typeof global.WpalTheme.getColors === 'function') {
      return global.WpalTheme.getColors();
    }
    return {
      primary: '#00f0ff',
      secondary: '#00e5a8',
      tertiary: '#38bdf8',
      accent: '#f59e0b',
      danger: '#ff4d6d',
      text: '#dcf6ff',
      muted: '#6aa4b8'
    };
  }

  function resizeCanvasSlot(slot) {
    if (!slot || !slot.canvas) return;
    var rect = slot.canvas.parentElement
      ? slot.canvas.parentElement.getBoundingClientRect()
      : slot.canvas.getBoundingClientRect();
    var w = Math.max(0, Math.floor(rect.width));
    var h = Math.max(0, Math.floor(rect.height));
    if (w <= 0 || h <= 0) return;
    var dpr = clamp(global.devicePixelRatio || 1, 1, 2);
    if (slot.w !== w || slot.h !== h || slot.dpr !== dpr) {
      slot.w = w;
      slot.h = h;
      slot.dpr = dpr;
      slot.canvas.width = Math.round(w * dpr);
      slot.canvas.height = Math.round(h * dpr);
      slot.canvas.style.width = w + 'px';
      slot.canvas.style.height = h + 'px';
    }
  }

  function stepSmooth(dt) {
    var alpha = 1 - Math.exp(-dt * 7.2);
    smooth.cpu = lerp(smooth.cpu, target.cpu, alpha);
    smooth.mem = lerp(smooth.mem, target.mem, alpha);
    smooth.swap = lerp(smooth.swap, target.swap, alpha);
    smooth.diskMax = lerp(smooth.diskMax, target.diskMax, alpha);
    smooth.diskReadBps = lerp(smooth.diskReadBps, target.diskReadBps, alpha);
    smooth.diskWriteBps = lerp(smooth.diskWriteBps, target.diskWriteBps, alpha);
    smooth.netRxBps = lerp(smooth.netRxBps, target.netRxBps, alpha);
    smooth.netTxBps = lerp(smooth.netTxBps, target.netTxBps, alpha);
    smooth.load1 = lerp(smooth.load1, target.load1, alpha);

    var n = target.cores.length || 1;
    if (smooth.cores.length !== n) smooth.cores = target.cores.slice();
    else {
      for (var i = 0; i < n; i++) smooth.cores[i] = lerp(smooth.cores[i], target.cores[i], alpha);
    }

    // Style D 重力峰值保持物理衰减
    var gVals = [smooth.cpu, smooth.mem, smooth.swap, smooth.diskMax];
    for (var g = 0; g < 4; g++) {
      if (gVals[g] >= gaugePeaks[g]) gaugePeaks[g] = gVals[g];
      else gaugePeaks[g] = Math.max(gVals[g], gaugePeaks[g] - dt * 14);
    }
    if (corePeaks.length !== n) corePeaks = smooth.cores.slice();
    else {
      for (var c = 0; c < n; c++) {
        if (smooth.cores[c] >= corePeaks[c]) corePeaks[c] = smooth.cores[c];
        else corePeaks[c] = Math.max(smooth.cores[c], corePeaks[c] - dt * 18);
      }
    }

    // 流体带流速随综合负载加快；负载越高压得越快，但始终连续不跳变
    loadClock += dt * (0.55 + (measureLoad().total / 100) * 0.85);
  }

  // ==================== 整机综合负载评估与精密玻璃核心排版 ====================
  // 纯数值部分（不含配色），供各皮肤的状态分级与 hero 动效共用
  function measureLoad() {
    var cpuPct = clamp(smooth.cpu, 0, 100);
    var memPct = clamp(smooth.mem, 0, 100);
    var diskPct = clamp(smooth.diskMax, 0, 100);
    var ioBps = smooth.netRxBps + smooth.netTxBps + smooth.diskReadBps + smooth.diskWriteBps;
    var ioPct = clamp(Math.log10(1 + ioBps / 4096) * 26, 4, 100);

    var weighted = cpuPct * 0.42 + memPct * 0.36 + diskPct * 0.14 + ioPct * 0.08;
    var total = clamp(Math.max(weighted, Math.max(cpuPct, memPct) * 0.85), 0, 100);

    return { total: total, cpuPct: cpuPct, memPct: memPct, diskPct: diskPct, ioPct: ioPct };
  }

  function computeSystemLoad(c) {
    var m = measureLoad();

    var dims = [
      { key: 'cpu', label: target.labels.cpu || 'CPU', pct: m.cpuPct, col: c.primary },
      { key: 'mem', label: target.labels.mem || 'RAM', pct: m.memPct, col: c.secondary },
      { key: 'disk', label: target.labels.disk || 'DISK', pct: m.diskPct, col: c.tertiary || c.accent },
      { key: 'io', label: target.labels.net || 'I/O', pct: m.ioPct, col: c.accent || c.secondary }
    ];
    var bottleneck = dims[0];
    for (var i = 1; i < dims.length; i++) {
      if (dims[i].pct > bottleneck.pct) bottleneck = dims[i];
    }

    var tierText = target.labels.tierOptimal || 'OPTIMAL';
    var tierColor = c.primary;
    if (m.total >= 90) {
      tierText = target.labels.tierCritical || 'CRITICAL';
      tierColor = c.danger;
    } else if (m.total >= 75) {
      tierText = target.labels.tierHeavy || 'HEAVY';
      tierColor = c.warn || c.accent;
    } else if (m.total >= 50) {
      tierText = target.labels.tierActive || 'ACTIVE';
      tierColor = c.secondary;
    }

    return {
      total: m.total,
      cpuPct: m.cpuPct,
      memPct: m.memPct,
      diskPct: m.diskPct,
      ioPct: m.ioPct,
      dims: dims,
      bottleneck: bottleneck,
      tierText: tierText,
      tierColor: tierColor
    };
  }

  // ==================== Style A: 赛博流体（层叠流体带 + 漂移微粒，负载只做隐式表达） ====================
  // 三层正弦叠加：长波涌动 + 中频涟漪 + 细碎波纹；负载越高，振幅越大、涟漪越碎
  function evalFlowY(u, band, h, loadNorm, t) {
    // 整体自左下向右上倾斜，同时保留每条带自己的水平基准以拉开层次
    var diag = lerp(h * 0.84, h * 0.14, u);
    var y0 = lerp(h * band.yBase, diag, 0.50);
    var env = Math.pow(Math.sin(u * Math.PI), 0.78);
    var amp = h * band.amp * (0.70 + loadNorm * 0.90);
    var swell = Math.sin(u * 3.1 * band.freq - t * band.speed * 0.85 + band.phase);
    var ripple = Math.sin(u * 7.4 * band.freq + t * band.speed * 1.30 + band.phase * 1.7) * (0.20 + loadNorm * 0.32);
    var fine = Math.sin(u * 15.2 - t * band.speed * 1.90 + band.phase * 2.9) * (0.06 + loadNorm * 0.18);
    return y0 + (swell + ripple + fine) * amp * env;
  }

  function drawHeroCyberFluid(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var loadNorm = clamp(load.total / 100, 0, 1);
    // 综合负载越过 58% 后逐步向暖色偏移，作为"需要注意"的隐式提示（不出现任何数字）
    var warm = clamp((load.total - 58) / 38, 0, 1);
    var t = loadClock;
    var steps = 72;

    // 远景：单团极淡径向柔光，色温随负载缓慢偏移
    var glowRgb = mixHex(c.primary, c.accent, warm * 0.75);
    var glow = ctx.createRadialGradient(w * 0.5, h * 0.46, 0, w * 0.5, h * 0.46, Math.max(w, h) * 0.56);
    glow.addColorStop(0, rgbaOf(glowRgb, 0.10 + loadNorm * 0.05));
    glow.addColorStop(0.55, rgbaOf(glowRgb, 0.03));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // 由远及近逐层绘制：带体体积渐变 → 两端渐隐描边 → 近景柔焦宽描边
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (var b = 0; b < flowBands.length; b++) {
      var band = flowBands[b];
      var baseHex = band.tone === 0 ? c.primary : (band.tone === 1 ? c.secondary : c.tertiary);
      // 线条只让最近景一条整体转暖：蓝与琥珀直接线性混色会经过橄榄绿，中间档必须避免
      var rgb = mixHex(baseHex, c.accent, warm * Math.pow(band.depth, 6));
      // 体积光可以放心整片转暖，低透明度叠加后是"内部发热"而不是浑浊的线色
      var bodyRgb = mixHex(baseHex, c.accent, warm * (0.55 + band.depth * 0.45));

      var pts = [];
      var minY = h;
      for (var i = 0; i <= steps; i++) {
        var py = evalFlowY(i / steps, band, h, loadNorm, t);
        pts.push(py);
        if (py < minY) minY = py;
      }

      // 带体：自描边向下渐隐的半透明体积层，层叠后形成纵深
      var bodyGrad = ctx.createLinearGradient(0, minY, 0, minY + h * (0.30 + band.depth * 0.16));
      bodyGrad.addColorStop(0, rgbaOf(bodyRgb, band.fill));
      bodyGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (var p = 0; p <= steps; p++) ctx.lineTo((p / steps) * w, pts[p]);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();

      // 近景带额外叠一道极淡宽描边：柔焦，而不是霓虹
      if (band.depth >= 0.6) {
        ctx.beginPath();
        for (var q = 0; q <= steps; q++) {
          if (q === 0) ctx.moveTo(0, pts[0]);
          else ctx.lineTo((q / steps) * w, pts[q]);
        }
        ctx.strokeStyle = rgbaOf(rgb, band.alpha * 0.10);
        ctx.lineWidth = band.lw * 5.5;
        ctx.stroke();
      }

      // 主描边：水平方向两端渐隐，避免硬边撞到卡片边框
      var lineGrad = ctx.createLinearGradient(0, 0, w, 0);
      lineGrad.addColorStop(0, 'rgba(0,0,0,0)');
      lineGrad.addColorStop(0.16, rgbaOf(rgb, band.alpha * 0.40));
      lineGrad.addColorStop(0.50, rgbaOf(rgb, band.alpha));
      lineGrad.addColorStop(0.84, rgbaOf(rgb, band.alpha * 0.40));
      lineGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.beginPath();
      for (var k = 0; k <= steps; k++) {
        if (k === 0) ctx.moveTo(0, pts[0]);
        else ctx.lineTo((k / steps) * w, pts[k]);
      }
      ctx.strokeStyle = lineGrad;
      ctx.lineWidth = band.lw;
      ctx.stroke();
    }

    // 微粒：沿所属流体带顺流漂移，可见数量与亮度随负载增加
    var visible = Math.round(22 + loadNorm * 24);
    for (var m = 0; m < visible && m < flowMotes.length; m++) {
      var mote = flowMotes[m];
      var bandRef = flowBands[mote.band % flowBands.length];
      var mu = (mote.u + t * mote.speed * bandRef.speed) % 1;
      var mx = mu * w;
      var my = evalFlowY(mu, bandRef, h, loadNorm, t) + mote.offY * (0.35 + Math.sin(mu * Math.PI) * 0.75);
      var mAlpha = clamp(Math.sin(mu * Math.PI) * (0.6 + 0.4 * Math.sin(t * 2.4 + mote.phase)) * (0.35 + bandRef.depth * 0.45), 0, 1);
      if (mAlpha < 0.05) continue;
      var mRgb = mixHex(bandRef.tone === 1 ? c.secondary : c.primary, c.accent, warm * 0.75);
      ctx.fillStyle = rgbaOf(mRgb, mAlpha * 0.12);
      ctx.beginPath();
      ctx.arc(mx, my, mote.r * 3.4, 0, TAU);
      ctx.fill();
      ctx.fillStyle = rgbaOf(mRgb, mAlpha * 0.9);
      ctx.beginPath();
      ctx.arc(mx, my, mote.r, 0, TAU);
      ctx.fill();
    }
  }

  // ==================== Style B: 全息星轨（哑光点云行星 + 发丝轨道，负载只做隐式表达） ====================
  function drawHeroHoloOrbit(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var loadNorm = clamp(load.total / 100, 0, 1);
    var warm = clamp((load.total - 58) / 38, 0, 1);
    var t = loadClock;
    var cx = w * 0.5;
    var cy = h * 0.5;
    var R = Math.min(w, h) * 0.27;

    // 远景：单团极淡径向柔光，色温随负载偏移
    var glowRgb = mixHex(c.primary, c.accent, warm * 0.75);
    var glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.52);
    glow.addColorStop(0, rgbaOf(glowRgb, 0.09 + loadNorm * 0.05));
    glow.addColorStop(0.55, rgbaOf(glowRgb, 0.025));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // 稀疏星点：不用辉光精灵，只画极小的实心点
    for (var i = 0; i < cosmicStars.length; i++) {
      var st = cosmicStars[i];
      var tw = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.6 + st.phase));
      ctx.fillStyle = rgbaOf(mixHex(c.secondary, c.accent, warm * 0.4), tw * 0.55);
      ctx.beginPath();
      ctx.arc(st.x * w, st.y * h, 0.6 + st.r * 0.16, 0, TAU);
      ctx.fill();
    }

    // 呼吸环：一次只放一圈，频率与亮度都随负载上升
    var rimRgb = mixHex(c.secondary, c.accent, warm * 0.8);
    var pulsePhase = (t * (0.22 + loadNorm * 0.40)) % 1;
    ctx.strokeStyle = rgbaOf(rimRgb, (1 - pulsePhase) * (0.10 + loadNorm * 0.16));
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, R * (1.04 + pulsePhase * 0.70), 0, TAU);
    ctx.stroke();

    // 行星本体：哑光球面 + 一圈发丝边缘光，替代原来的 Fresnel 霓虹壳
    var body = ctx.createRadialGradient(cx - R * 0.32, cy - R * 0.34, R * 0.05, cx, cy, R);
    body.addColorStop(0, rgbaOf(mixHex(c.primary, c.accent, warm * 0.5), 0.16));
    body.addColorStop(0.72, rgbaOf(c.primary, 0.05));
    body.addColorStop(1, rgbaOf(rimRgb, 0.10));
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.fill();

    ctx.strokeStyle = rgbaOf(rimRgb, 0.34 + loadNorm * 0.22);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.stroke();

    // 3D 旋转经纬线（发丝）+ 220 颗深度排序大陆光点
    var rotY = t * (0.40 + (load.cpuPct / 100) * 0.50);
    var tiltX = 0.28;
    var cosT = Math.cos(tiltX), sinT = Math.sin(tiltX);
    var cosR = Math.cos(rotY), sinR = Math.sin(rotY);

    ctx.lineWidth = 1;
    for (var m = 0; m < 6; m++) {
      var lon = (m / 6) * Math.PI + rotY;
      ctx.beginPath();
      for (var k = 0; k <= 36; k++) {
        var lat = (k / 36) * TAU;
        var cl = Math.cos(lat);
        var y2 = Math.sin(lat) * cosT - (cl * Math.sin(lon)) * sinT;
        var px = cx + (cl * Math.cos(lon)) * R;
        var py = cy + y2 * R;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = rgbaOf(c.secondary, 0.07);
      ctx.stroke();
    }

    for (var gp = 0; gp < globePoints.length; gp++) {
      var pt = globePoints[gp];
      var x1 = pt.x * cosR - pt.z * sinR;
      var z1 = pt.x * sinR + pt.z * cosR;
      var y3 = pt.y * cosT - z1 * sinT;
      var z2 = pt.y * sinT + z1 * cosT;
      if (z2 < -0.1) continue;
      var frontK = clamp((z2 + 0.1) / 1.1, 0, 1);
      var col = pt.continent ? c.secondary : c.primary;
      var pa = (pt.continent ? 0.30 + frontK * 0.55 : 0.10 + frontK * 0.22) * (0.75 + loadNorm * 0.35);
      ctx.fillStyle = rgbaOf(mixHex(col, c.accent, warm * 0.5), clamp(pa, 0, 1));
      ctx.beginPath();
      ctx.arc(cx + x1 * R, cy + y3 * R, pt.continent ? 1.1 + frontK * 0.9 : 0.7 + frontK * 0.4, 0, TAU);
      ctx.fill();
    }

    // 4 条发丝轨道与遥测卫星（转速分别受网速/CPU/内存/总负载驱动）
    var orbits = [
      { rx: R * 1.46, ry: R * 0.42, angle: -0.34, color: c.secondary, speed: 0.85 + (load.ioPct / 100) * 0.75, dashed: false },
      { rx: R * 1.70, ry: R * 0.50, angle: 0.38, color: c.primary, speed: -0.60 - (load.cpuPct / 100) * 0.60, dashed: false },
      { rx: R * 1.30, ry: R * 0.35, angle: 1.02, color: c.tertiary, speed: 0.95 + (load.memPct / 100) * 0.60, dashed: false },
      { rx: R * 1.88, ry: R * 0.56, angle: -0.08, color: c.secondary, speed: 0.32, dashed: true }
    ];

    for (var o = 0; o < orbits.length; o++) {
      var orb = orbits[o];
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(orb.angle);
      if (orb.dashed) ctx.setLineDash([3, 6]);
      ctx.beginPath();
      ctx.ellipse(0, 0, orb.rx, orb.ry, 0, 0, TAU);
      ctx.strokeStyle = rgbaOf(orb.color, orb.dashed ? 0.10 : 0.18);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);

      if (!orb.dashed) {
        var satA = t * orb.speed + o * 2.1;
        var dir = orb.speed >= 0 ? -1 : 1;
        // 拖尾长度随负载拉长，用实心小点渐隐而不是辉光
        var tail = 5 + Math.round(loadNorm * 8);
        for (var tr = tail; tr >= 1; tr--) {
          var ta = satA + dir * tr * 0.040;
          ctx.fillStyle = rgbaOf(orb.color, (1 - tr / (tail + 1)) * 0.42);
          ctx.beginPath();
          ctx.arc(Math.cos(ta) * orb.rx, Math.sin(ta) * orb.ry, 1.1, 0, TAU);
          ctx.fill();
        }
        ctx.fillStyle = rgbaOf(orb.color, 0.95);
        ctx.beginPath();
        ctx.arc(Math.cos(satA) * orb.rx, Math.sin(satA) * orb.ry, 2.1, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // ==================== Style C: 量子动态（哑光等轴测算力栈 + 发丝中轴束，负载只做隐式表达） ====================
  function drawHeroQuantum(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var loadNorm = clamp(load.total / 100, 0, 1);
    var warm = clamp((load.total - 58) / 38, 0, 1);
    var t = loadClock;
    var cx = w * 0.5;
    var baseY = h * 0.78;
    var isoW = Math.min(w * 0.25, h * 0.42);
    var isoH = isoW * 0.46;
    var slabH = isoW * 0.135;
    var gap = isoW * 0.27;

    // 远景：单团极淡径向柔光，色温随负载偏移
    var glowRgb = mixHex(c.secondary, c.accent, warm * 0.75);
    var glow = ctx.createRadialGradient(cx, h * 0.54, 0, cx, h * 0.54, Math.max(w, h) * 0.52);
    glow.addColorStop(0, rgbaOf(glowRgb, 0.08 + loadNorm * 0.05));
    glow.addColorStop(0.55, rgbaOf(glowRgb, 0.02));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // 底座：单圈发丝环，不再用旋转虚线
    ctx.save();
    ctx.translate(cx, baseY + isoH * 0.42);
    ctx.scale(1, 0.46);
    ctx.strokeStyle = rgbaOf(c.primary, 0.14);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, isoW * 1.24, 0, TAU);
    ctx.stroke();
    ctx.restore();

    var topY = baseY - gap * 3 - isoH * 1.15;

    // 顶部谐振波纹：发丝弧，频率与亮度随负载上升
    for (var wv = 0; wv < 3; wv++) {
      var waveProg = (t * (0.40 + loadNorm * 0.50) + wv * 0.33) % 1;
      ctx.strokeStyle = rgbaOf(mixHex(c.primary, c.accent, warm * 0.6), (1 - waveProg) * (0.14 + loadNorm * 0.20));
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, topY + 6, 14 + waveProg * isoW * 0.52, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    }

    // 上升量子微粒：数量与速度随负载增加
    var pCount = 10 + Math.round(loadNorm * 10);
    for (var qp = 0; qp < pCount; qp++) {
      var prog = (t * (0.22 + (qp % 4) * 0.06) + qp * 0.13) % 1;
      var qpx = cx + Math.sin(qp * 2.4 + t * 1.1) * isoW * 0.90;
      var qpy = baseY - prog * (h * 0.70);
      ctx.fillStyle = rgbaOf(
        mixHex(qp % 2 === 0 ? c.primary : c.secondary, c.accent, warm * 0.5),
        Math.sin(prog * Math.PI) * 0.55
      );
      ctx.beginPath();
      ctx.arc(qpx, qpy, 1.1, 0, TAU);
      ctx.fill();
    }

    // 4 层哑光等轴测算力板（底到顶对应 NET / DISK / RAM / CPU）
    var layers = [
      { pct: load.ioPct, col: c.secondary },
      { pct: load.diskPct, col: c.tertiary },
      { pct: load.memPct, col: c.secondary },
      { pct: load.cpuPct, col: c.primary }
    ];

    for (var l = 0; l < layers.length; l++) {
      var lay = layers[l];
      // 悬浮起伏幅度随负载加大
      var bob = Math.sin(t * 1.5 + l * 0.72) * (1.2 + loadNorm * 2.6);
      var ly = baseY - l * gap + bob;
      var norm = clamp(lay.pct / 100, 0.05, 1);
      var edgeRgb = mixHex(lay.col, c.accent, warm * (0.25 + norm * 0.45));
      // 填充只做极轻微的暖偏移：青绿与琥珀按比例混色会落进橄榄色，哑光面积大时尤其显浑浊
      var fillRgb = mixHex(lay.col, c.accent, warm * 0.10);

      // 顶面
      ctx.beginPath();
      ctx.moveTo(cx, ly - isoH);
      ctx.lineTo(cx + isoW, ly);
      ctx.lineTo(cx, ly + isoH);
      ctx.lineTo(cx - isoW, ly);
      ctx.closePath();
      var topGrad = ctx.createLinearGradient(cx - isoW, ly - isoH, cx + isoW, ly + isoH);
      topGrad.addColorStop(0, rgbaOf(fillRgb, 0.10 + norm * 0.14));
      topGrad.addColorStop(0.5, 'rgba(255,255,255,0.02)');
      topGrad.addColorStop(1, rgbaOf(fillRgb, 0.04));
      ctx.fillStyle = topGrad;
      ctx.fill();
      ctx.strokeStyle = rgbaOf(edgeRgb, 0.46);
      ctx.lineWidth = 1;
      ctx.stroke();

      // 左侧面
      ctx.beginPath();
      ctx.moveTo(cx - isoW, ly);
      ctx.lineTo(cx, ly + isoH);
      ctx.lineTo(cx, ly + isoH + slabH);
      ctx.lineTo(cx - isoW, ly + slabH);
      ctx.closePath();
      ctx.fillStyle = rgbaOf(fillRgb, 0.07);
      ctx.fill();
      ctx.strokeStyle = rgbaOf(edgeRgb, 0.24);
      ctx.stroke();

      // 右侧面
      ctx.beginPath();
      ctx.moveTo(cx + isoW, ly);
      ctx.lineTo(cx, ly + isoH);
      ctx.lineTo(cx, ly + isoH + slabH);
      ctx.lineTo(cx + isoW, ly + slabH);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,255,255,0.015)';
      ctx.fill();
      ctx.strokeStyle = rgbaOf(edgeRgb, 0.24);
      ctx.stroke();

      // 右侧面实测负荷细条：实色，不用辉光
      var bx0 = cx + 6, by0 = ly + isoH + slabH * 0.5 - 1;
      var bx1 = cx + (isoW - 8) * norm, by1 = ly + isoH * (1 - norm) + slabH * 0.5 - 1;
      ctx.strokeStyle = rgbaOf(edgeRgb, 0.9);
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bx0, by0);
      ctx.lineTo(Math.max(bx0 + 3, bx1), by1);
      ctx.stroke();
      ctx.lineCap = 'butt';
    }

    // 中轴发丝数据束 + 上行传输脉冲（实心小点）
    var beamGrad = ctx.createLinearGradient(cx, baseY, cx, topY);
    beamGrad.addColorStop(0, rgbaOf(c.secondary, 0.05));
    beamGrad.addColorStop(0.5, rgbaOf(mixHex(c.primary, c.accent, warm * 0.6), 0.30));
    beamGrad.addColorStop(1, rgbaOf(c.primary, 0.05));
    ctx.strokeStyle = beamGrad;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, baseY - isoH * 0.1);
    ctx.lineTo(cx, topY + 6);
    ctx.stroke();

    for (var pk = 0; pk < 3; pk++) {
      var pPos = (t * (0.55 + loadNorm * 0.55) + pk * 0.33) % 1;
      var ppy = lerp(baseY, topY + 10, pPos);
      ctx.fillStyle = rgbaOf(mixHex(c.text, c.accent, warm * 0.5), Math.sin(pPos * Math.PI) * 0.85);
      ctx.beginPath();
      ctx.arc(cx, ppy, 1.6, 0, TAU);
      ctx.fill();
    }
  }

  // ==================== Style D: 动能战术（哑光 3D 测地能量球 + 发丝罗盘，负载只做隐式表达） ====================
  function drawHeroKineticHud(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var loadNorm = clamp(load.total / 100, 0, 1);
    var warm = clamp((load.total - 58) / 38, 0, 1);
    var t = loadClock;
    var cx = w * 0.5;
    var cy = h * 0.5;
    var R = Math.min(w, h) * 0.30;
    var cpuLoad = clamp(load.cpuPct / 100, 0, 1);

    // 远景：单团极淡径向柔光，色温随负载偏移
    var glowRgb = mixHex(c.primary, c.accent, warm * 0.75);
    var glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.52);
    glow.addColorStop(0, rgbaOf(glowRgb, 0.07 + loadNorm * 0.05));
    glow.addColorStop(0.55, rgbaOf(glowRgb, 0.02));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // 缓慢旋转的外围战术罗盘刻度环：发丝线，是这套皮肤的形态特征
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(t * 0.06);
    ctx.strokeStyle = rgbaOf(c.primary, 0.16);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, R * 1.20, 0, TAU);
    ctx.stroke();
    for (var tk = 0; tk < 48; tk++) {
      var ta = (tk / 48) * TAU;
      var len = tk % 4 === 0 ? 7 : 3;
      ctx.beginPath();
      ctx.moveTo(Math.cos(ta) * (R * 1.20 - len), Math.sin(ta) * (R * 1.20 - len));
      ctx.lineTo(Math.cos(ta) * (R * 1.20 + 1), Math.sin(ta) * (R * 1.20 + 1));
      ctx.stroke();
    }
    ctx.restore();

    // 十字战术瞄准轴线：极淡
    ctx.strokeStyle = rgbaOf(c.primary, 0.06);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - R * 1.45, cy); ctx.lineTo(cx + R * 1.45, cy);
    ctx.moveTo(cx, cy - R * 1.32); ctx.lineTo(cx, cy + R * 1.32);
    ctx.stroke();

    // 内核哑光底盘：浓度反映综合负载
    var innerRgb = mixHex(c.primary, c.accent, warm * 0.7);
    var inner = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.96);
    inner.addColorStop(0, rgbaOf(innerRgb, 0.06 + loadNorm * 0.10));
    inner.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = inner;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.96, 0, TAU);
    ctx.fill();

    // 128 顶点 3D 测地网旋转投影
    var yaw = t * (0.26 + cpuLoad * 0.34);
    var pitch = 0.28 + Math.sin(t * 0.30) * 0.09;
    var cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
    var cpitch = Math.cos(pitch), spitch = Math.sin(pitch);

    var projected = [];
    for (var i = 0; i < geodesicMesh.pts.length; i++) {
      var p = geodesicMesh.pts[i];
      var x1 = p.x * cyaw - p.z * syaw;
      var z1 = p.x * syaw + p.z * cyaw;
      var y2 = p.y * cpitch - z1 * spitch;
      var z2 = p.y * spitch + z1 * cpitch;
      projected.push({ x: cx + x1 * R, y: cy + y2 * R, z: z2 });
    }

    var edgeRgb = mixHex(c.primary, c.accent, warm * 0.6);
    ctx.lineWidth = 1;
    for (var e = 0; e < geodesicMesh.edges.length; e++) {
      var idxE = geodesicMesh.edges[e];
      var pa = projected[idxE[0]], pb = projected[idxE[1]];
      var depth = (pa.z + pb.z) * 0.5;
      if (depth < -0.45) continue;
      ctx.strokeStyle = rgbaOf(edgeRgb, clamp(0.07 + (depth + 0.45) * 0.22, 0.05, 0.40));
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    // 沿测地边穿行的能量传输包：实心小点，数量随负载增加
    var pktCount = 8 + Math.round(loadNorm * 12);
    for (var pk = 0; pk < pktCount && pk < geodesicMesh.packets.length; pk++) {
      var pkt = geodesicMesh.packets[pk];
      var u = (pkt.t + t * pkt.speed * (0.6 + cpuLoad)) % 1;
      var ed = geodesicMesh.edges[pkt.edgeIdx];
      if (!ed) continue;
      var va = projected[ed[0]], vb = projected[ed[1]];
      if ((va.z + vb.z) * 0.5 < -0.15) continue;
      ctx.fillStyle = rgbaOf(mixHex(c.secondary, c.accent, warm * 0.5), 0.85);
      ctx.beginPath();
      ctx.arc(lerp(va.x, vb.x, u), lerp(va.y, vb.y, u), 1.5, 0, TAU);
      ctx.fill();
    }

    // 按逐核真实利用率点亮的球面节点：实心小点，65/85 为语义色分档
    var cores = smooth.cores;
    for (var n = 0; n < projected.length; n++) {
      var pn = projected[n];
      if (pn.z < -0.25) continue;
      var coreVal = cores[n % cores.length] || smooth.cpu;
      var nCol = coreVal > 85 ? c.danger : coreVal > 65 ? c.warn : c.primary;
      ctx.fillStyle = rgbaOf(nCol, clamp(0.22 + (pn.z + 0.25) * 0.55, 0.18, 0.82));
      ctx.beginPath();
      ctx.arc(pn.x, pn.y, 1.1 + (coreVal / 100) * 1.3, 0, TAU);
      ctx.fill();
    }
  }

  // ==================== Style E: 极致简约（一条线） ====================
  // 画面上只有一条线与一条基线：线的高度由综合负载决定，叠加随负载加大的低幅行进波；
  // 不填充、不发光、不出现任何数字。
  function drawHeroMinimal(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var loadNorm = clamp(load.total / 100, 0, 1);
    var warm = clamp((load.total - 58) / 38, 0, 1);
    var t = loadClock;

    var padX = Math.max(20, w * 0.05);
    var top = h * 0.16;
    var bottom = h * 0.84;
    var span = bottom - top;

    // 基线
    ctx.strokeStyle = rgbaOf(c.muted, 0.20);
    ctx.beginPath();
    ctx.moveTo(padX, Math.round(bottom) + 0.5);
    ctx.lineTo(w - padX, Math.round(bottom) + 0.5);
    ctx.stroke();

    // 主线：负载越高越靠上；两端收平，避免线头撞进留白
    var amp = 3 + loadNorm * 15;
    var speed = 0.45 + loadNorm * 1.05;
    var level = bottom - span * (0.06 + loadNorm * 0.88);
    var lineRgb = mixHex(c.text, c.accent, warm * 0.85);
    var steps = 120;
    var endX = padX, endY = level;

    ctx.strokeStyle = rgbaOf(lineRgb, 0.92);
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (var i = 0; i <= steps; i++) {
      var u = i / steps;
      var x = padX + u * (w - padX * 2);
      var edge = Math.sin(u * Math.PI);
      var y = level
        + Math.sin(u * 5.2 - t * speed) * amp * edge
        + Math.sin(u * 11.0 + t * speed * 0.6) * amp * 0.35 * edge;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      endX = x;
      endY = y;
    }
    ctx.stroke();

    // 端点：当前值落点
    ctx.fillStyle = rgbaOf(lineRgb, 1);
    ctx.beginPath();
    ctx.arc(endX, endY, 2.2, 0, TAU);
    ctx.fill();
  }

  // ==================== 左侧 Widget 1: 核心算力与内存仪表 ====================
  function drawGauges(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);
    var cpu = clamp(smooth.cpu, 0, 100);
    var mem = clamp(smooth.mem, 0, 100);

    if (currentSkin === 'cyber-fluid') {
      var gr = Math.min(w * 0.21, h * 0.36);
      drawArcGauge(ctx, w * 0.28, h * 0.50, gr, cpu, c.primary, target.labels.cpu || 'CPU', c);
      drawArcGauge(ctx, w * 0.72, h * 0.50, gr, mem, c.secondary, target.labels.mem || 'RAM', c);
      return;
    }

    if (currentSkin === 'holo-orbit') {
      // 指针式表盘：发丝轨道 + 实线进度 + 发丝指针，不用辉光
      var r1 = Math.min(w * 0.26, h * 0.38);
      var gx = w * 0.34, gy = h * 0.56;
      var aStart = Math.PI * 0.82, aSweep = Math.PI * 1.36;
      var cpuV = clamp(cpu / 100, 0, 1);

      ctx.lineCap = 'butt';
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(gx, gy, r1, aStart, aStart + aSweep);
      ctx.stroke();

      if (cpuV > 0.001) {
        ctx.lineCap = 'round';
        ctx.strokeStyle = rgbaOf(c.primary, 0.13);
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(gx, gy, r1, aStart, aStart + aSweep * cpuV);
        ctx.stroke();

        ctx.strokeStyle = c.primary;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(gx, gy, r1, aStart, aStart + aSweep * cpuV);
        ctx.stroke();
        ctx.lineCap = 'butt';
      }

      for (var tk = 0; tk <= 10; tk++) {
        var ta = aStart + (tk / 10) * aSweep;
        var major = tk % 2 === 0;
        ctx.strokeStyle = major ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.15)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gx + Math.cos(ta) * (r1 - 11), gy + Math.sin(ta) * (r1 - 11));
        ctx.lineTo(gx + Math.cos(ta) * (r1 - (major ? 6 : 8)), gy + Math.sin(ta) * (r1 - (major ? 6 : 8)));
        ctx.stroke();
      }

      var needleA = aStart + aSweep * cpuV;
      var nx = gx + Math.cos(needleA) * (r1 - 12);
      var ny = gy + Math.sin(needleA) * (r1 - 12);
      ctx.strokeStyle = rgbaOf(c.tertiary, 0.75);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      ctx.fillStyle = c.tertiary;
      ctx.beginPath();
      ctx.arc(nx, ny, 2, 0, TAU);
      ctx.fill();
      ctx.fillStyle = rgbaOf(c.secondary, 0.5);
      ctx.beginPath();
      ctx.arc(gx, gy, 2.2, 0, TAU);
      ctx.fill();

      ctx.textAlign = 'center';
      ctx.fillStyle = c.text;
      ctx.font = '600 ' + Math.round(r1 * 0.34) + 'px ' + FONT_NUM;
      ctx.fillText(cpu.toFixed(0), gx, gy + r1 * 0.42);
      ctx.fillStyle = c.muted;
      ctx.font = '500 ' + Math.round(r1 * 0.15) + 'px ' + FONT_NUM;
      ctx.fillText('%', gx, gy + r1 * 0.62);
      ctx.fillStyle = c.muted;
      ctx.font = '600 10px ' + FONT_SANS;
      ctx.fillText(target.labels.cpu || 'CPU', gx, gy + r1 * 0.82);

      drawRingGauge(ctx, w * 0.77, h * 0.52, Math.min(w * 0.17, h * 0.34), mem, c.primary, target.labels.mem || 'RAM', c, 0);
      return;
    }

    if (currentSkin === 'quantum') {
      var qr = Math.min(w * 0.21, h * 0.36);
      drawRingGauge(ctx, w * 0.28, h * 0.50, qr, cpu, c.primary, target.labels.cpu || 'CPU', c, 1);
      drawRingGauge(ctx, w * 0.72, h * 0.50, qr, mem, c.secondary, target.labels.mem || 'RAM', c, -1);
      return;
    }

    if (currentSkin === 'minimal') {
      // 四条细线：标签 + 1px 轨道 + 2px 进度 + 数值，没有表盘、刻度与峰值标记
      var mRows = [
        { name: target.labels.cpu || 'CPU', val: cpu },
        { name: target.labels.mem || 'RAM', val: mem },
        { name: target.labels.swap || 'SWAP', val: clamp(smooth.swap, 0, 100) },
        { name: target.labels.disk || 'DISK', val: clamp(smooth.diskMax, 0, 100) }
      ];
      var mPadX = 8, mLabelW = 42, mValW = 40;
      var mTrackW = Math.max(40, w - mPadX * 2 - mLabelW - mValW);
      var mRowH = h / mRows.length;
      for (var mi = 0; mi < mRows.length; mi++) {
        var mRow = mRows[mi];
        var my = Math.round(mRowH * mi + mRowH * 0.5) + 0.5;

        ctx.font = '600 10px ' + FONT_SANS;
        ctx.textAlign = 'left';
        ctx.fillStyle = c.muted;
        ctx.fillText(mRow.name, mPadX, my + 3.5);

        ctx.strokeStyle = rgbaOf(c.muted, 0.20);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(mPadX + mLabelW, my);
        ctx.lineTo(mPadX + mLabelW + mTrackW, my);
        ctx.stroke();

        if (mRow.val > 0.5) {
          ctx.strokeStyle = mRow.val >= 85 ? c.danger : mRow.val >= 65 ? c.warn : c.primary;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(mPadX + mLabelW, my);
          ctx.lineTo(mPadX + mLabelW + mTrackW * clamp(mRow.val / 100, 0, 1), my);
          ctx.stroke();
        }

        ctx.textAlign = 'right';
        ctx.fillStyle = c.text;
        ctx.font = '600 11px ' + FONT_NUM;
        ctx.fillText(mRow.val.toFixed(0) + '%', w - mPadX, my + 3.5);
      }
      return;
    }

    // Style D: kinetic-hud 四通道分段 LED 条 + 峰值保持线
    var channels = [
      { name: target.labels.cpu || 'CPU', val: cpu, peak: gaugePeaks[0], col: c.primary },
      { name: target.labels.mem || 'RAM', val: mem, peak: gaugePeaks[1], col: c.primary },
      { name: target.labels.swap || 'SWAP', val: clamp(smooth.swap, 0, 100), peak: gaugePeaks[2], col: c.secondary },
      { name: target.labels.disk || 'DISK', val: clamp(smooth.diskMax, 0, 100), peak: gaugePeaks[3], col: smooth.diskMax > 85 ? c.danger : c.primary }
    ];
    var padX = 8, labelW = 42, valW = 40;
    var barW = Math.max(40, w - padX * 2 - labelW - valW);
    var segCount = 16;
    var rowH = h / channels.length;
    for (var ch = 0; ch < channels.length; ch++) {
      var item = channels[ch];
      var ry = rowH * ch + rowH * 0.5;
      ctx.font = '600 10px ' + FONT_SANS;
      ctx.textAlign = 'left';
      ctx.fillStyle = c.muted;
      ctx.fillText(item.name, padX, ry + 3.5);

      var lit = Math.round((item.val / 100) * segCount);
      var segGap = 2;
      var segW = (barW - segGap * (segCount - 1)) / segCount;
      for (var sg = 0; sg < segCount; sg++) {
        var sx = padX + labelW + sg * (segW + segGap);
        var active = sg < lit;
        var sCol = sg >= 13 ? c.danger : sg >= 10 ? c.secondary : item.col;
        ctx.fillStyle = active ? sCol : 'rgba(255,255,255,0.07)';
        ctx.fillRect(sx, ry - 3, segW, 6);
      }

      // 峰值保持：一根发丝竖线，不再用白色实心块
      if (item.peak > 4) {
        var peakX = padX + labelW + clamp(item.peak / 100, 0, 1) * barW;
        ctx.strokeStyle = rgbaOf(c.text, 0.7);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(peakX) + 0.5, ry - 5);
        ctx.lineTo(Math.round(peakX) + 0.5, ry + 5);
        ctx.stroke();
      }

      ctx.textAlign = 'right';
      ctx.fillStyle = c.text;
      ctx.font = '600 11px ' + FONT_NUM;
      ctx.fillText(item.val.toFixed(0) + '%', w - padX, ry + 3.5);
    }
  }

  // ==================== Style B/C 仪表：全环表（发丝轨道 + 实线进度 + 中心读数） ====================
  function drawRingGauge(ctx, cx, cy, r, pct, color, label, c, spinDir) {
    if (r <= 6) return;
    var v = clamp(pct, 0, 100) / 100;
    var aEnd = -Math.PI / 2 + TAU * v;

    // 发丝轨道
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(255,255,255,0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();

    // 缓慢旋转的内侧虚线环：保留"全息/量子"的身份，但压成发丝
    if (spinDir) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(loadClock * 0.35 * spinDir);
      ctx.setLineDash([2, 5]);
      ctx.strokeStyle = rgbaOf(color, 0.28);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, r - 7, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    if (v > 0.001) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = rgbaOf(color, 0.13);
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(cx, cy, r, -Math.PI / 2, aEnd);
      ctx.stroke();

      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, -Math.PI / 2, aEnd);
      ctx.stroke();
      ctx.lineCap = 'butt';
    }

    // 端点游标
    var ex = cx + Math.cos(aEnd) * r;
    var ey = cy + Math.sin(aEnd) * r;
    ctx.fillStyle = rgbaOf(color, 0.18);
    ctx.beginPath();
    ctx.arc(ex, ey, 5, 0, TAU);
    ctx.fill();
    ctx.fillStyle = c.text;
    ctx.beginPath();
    ctx.arc(ex, ey, 2, 0, TAU);
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.fillStyle = c.text;
    ctx.font = '600 ' + Math.round(r * 0.44) + 'px ' + FONT_NUM;
    ctx.fillText(pct.toFixed(0), cx, cy + r * 0.10);
    ctx.fillStyle = c.muted;
    ctx.font = '500 ' + Math.round(r * 0.20) + 'px ' + FONT_NUM;
    ctx.fillText('%', cx, cy + r * 0.34);
    ctx.fillStyle = c.muted;
    ctx.font = '600 10px ' + FONT_SANS;
    ctx.fillText(label, cx, cy + r * 0.60);
  }

  // ==================== Style A 仪表：270° 精密弧形表（发丝轨道 + 刻度 + 实线进度） ====================
  function drawArcGauge(ctx, cx, cy, r, pct, color, label, c) {
    if (r <= 6) return;
    var aStart = Math.PI * 0.75;
    var sweep = Math.PI * 1.5;
    var v = clamp(pct, 0, 100) / 100;
    var aEnd = aStart + sweep * v;

    // 发丝轨道：只有一根极细的参考线，不发光
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, aStart, aStart + sweep);
    ctx.stroke();

    // 外侧 10 道刻度，整 5 档加长
    for (var tk = 0; tk <= 10; tk++) {
      var ta = aStart + (tk / 10) * sweep;
      var major = tk % 5 === 0;
      ctx.strokeStyle = major ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ta) * (r + 5), cy + Math.sin(ta) * (r + 5));
      ctx.lineTo(cx + Math.cos(ta) * (r + (major ? 10 : 8)), cy + Math.sin(ta) * (r + (major ? 10 : 8)));
      ctx.stroke();
    }

    // 柔和底衬 + 实线进度
    if (v > 0.001) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = hexToRgba(color, 0.14);
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(cx, cy, r, aStart, aEnd);
      ctx.stroke();

      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, aStart, aEnd);
      ctx.stroke();
    }

    // 端点游标
    var ex = cx + Math.cos(aEnd) * r;
    var ey = cy + Math.sin(aEnd) * r;
    ctx.fillStyle = hexToRgba(color, 0.18);
    ctx.beginPath();
    ctx.arc(ex, ey, 5.5, 0, TAU);
    ctx.fill();
    ctx.fillStyle = c.text;
    ctx.beginPath();
    ctx.arc(ex, ey, 2.2, 0, TAU);
    ctx.fill();

    // 数值与单位
    ctx.textAlign = 'center';
    ctx.fillStyle = c.text;
    ctx.font = '600 ' + Math.round(r * 0.48) + 'px ' + FONT_NUM;
    ctx.fillText(pct.toFixed(0), cx, cy + r * 0.12);
    ctx.fillStyle = c.muted;
    ctx.font = '500 ' + Math.round(r * 0.21) + 'px ' + FONT_NUM;
    ctx.fillText('%', cx, cy + r * 0.38);

    // 标签落在弧形开口内
    ctx.fillStyle = c.muted;
    ctx.font = '600 10px ' + FONT_SANS;
    ctx.fillText(label, cx, cy + r * 0.80);
  }

  // ==================== Style A 核心态：逐核分段环 + 中心热力盘（无文字） ====================
  function drawCoreRing(ctx, w, h, c, cores) {
    var n = cores.length;
    if (!n) return;
    var cx = w * 0.5;
    var cy = h * 0.5;
    var R = Math.min(w * 0.30, h * 0.34);
    if (R <= 8) return;
    var lw = clamp(R * 0.17, 3.5, 9);
    var gap = n > 24 ? 0.03 : 0.06;
    var seg = TAU / n;

    var sum = 0;
    for (var i = 0; i < n; i++) sum += clamp(cores[i], 0, 100);
    var avg = sum / n;

    // 中心热力盘：色温与浓度反映逐核平均负载
    var heatHex = avg >= 85 ? c.danger : (avg >= 65 ? c.warn : c.primary);
    var discR = R - lw * 1.35;
    if (discR > 4) {
      var disc = ctx.createRadialGradient(cx, cy, 0, cx, cy, discR);
      disc.addColorStop(0, hexToRgba(heatHex, 0.10 + (avg / 100) * 0.22));
      disc.addColorStop(0.7, hexToRgba(heatHex, 0.03 + (avg / 100) * 0.06));
      disc.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = disc;
      ctx.beginPath();
      ctx.arc(cx, cy, discR, 0, TAU);
      ctx.fill();

      // 内侧发丝圈，给热力盘一个明确边界
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, discR * 0.72, 0, TAU);
      ctx.stroke();
    }

    // 逐核分段环：每段自起点顺时针填充该核占用率，65/85 为语义色分档
    ctx.lineCap = 'butt';
    for (var k = 0; k < n; k++) {
      var cv = clamp(cores[k], 0, 100);
      var a0 = -Math.PI / 2 + k * seg + seg * gap * 0.5;
      var a1 = a0 + seg * (1 - gap);
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(cx, cy, R, a0, a1);
      ctx.stroke();

      if (cv > 0.5) {
        ctx.strokeStyle = cv >= 85 ? c.danger : (cv >= 65 ? c.warn : c.primary);
        ctx.beginPath();
        ctx.arc(cx, cy, R, a0, a0 + (a1 - a0) * (cv / 100));
        ctx.stroke();
      }
    }
  }

  // ==================== 左侧 Widget 2: 多核拓扑 / 雷达 / 连续热力谱 ====================
  function drawCoreViz(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);
    var cores = smooth.cores.length ? smooth.cores : [smooth.cpu];

    if (currentSkin === 'cyber-fluid') {
      drawCoreRing(ctx, w, h, c, cores);
      return;
    }

    if (currentSkin === 'holo-orbit') {
      // 极坐标雷达：发丝网格 + 压低透明度的扫描扇区 + 实心靶点
      var rx = w * 0.34, ry = h * 0.50;
      var rad = Math.min(w * 0.28, h * 0.44);
      ctx.strokeStyle = rgbaOf(c.primary, 0.12);
      ctx.lineWidth = 1;
      for (var g = 1; g <= 3; g++) {
        ctx.beginPath();
        ctx.arc(rx, ry, (rad * g) / 3, 0, TAU);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(rx - rad, ry); ctx.lineTo(rx + rad, ry);
      ctx.moveTo(rx, ry - rad); ctx.lineTo(rx, ry + rad);
      ctx.stroke();

      var sweep = loadClock * 1.5;
      ctx.save();
      ctx.translate(rx, ry);
      for (var sw = 0; sw < 6; sw++) {
        var a0 = sweep - (sw + 1) * 0.14;
        var a1 = sweep - sw * 0.14;
        ctx.fillStyle = rgbaOf(c.secondary, (1 - sw / 6) * 0.07);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, rad, a0, a1);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = rgbaOf(c.secondary, 0.55);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(sweep) * rad, Math.sin(sweep) * rad);
      ctx.stroke();
      ctx.restore();

      var maxCore = 0, sumCore = 0;
      for (var ci = 0; ci < cores.length; ci++) {
        var cv = clamp(cores[ci], 0, 100);
        if (cv > maxCore) maxCore = cv;
        sumCore += cv;
        var ca = (ci / cores.length) * TAU - Math.PI / 2;
        var cr = rad * (0.18 + (cv / 100) * 0.78);
        ctx.fillStyle = cv > 75 ? c.tertiary : c.secondary;
        ctx.beginPath();
        ctx.arc(rx + Math.cos(ca) * cr, ry + Math.sin(ca) * cr, 1.8, 0, TAU);
        ctx.fill();
      }

      ctx.textAlign = 'left';
      ctx.font = '600 9.5px ' + FONT_SANS;
      ctx.fillStyle = c.muted;
      ctx.fillText('CORES', w * 0.67, h * 0.28);
      ctx.fillText('PEAK', w * 0.67, h * 0.54);
      ctx.fillText('AVG', w * 0.67, h * 0.80);
      ctx.font = '600 12px ' + FONT_NUM;
      ctx.fillStyle = c.text;
      ctx.fillText(cores.length + 'C', w * 0.67, h * 0.40);
      ctx.fillStyle = maxCore > 75 ? c.tertiary : c.text;
      ctx.fillText(maxCore.toFixed(0) + '%', w * 0.67, h * 0.66);
      ctx.fillStyle = c.text;
      ctx.fillText((sumCore / cores.length).toFixed(0) + '%', w * 0.67, h * 0.92);
      return;
    }

    if (currentSkin === 'quantum') {
      // Style C: 连续滚动热力光谱图（时间帧 × 核心色谱），去掉辉光只留实色格
      var hist = thermalHistory.length ? thermalHistory : [cores];
      var cols = Math.max(12, hist.length);
      var rows = cores.length;
      var pad = 8;
      var gw = w - pad * 2;
      var gh = h - pad * 2;
      var cellW = gw / cols;
      var cellH = gh / rows;

      for (var tIdx = 0; tIdx < hist.length; tIdx++) {
        var frame = hist[tIdx];
        var xPos = pad + (cols - hist.length + tIdx) * cellW;
        for (var rIdx = 0; rIdx < rows; rIdx++) {
          var v = clamp(frame[rIdx % frame.length] || 0, 0, 100);
          var yPos = pad + rIdx * cellH;
          var rCol = v >= 78 ? c.danger : v >= 52 ? c.accent : v >= 26 ? c.secondary : c.primary;
          ctx.fillStyle = rgbaOf(mixHex(rCol, c.accent, 0), 0.16 + (v / 100) * 0.62);
          ctx.fillRect(xPos, yPos, cellW + 0.6, cellH - 1.2);
        }
      }
      ctx.strokeStyle = rgbaOf(c.primary, 0.18);
      ctx.lineWidth = 1;
      ctx.strokeRect(pad + 0.5, pad + 0.5, gw - 1, gh - 1);
      return;
    }

    if (currentSkin === 'minimal') {
      // 每核一根细竖线，底对齐；没有分段、峰值与标签
      var mN = Math.min(cores.length, 32);
      var mPad = 10;
      var mBase = h - 6;
      var mTop = 8;
      var mSlot = (w - mPad * 2) / mN;
      var mLineW = clamp(mSlot * 0.16, 1.5, 3);

      ctx.strokeStyle = rgbaOf(c.muted, 0.20);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mPad, Math.round(mBase) + 0.5);
      ctx.lineTo(w - mPad, Math.round(mBase) + 0.5);
      ctx.stroke();

      for (var mi = 0; mi < mN; mi++) {
        var mv = clamp(cores[mi], 0, 100);
        var mh = Math.max(1, (mBase - mTop) * (mv / 100));
        var mx = mPad + mSlot * mi + (mSlot - mLineW) * 0.5;
        ctx.fillStyle = mv >= 85 ? c.danger : mv >= 65 ? c.warn : c.primary;
        ctx.fillRect(mx, mBase - mh, mLineW, mh);
      }
      return;
    }

    // Style D: kinetic-hud 垂直分段核心均衡器 + 峰值保持线
    var maxCols = Math.min(cores.length, 16);
    var pX = 6, pY = 8, cGap = 3;
    var colW = (w - pX * 2 - cGap * (maxCols - 1)) / maxCols;
    var segs = 10;
    var segGapY = 2;
    var segH = (h - pY * 2 - 14 - segGapY * (segs - 1)) / segs;
    for (var k = 0; k < maxCols; k++) {
      var kv = clamp(cores[k], 0, 100);
      var kPeak = clamp(corePeaks[k] !== undefined ? corePeaks[k] : kv, 0, 100);
      var litSegs = Math.max(1, Math.round((kv / 100) * segs));
      var bx = pX + k * (colW + cGap);
      for (var sg = 0; sg < segs; sg++) {
        var by = h - 16 - (sg + 1) * segH - sg * segGapY;
        var segColor = sg >= 8 ? c.danger : sg >= 6 ? c.secondary : c.primary;
        ctx.fillStyle = sg < litSegs ? segColor : 'rgba(255,255,255,0.07)';
        ctx.fillRect(bx, by, colW, segH);
      }
      // 峰值保持：发丝横线，不再用白色实心块
      if (kPeak > 4) {
        var peakY = h - 16 - (kPeak / 100) * (segs * segH + (segs - 1) * segGapY);
        ctx.strokeStyle = rgbaOf(c.text, 0.7);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(bx, Math.round(peakY) + 0.5);
        ctx.lineTo(bx + colW, Math.round(peakY) + 0.5);
        ctx.stroke();
      }
      ctx.fillStyle = c.muted;
      ctx.font = '600 9px ' + FONT_NUM;
      ctx.textAlign = 'center';
      ctx.fillText('C' + k, bx + colW * 0.5, h - 4);
    }
  }

  function renderAll(dt) {
    if (dt > 0) stepSmooth(dt);
    var c = getPalette();

    if (slots.hero && slots.hero.w > 0 && slots.hero.h > 0) {
      var hctx = slots.hero.ctx;
      hctx.save();
      hctx.scale(slots.hero.dpr, slots.hero.dpr);
      if (currentSkin === 'holo-orbit') drawHeroHoloOrbit(hctx, slots.hero.w, slots.hero.h, c);
      else if (currentSkin === 'quantum') drawHeroQuantum(hctx, slots.hero.w, slots.hero.h, c);
      else if (currentSkin === 'kinetic-hud') drawHeroKineticHud(hctx, slots.hero.w, slots.hero.h, c);
      else if (currentSkin === 'minimal') drawHeroMinimal(hctx, slots.hero.w, slots.hero.h, c);
      else drawHeroCyberFluid(hctx, slots.hero.w, slots.hero.h, c);
      hctx.restore();
    }

    if (slots.gauges && slots.gauges.w > 0 && slots.gauges.h > 0) {
      var gctx = slots.gauges.ctx;
      gctx.save();
      gctx.scale(slots.gauges.dpr, slots.gauges.dpr);
      drawGauges(gctx, slots.gauges.w, slots.gauges.h, c);
      gctx.restore();
    }

    if (slots.cores && slots.cores.w > 0 && slots.cores.h > 0) {
      var cctx = slots.cores.ctx;
      cctx.save();
      cctx.scale(slots.cores.dpr, slots.cores.dpr);
      drawCoreViz(cctx, slots.cores.w, slots.cores.h, c);
      cctx.restore();
    }
  }

  function tick(ts) {
    if (!liveFlow || document.visibilityState !== 'visible') {
      rafId = 0;
      return;
    }
    if (!lastTs) lastTs = ts;
    var dt = clamp((ts - lastTs) / 1000, 0.001, 0.05);
    lastTs = ts;
    simTime += dt;
    renderAll(dt);
    rafId = global.requestAnimationFrame(tick);
  }

  function ensureTicker() {
    if (liveFlow && document.visibilityState === 'visible' && !rafId) {
      lastTs = 0;
      rafId = global.requestAnimationFrame(tick);
    }
  }

  function bindCanvasSlot(key, canvas) {
    if (!canvas) return;
    var slot = { canvas: canvas, ctx: canvas.getContext('2d'), w: 0, h: 0, dpr: 1 };
    slots[key] = slot;
    resizeCanvasSlot(slot);
    if (typeof ResizeObserver === 'function' && canvas.parentElement) {
      var ro = new ResizeObserver(function () {
        resizeCanvasSlot(slot);
        renderAll(0);
      });
      ro.observe(canvas.parentElement);
    }
    ensureTicker();
    renderAll(0);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') ensureTicker();
    else if (rafId) {
      global.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  });

  global.WpalVisuals = {
    initHero: function (canvas) { bindCanvasSlot('hero', canvas); },
    initGauges: function (canvas) { bindCanvasSlot('gauges', canvas); },
    initCoreViz: function (canvas) { bindCanvasSlot('cores', canvas); },

    setSkin: function (skinId) {
      if (skinId) currentSkin = skinId;
      renderAll(0);
    },

    setLiveFlow: function (enabled) {
      liveFlow = !!enabled;
      if (liveFlow) ensureTicker();
      else if (rafId) {
        global.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      renderAll(0);
    },

    updateState: function (partial) {
      if (!partial) return;
      Object.keys(partial).forEach(function (k) {
        if (k === 'cores' && Array.isArray(partial.cores)) {
          target.cores = partial.cores.slice();
          thermalHistory.push(partial.cores.slice());
          if (thermalHistory.length > 26) thermalHistory.shift();
        } else if (k === 'labels' && partial.labels) {
          target.labels = Object.assign({}, target.labels, partial.labels);
        } else if (partial[k] !== undefined) {
          target[k] = partial[k];
        }
      });
      if (!liveFlow || document.visibilityState !== 'visible') {
        stepSmooth(1);
        renderAll(0);
      }
    },

    resize: function () {
      resizeCanvasSlot(slots.hero);
      resizeCanvasSlot(slots.gauges);
      resizeCanvasSlot(slots.cores);
      renderAll(0);
    }
  };
})(window);
