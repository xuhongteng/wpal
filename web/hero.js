// Wpal 纯原生 Canvas 2D 高级光学动效视觉引擎：
// 通过离屏径向辉光精灵图缓存 + 加法混合（lighter）实现零依赖体积光晕；
// 仅驱动当前激活皮肤与可见标签页，暂停/历史回放时自动冻帧以节省 CPU。
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;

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

  // 离屏辉光精灵缓存：以 drawImage 替代昂贵的逐粒子 shadowBlur，在 60fps 下保持低开销体积光晕
  var spriteCache = Object.create(null);
  function getGlowSprite(hex) {
    var key = hex || '#00f0ff';
    if (spriteCache[key]) return spriteCache[key];
    var size = 32;
    var off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    var octx = off.getContext('2d');
    var c = size * 0.5;
    var g = octx.createRadialGradient(c, c, 0.5, c, c, c);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.24, hexToRgba(key, 0.92));
    g.addColorStop(0.55, hexToRgba(key, 0.34));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    octx.fillStyle = g;
    octx.fillRect(0, 0, size, size);
    spriteCache[key] = off;
    return off;
  }

  function stampGlow(ctx, hex, x, y, radius, alpha) {
    var sp = getGlowSprite(hex);
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.drawImage(sp, x - radius, y - radius, radius * 2, radius * 2);
    ctx.restore();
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
  var lastTs = 0;
  var rafId = 0;

  var slots = { hero: null, gauges: null, cores: null };

  // Style A: 300 颗伪随机散布的星尘流光微粒（避免周期性垂直列对齐）
  var fluidDust = (function () {
    var arr = [];
    for (var i = 0; i < 300; i++) {
      arr.push({
        u: hash01(i * 3.1 + 1),
        strand: Math.floor(hash01(i * 5.7 + 2) * 36),
        jitterY: (hash01(i * 7.3 + 3) - 0.5) * 30,
        speed: 0.045 + hash01(i * 11.9 + 4) * 0.095,
        size: 3.5 + hash01(i * 13.7 + 5) * 7.8,
        phase: hash01(i * 17.1 + 6) * TAU,
        bright: 0.35 + hash01(i * 19.3 + 7) * 0.65
      });
    }
    return arr;
  })();

  // Style A: 36 条相位微差细丝流光参数（3 股编织极光束）
  var silkStrands = (function () {
    var arr = [];
    for (var i = 0; i < 36; i++) {
      var k = i / 35;
      var group = i % 3;
      arr.push({
        k: k,
        group: group,
        phase: k * 2.4 + group * 1.15 + hash01(i * 2.3) * 0.35,
        ampScale: 0.68 + Math.sin(k * Math.PI) * 0.48,
        yBias: (k - 0.5) * 0.16 + (group - 1) * 0.04,
        freqMul: 0.90 + k * 0.28,
        lw: (i % 7 === 0) ? 1.55 : 0.72,
        alpha: (i % 7 === 0) ? 0.56 : 0.19
      });
    }
    return arr;
  })();

  // Style A: 漂浮微气泡（用于液态水波环形表盘）
  var tankBubbles = (function () {
    var arr = [];
    for (var i = 0; i < 16; i++) {
      arr.push({
        x: (hash01(i * 4.1) - 0.5) * 1.4,
        phase: hash01(i * 8.9),
        speed: 0.28 + hash01(i * 6.3) * 0.35,
        r: 1.0 + hash01(i * 9.7) * 1.6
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
  }

  // ==================== 整机综合负载评估与精密玻璃核心排版 ====================
  function computeSystemLoad(c) {
    var cpuPct = clamp(smooth.cpu, 0, 100);
    var memPct = clamp(smooth.mem, 0, 100);
    var diskPct = clamp(smooth.diskMax, 0, 100);
    var ioBps = smooth.netRxBps + smooth.netTxBps + smooth.diskReadBps + smooth.diskWriteBps;
    var ioPct = clamp(Math.log10(1 + ioBps / 4096) * 26, 4, 100);

    var weighted = cpuPct * 0.42 + memPct * 0.36 + diskPct * 0.14 + ioPct * 0.08;
    var total = clamp(Math.max(weighted, Math.max(cpuPct, memPct) * 0.85), 0, 100);

    var dims = [
      { key: 'cpu', label: target.labels.cpu || 'CPU', pct: cpuPct, col: c.primary },
      { key: 'mem', label: target.labels.mem || 'RAM', pct: memPct, col: c.secondary },
      { key: 'disk', label: target.labels.disk || 'DISK', pct: diskPct, col: c.tertiary || c.accent },
      { key: 'io', label: target.labels.net || 'I/O', pct: ioPct, col: c.accent || c.secondary }
    ];
    var bottleneck = dims[0];
    for (var i = 1; i < dims.length; i++) {
      if (dims[i].pct > bottleneck.pct) bottleneck = dims[i];
    }

    var tierText = target.labels.tierOptimal || 'OPTIMAL';
    var tierColor = c.primary;
    if (total >= 90) {
      tierText = target.labels.tierCritical || 'CRITICAL';
      tierColor = c.danger;
    } else if (total >= 75) {
      tierText = target.labels.tierHeavy || 'HEAVY';
      tierColor = c.warn || c.accent;
    } else if (total >= 50) {
      tierText = target.labels.tierActive || 'ACTIVE';
      tierColor = c.secondary;
    }

    return {
      total: total,
      cpuPct: cpuPct,
      memPct: memPct,
      diskPct: diskPct,
      ioPct: ioPct,
      dims: dims,
      bottleneck: bottleneck,
      tierText: tierText,
      tierColor: tierColor
    };
  }

  // ==================== Style A: 赛博流体（纯光学丝绸极光与星尘能量场，无冗余数字） ====================
  function evalSilkWaveY(u, strand, w, h, loadNorm, speedBoost) {
    var diagY = lerp(h * 0.74, h * 0.28, u);
    var env = Math.pow(Math.sin(u * Math.PI), 0.72);
    var amp = h * (0.09 + loadNorm * 0.14) * strand.ampScale;
    var t = simTime * (0.85 + speedBoost * 0.55) * (strand.group === 1 ? -0.78 : 1);
    var w1 = Math.sin(u * 5.4 * strand.freqMul - t * 1.15 + strand.phase);
    var w2 = Math.cos(u * 9.2 * strand.freqMul + t * 0.74 - strand.phase * 1.3) * 0.38;
    var w3 = Math.sin(u * 14.8 - t * 1.5 + strand.k * 5.8) * 0.16;
    return diagY + strand.yBias * h + (w1 + w2 + w3) * amp * env;
  }

  function drawHeroCyberFluid(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var loadNorm = clamp(load.total / 100, 0, 1);
    var speedBoost = 1 + clamp(load.ioPct / 100, 0, 1) * 1.15;
    var stressWarn = clamp((load.total - 72) / 24, 0, 1);

    // 底部透视科技地网格
    ctx.save();
    ctx.strokeStyle = hexToRgba(c.primary, 0.085);
    ctx.lineWidth = 1;
    var horizon = h * 0.62;
    for (var r = 0; r < 6; r++) {
      var gy = horizon + Math.pow(r / 5, 1.55) * (h - horizon);
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }
    for (var col = -6; col <= 6; col++) {
      ctx.beginPath();
      ctx.moveTo(w * 0.5 + col * w * 0.045, horizon);
      ctx.lineTo(w * 0.5 + col * w * 0.17, h);
      ctx.stroke();
    }
    ctx.restore();

    // 3 团漂移体积极光软雾
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var neb = 0; neb < 3; neb++) {
      var nu = 0.22 + neb * 0.28 + Math.sin(simTime * 0.28 + neb) * 0.06;
      var nx = nu * w;
      var ny = lerp(h * 0.70, h * 0.30, nu) + Math.cos(simTime * 0.38 + neb * 2) * h * 0.06;
      var nr = Math.min(w, h) * (0.36 + loadNorm * 0.12);
      var nCol = neb === 1 ? c.secondary : (stressWarn > 0.35 && neb === 2 ? c.accent : c.primary);
      var nGrad = ctx.createRadialGradient(nx, ny, 4, nx, ny, nr);
      nGrad.addColorStop(0, hexToRgba(nCol, 0.22));
      nGrad.addColorStop(0.55, hexToRgba(nCol, 0.07));
      nGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = nGrad;
      ctx.beginPath();
      ctx.arc(nx, ny, nr, 0, TAU);
      ctx.fill();
    }

    // 36 根编织极光丝带，交叉处自然呈现高亮焦散
    var steps = 68;
    for (var s = 0; s < silkStrands.length; s++) {
      var st = silkStrands[s];
      var sCol = s % 6 === 0 && stressWarn > 0.25
        ? c.accent
        : (st.group === 0 ? c.primary : (st.group === 1 ? c.secondary : c.tertiary));
      var grad = ctx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.14, hexToRgba(sCol, st.alpha * 0.45));
      grad.addColorStop(0.50, hexToRgba(sCol, st.alpha));
      grad.addColorStop(0.86, hexToRgba(sCol, st.alpha * 0.45));
      grad.addColorStop(1, 'rgba(0,0,0,0)');

      ctx.beginPath();
      for (var i = 0; i <= steps; i++) {
        var u = i / steps;
        var px = u * w;
        var py = evalSilkWaveY(u, st, w, h, loadNorm, speedBoost);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = grad;
      ctx.lineWidth = st.lw;
      ctx.stroke();
    }

    // 300 颗星尘微粒沿流道顺流飘移
    for (var d = 0; d < fluidDust.length; d++) {
      var dp = fluidDust[d];
      var u2 = (dp.u + simTime * dp.speed * speedBoost) % 1;
      var strand = silkStrands[dp.strand % silkStrands.length];
      var px2 = u2 * w;
      var py2 = evalSilkWaveY(u2, strand, w, h, loadNorm, speedBoost) +
        dp.jitterY * (0.4 + Math.sin(u2 * Math.PI) * 0.85);
      var edgeFade = Math.sin(u2 * Math.PI);
      var twinkle = 0.55 + 0.45 * Math.sin(simTime * 4.0 + dp.phase);
      var pCol = d % 4 === 0 && stressWarn > 0.35 ? c.accent : (d % 3 === 0 ? c.secondary : c.primary);
      var alpha = dp.bright * edgeFade * twinkle * 0.86;
      if (alpha < 0.04) continue;
      stampGlow(ctx, pCol, px2, py2, dp.size, alpha);
    }
    ctx.restore();
  }

  // ==================== Style B: 全息星轨（纯 3D 光簇行星 + 彗尾轨道，无冗余文字） ====================
  function drawHeroHoloOrbit(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var cx = w * 0.5;
    var cy = h * 0.5;
    var R = Math.min(w, h) * 0.285;
    var loadNorm = clamp(load.total / 100, 0, 1);

    // 深空星群辉光
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < cosmicStars.length; i++) {
      var st = cosmicStars[i];
      var tw = 0.20 + 0.65 * (0.5 + 0.5 * Math.sin(simTime * 1.8 + st.phase));
      stampGlow(ctx, i % 3 === 0 ? c.tertiary : c.secondary, st.x * w, st.y * h, st.r, tw * 0.6);
    }

    // 星云等离子晕与声纳呼吸波纹（脉冲频率反映总负载）
    var pulsePhase = (simTime * (0.35 + loadNorm * 0.55)) % 1;
    var halo = ctx.createRadialGradient(cx, cy, R * 0.12, cx, cy, R * 2.0);
    halo.addColorStop(0, hexToRgba(load.tierColor, 0.30 + loadNorm * 0.15));
    halo.addColorStop(0.40, hexToRgba(c.primary, 0.18));
    halo.addColorStop(0.75, hexToRgba(c.tertiary, 0.06));
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 2.0, 0, TAU);
    ctx.fill();

    ctx.strokeStyle = hexToRgba(c.secondary, (1 - pulsePhase) * 0.45);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, R * (1.02 + pulsePhase * 0.92), 0, TAU);
    ctx.stroke();
    ctx.restore();

    // Fresnel 大气边缘光球壳
    var sphereFill = ctx.createRadialGradient(cx - R * 0.28, cy - R * 0.28, R * 0.06, cx, cy, R);
    sphereFill.addColorStop(0, hexToRgba(c.secondary, 0.34));
    sphereFill.addColorStop(0.58, hexToRgba(c.primary, 0.18));
    sphereFill.addColorStop(0.88, hexToRgba(c.secondary, 0.38));
    sphereFill.addColorStop(1, hexToRgba(c.tertiary, 0.68));
    ctx.fillStyle = sphereFill;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.fill();

    // 3D 旋转经纬线 + 220 颗深度排序大陆光簇
    var rotY = simTime * (0.40 + (load.cpuPct / 100) * 0.50);
    var tiltX = 0.28;
    var cosT = Math.cos(tiltX), sinT = Math.sin(tiltX);
    var cosR = Math.cos(rotY), sinR = Math.sin(rotY);

    ctx.save();
    for (var m = 0; m < 8; m++) {
      var lon = (m / 8) * Math.PI + rotY;
      ctx.beginPath();
      for (var k = 0; k <= 36; k++) {
        var lat = (k / 36) * TAU;
        var cl = Math.cos(lat);
        var x = cl * Math.cos(lon);
        var y = Math.sin(lat);
        var z = cl * Math.sin(lon);
        var y2 = y * cosT - z * sinT;
        var px = cx + x * R, py = cy + y2 * R;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = hexToRgba(c.secondary, 0.22);
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.globalCompositeOperation = 'lighter';
    for (var gp = 0; gp < globePoints.length; gp++) {
      var pt = globePoints[gp];
      var x1 = pt.x * cosR - pt.z * sinR;
      var z1 = pt.x * sinR + pt.z * cosR;
      var y2 = pt.y * cosT - z1 * sinT;
      var z2 = pt.y * sinT + z1 * cosT;
      if (z2 < -0.1) continue;
      var frontK = clamp((z2 + 0.1) / 1.1, 0, 1);
      var col = pt.continent ? c.secondary : c.primary;
      var rad = pt.continent ? (4.4 + frontK * 5.2) : (2.6 + frontK * 2.4);
      stampGlow(ctx, col, cx + x1 * R, cy + y2 * R, rad, (0.24 + frontK * 0.72) * (pt.continent ? 1 : 0.42));
    }

    // 4 条 3D 倾斜轨道与彗尾遥测卫星（轨道转速分别受网速/CPU/内存/总负载驱动）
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
      if (orb.dashed) ctx.setLineDash([5, 7]);
      ctx.beginPath();
      ctx.ellipse(0, 0, orb.rx, orb.ry, 0, 0, TAU);
      ctx.strokeStyle = hexToRgba(orb.color, orb.dashed ? 0.24 : 0.44);
      ctx.lineWidth = orb.dashed ? 1 : 1.5;
      ctx.stroke();
      ctx.setLineDash([]);

      if (!orb.dashed) {
        var satA = simTime * orb.speed + o * 2.1;
        var dir = orb.speed >= 0 ? -1 : 1;
        for (var tr = 15; tr >= 1; tr--) {
          var ta = satA + dir * tr * 0.046;
          var tx = Math.cos(ta) * orb.rx;
          var ty = Math.sin(ta) * orb.ry;
          stampGlow(ctx, orb.color, tx, ty, 2.4 + (1 - tr / 16) * 4.2, (1 - tr / 16) * 0.55);
        }
        stampGlow(ctx, orb.color, Math.cos(satA) * orb.rx, Math.sin(satA) * orb.ry, 12, 0.95);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // ==================== Style C: 量子动态（纯发光等轴测水晶算力塔 + 等离子光束，无文字） ====================
  function drawHeroQuantum(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var cx = w * 0.5;
    var baseY = h * 0.78;
    var isoW = Math.min(w * 0.25, h * 0.42);
    var isoH = isoW * 0.46;
    var slabH = isoW * 0.135;
    var gap = isoW * 0.27;

    // 聚光晕与旋转全息底座环
    var glow = ctx.createRadialGradient(cx, h * 0.54, 10, cx, h * 0.54, Math.max(w, h) * 0.54);
    glow.addColorStop(0, hexToRgba(load.tierColor, 0.24));
    glow.addColorStop(0.5, hexToRgba(c.secondary, 0.09));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(cx, baseY + isoH * 0.42);
    ctx.scale(1, 0.46);
    ctx.rotate(simTime * 0.45);
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = hexToRgba(c.primary, 0.44);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, isoW * 1.24, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([3, 8]);
    ctx.strokeStyle = hexToRgba(c.secondary, 0.30);
    ctx.beginPath();
    ctx.arc(0, 0, isoW * 1.44, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // 上升量子光粒子 + 顶部量子谐振波纹
    var topY = baseY - gap * 3 - isoH * 1.15;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var qp = 0; qp < 28; qp++) {
      var prog = (simTime * (0.26 + (qp % 4) * 0.07) + qp * 0.13) % 1;
      var qpx = cx + Math.sin(qp * 2.4 + simTime * 1.3) * isoW * 0.90;
      var qpy = baseY - prog * (h * 0.70);
      stampGlow(ctx, qp % 2 === 0 ? c.primary : c.secondary, qpx, qpy, 4.4 + (qp % 3) * 1.8, Math.sin(prog * Math.PI) * 0.65);
    }

    for (var wv = 0; wv < 3; wv++) {
      var waveProg = ((simTime * (0.55 + (load.total / 100) * 0.5) + wv * 0.33) % 1);
      ctx.strokeStyle = hexToRgba(load.tierColor, (1 - waveProg) * 0.68);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cx, topY + 6, 14 + waveProg * isoW * 0.52, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    }
    ctx.restore();

    // 4 层半透明烟熏水晶算力堆栈（底到顶对应 NET / DISK / RAM / CPU）
    var layers = [
      { pct: load.ioPct, col: c.secondary },
      { pct: load.diskPct, col: c.tertiary },
      { pct: load.memPct, col: c.secondary },
      { pct: load.cpuPct, col: c.primary }
    ];

    for (var l = 0; l < layers.length; l++) {
      var lay = layers[l];
      var bob = Math.sin(simTime * 1.8 + l * 0.72) * 2.4;
      var ly = baseY - l * gap + bob;
      var norm = clamp(lay.pct / 100, 0.05, 1);
      var edgeCol = norm > 0.80 ? c.danger : lay.col;

      ctx.beginPath();
      ctx.moveTo(cx, ly - isoH);
      ctx.lineTo(cx + isoW, ly);
      ctx.lineTo(cx, ly + isoH);
      ctx.lineTo(cx - isoW, ly);
      ctx.closePath();

      var topGrad = ctx.createLinearGradient(cx - isoW, ly - isoH, cx + isoW, ly + isoH);
      topGrad.addColorStop(0, hexToRgba(edgeCol, 0.28 + norm * 0.24));
      topGrad.addColorStop(0.5, 'rgba(6, 40, 55, 0.84)');
      topGrad.addColorStop(1, hexToRgba(c.accent, 0.14));
      ctx.fillStyle = topGrad;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(edgeCol, 0.86);
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // 激光蚀刻电路微纹理
      ctx.strokeStyle = hexToRgba(edgeCol, 0.28);
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(cx - isoW * 0.55, ly - isoH * 0.45);
      ctx.lineTo(cx + isoW * 0.55, ly + isoH * 0.45);
      ctx.moveTo(cx + isoW * 0.55, ly - isoH * 0.45);
      ctx.lineTo(cx - isoW * 0.55, ly + isoH * 0.45);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cx - isoW, ly);
      ctx.lineTo(cx, ly + isoH);
      ctx.lineTo(cx, ly + isoH + slabH);
      ctx.lineTo(cx - isoW, ly + slabH);
      ctx.closePath();
      ctx.fillStyle = hexToRgba(edgeCol, 0.16);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(edgeCol, 0.50);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cx + isoW, ly);
      ctx.lineTo(cx, ly + isoH);
      ctx.lineTo(cx, ly + isoH + slabH);
      ctx.lineTo(cx + isoW, ly + slabH);
      ctx.closePath();
      ctx.fillStyle = 'rgba(2, 19, 27, 0.88)';
      ctx.fill();
      ctx.strokeStyle = hexToRgba(edgeCol, 0.50);
      ctx.stroke();

      // 右侧斜面实测负荷光条
      var bx0 = cx + 6, by0 = ly + isoH + slabH * 0.5 - 3;
      var bx1 = cx + (isoW - 8) * norm, by1 = ly + isoH * (1 - norm) + slabH * 0.5 + 1;
      ctx.strokeStyle = edgeCol;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(bx0, by0);
      ctx.lineTo(Math.max(bx0 + 4, bx1), by1);
      ctx.stroke();
      stampGlow(ctx, edgeCol, Math.max(bx0 + 4, bx1), by1, 7.5, 0.88);
    }

    // 中轴贯穿四层的垂直等离子数据光束与上行传输脉冲包
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    var beamGrad = ctx.createLinearGradient(cx, baseY, cx, topY);
    beamGrad.addColorStop(0, hexToRgba(c.secondary, 0.14));
    beamGrad.addColorStop(0.5, hexToRgba(load.tierColor, 0.60));
    beamGrad.addColorStop(1, hexToRgba(c.primary, 0.16));
    ctx.strokeStyle = beamGrad;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(cx, baseY - isoH * 0.1);
    ctx.lineTo(cx, topY + 6);
    ctx.stroke();

    for (var pk = 0; pk < 3; pk++) {
      var pPos = (simTime * 0.88 + pk * 0.33) % 1;
      var ppy = lerp(baseY, topY + 10, pPos);
      stampGlow(ctx, '#ffffff', cx, ppy, 10, 0.92);
    }
    ctx.restore();
  }

  // ==================== Style D: 动能战术 HUD（纯 3D 测地能量球 + 旋转罗盘刻度，无文字） ====================
  function drawHeroKineticHud(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);

    var load = computeSystemLoad(c);
    var cx = w * 0.5;
    var cy = h * 0.5;
    var R = Math.min(w, h) * 0.32;
    var cpuLoad = clamp(load.cpuPct / 100, 0, 1);

    // 缓慢旋转的外围战术罗盘刻度环
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(simTime * 0.08);
    ctx.strokeStyle = hexToRgba(c.primary, 0.24);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, R * 1.20, 0, TAU);
    ctx.stroke();
    for (var tk = 0; tk < 48; tk++) {
      var ta = (tk / 48) * TAU;
      var len = tk % 4 === 0 ? 8 : 3.5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(ta) * (R * 1.20 - len), Math.sin(ta) * (R * 1.20 - len));
      ctx.lineTo(Math.cos(ta) * (R * 1.20 + 2), Math.sin(ta) * (R * 1.20 + 2));
      ctx.stroke();
    }
    ctx.restore();

    // 十字战术瞄准轴线
    ctx.strokeStyle = hexToRgba(c.primary, 0.12);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - R * 1.45, cy); ctx.lineTo(cx + R * 1.45, cy);
    ctx.moveTo(cx, cy - R * 1.32); ctx.lineTo(cx, cy + R * 1.32);
    ctx.stroke();

    // 内核柔和战术能量晕（色温反映综合负载）
    var innerGlow = ctx.createRadialGradient(cx, cy, R * 0.08, cx, cy, R * 0.96);
    innerGlow.addColorStop(0, hexToRgba(load.tierColor, 0.26));
    innerGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = innerGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.96, 0, TAU);
    ctx.fill();

    // 128 顶点 3D 测地网旋转投影
    var yaw = simTime * (0.28 + cpuLoad * 0.36);
    var pitch = 0.28 + Math.sin(simTime * 0.32) * 0.09;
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

    var edgeColor = load.total >= 72 ? c.secondary : c.primary;
    ctx.lineWidth = 1;
    for (var e = 0; e < geodesicMesh.edges.length; e++) {
      var idxE = geodesicMesh.edges[e];
      var pa = projected[idxE[0]], pb = projected[idxE[1]];
      var depth = (pa.z + pb.z) * 0.5;
      if (depth < -0.45) continue;
      ctx.strokeStyle = hexToRgba(edgeColor, clamp(0.14 + (depth + 0.45) * 0.34, 0.08, 0.64));
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    // 沿测地边高速穿行的 20 颗霓虹能量传输包 + 按逐核真实利用率点亮的球面节点
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var pk = 0; pk < geodesicMesh.packets.length; pk++) {
      var pkt = geodesicMesh.packets[pk];
      var u = (pkt.t + simTime * pkt.speed * (0.7 + cpuLoad)) % 1;
      var ed = geodesicMesh.edges[pkt.edgeIdx];
      if (!ed) continue;
      var va = projected[ed[0]], vb = projected[ed[1]];
      if ((va.z + vb.z) * 0.5 < -0.15) continue;
      stampGlow(ctx, c.secondary, lerp(va.x, vb.x, u), lerp(va.y, vb.y, u), 7.5, 0.92);
    }

    var cores = smooth.cores;
    for (var n = 0; n < projected.length; n++) {
      var pn = projected[n];
      if (pn.z < -0.25) continue;
      var coreVal = cores[n % cores.length] || smooth.cpu;
      var nCol = coreVal > 75 ? c.danger : coreVal > 45 ? c.secondary : c.primary;
      var rad = 3.2 + (coreVal / 100) * 6.4;
      stampGlow(ctx, nCol, pn.x, pn.y, rad, clamp(0.32 + (pn.z + 0.25) * 0.55, 0.2, 0.94));
    }
    ctx.restore();
  }

  // ==================== 左侧 Widget 1: 核心算力与内存仪表 ====================
  function drawGauges(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);
    var cpu = clamp(smooth.cpu, 0, 100);
    var mem = clamp(smooth.mem, 0, 100);

    if (currentSkin === 'cyber-fluid') {
      drawLiquidTank(ctx, w * 0.28, h * 0.50, Math.min(w * 0.21, h * 0.40), cpu, c.primary, target.labels.cpu || 'CPU', c, 0);
      drawLiquidTank(ctx, w * 0.72, h * 0.50, Math.min(w * 0.21, h * 0.40), mem, c.secondary, target.labels.mem || 'RAM', c, 1);
      return;
    }

    if (currentSkin === 'holo-orbit') {
      var r1 = Math.min(w * 0.26, h * 0.43);
      var gx = w * 0.34, gy = h * 0.56;
      var aStart = Math.PI * 0.82, aSweep = Math.PI * 1.36;
      ctx.strokeStyle = hexToRgba(c.primary, 0.18);
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(gx, gy, r1, aStart, aStart + aSweep);
      ctx.stroke();

      var dialGrad = ctx.createLinearGradient(gx - r1, gy, gx + r1, gy);
      dialGrad.addColorStop(0, c.secondary);
      dialGrad.addColorStop(0.55, c.primary);
      dialGrad.addColorStop(1, c.tertiary);
      // 外层柔光底层弧
      ctx.strokeStyle = hexToRgba(c.primary, 0.25);
      ctx.lineWidth = 13;
      ctx.beginPath();
      ctx.arc(gx, gy, r1, aStart, aStart + aSweep * (cpu / 100));
      ctx.stroke();

      ctx.strokeStyle = dialGrad;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(gx, gy, r1, aStart, aStart + aSweep * (cpu / 100));
      ctx.stroke();

      for (var tk = 0; tk <= 10; tk++) {
        var ta = aStart + (tk / 10) * aSweep;
        ctx.strokeStyle = hexToRgba(c.text, tk % 2 === 0 ? 0.55 : 0.22);
        ctx.lineWidth = tk % 2 === 0 ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(gx + Math.cos(ta) * (r1 - 12), gy + Math.sin(ta) * (r1 - 12));
        ctx.lineTo(gx + Math.cos(ta) * (r1 - 7), gy + Math.sin(ta) * (r1 - 7));
        ctx.stroke();
      }
      var needleA = aStart + aSweep * (cpu / 100);
      ctx.strokeStyle = c.tertiary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(gx + Math.cos(needleA) * (r1 - 11), gy + Math.sin(needleA) * (r1 - 11));
      ctx.stroke();
      stampGlow(ctx, c.tertiary, gx + Math.cos(needleA) * (r1 - 11), gy + Math.sin(needleA) * (r1 - 11), 6, 0.9);
      stampGlow(ctx, c.secondary, gx, gy, 5, 0.8);

      ctx.fillStyle = c.text;
      ctx.font = '700 14px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(cpu.toFixed(0) + '%', gx, gy + 16);
      ctx.fillStyle = c.muted;
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.fillText(target.labels.cpu || 'CPU', gx, gy + 30);

      drawHaloGauge(ctx, w * 0.77, h * 0.52, Math.min(w * 0.17, h * 0.34), mem, c.primary, target.labels.mem || 'RAM', c, false, 1);
      return;
    }

    if (currentSkin === 'quantum') {
      drawHaloGauge(ctx, w * 0.28, h * 0.50, Math.min(w * 0.21, h * 0.40), cpu, c.primary, target.labels.cpu || 'CPU', c, true, 1);
      drawHaloGauge(ctx, w * 0.72, h * 0.50, Math.min(w * 0.21, h * 0.40), mem, c.secondary, target.labels.mem || 'RAM', c, true, -1);
      return;
    }

    // Style D: kinetic-hud 四通道分段 LED 条 + 峰值保持块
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
      ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = c.muted;
      ctx.fillText(item.name, padX, ry + 4);

      var lit = Math.round((item.val / 100) * segCount);
      var peakIdx = Math.min(segCount - 1, Math.max(0, Math.round((item.peak / 100) * segCount) - 1));
      var segGap = 2.5;
      var segW = (barW - segGap * (segCount - 1)) / segCount;
      for (var sg = 0; sg < segCount; sg++) {
        var sx = padX + labelW + sg * (segW + segGap);
        var active = sg < lit;
        var isPeak = sg === peakIdx && item.peak > 4;
        var sCol = sg >= 13 ? c.danger : sg >= 10 ? c.secondary : item.col;
        ctx.fillStyle = isPeak ? '#ffffff' : active ? sCol : hexToRgba(c.primary, 0.11);
        ctx.fillRect(sx, ry - 5, segW, 10);
      }

      ctx.textAlign = 'right';
      ctx.fillStyle = c.text;
      ctx.fillText(item.val.toFixed(0) + '%', w - padX, ry + 4);
    }
  }

  function drawLiquidTank(ctx, cx, cy, r, pct, color, label, c, idx) {
    if (r <= 6) return;
    // 外层玻璃柔光与进度圆环
    ctx.strokeStyle = hexToRgba(color, 0.18);
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();

    var endA = -Math.PI / 2 + TAU * (pct / 100);
    ctx.strokeStyle = hexToRgba(color, 0.25);
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, endA);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, endA);
    ctx.stroke();

    // 玻璃左上方高光反射弧
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 3, Math.PI * 1.12, Math.PI * 1.44);
    ctx.stroke();

    // 液体内腔裁剪与双叠加正弦波 + 上升微气泡
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r - 5, 0, TAU);
    ctx.clip();

    var fillY = cy + (r - 5) - ((r - 5) * 2) * (pct / 100);
    var liqGrad = ctx.createLinearGradient(0, fillY, 0, cy + r);
    liqGrad.addColorStop(0, hexToRgba(color, 0.42));
    liqGrad.addColorStop(1, hexToRgba(color, 0.14));
    ctx.fillStyle = liqGrad;
    ctx.beginPath();
    ctx.moveTo(cx - r, cy + r);
    for (var x = -r; x <= r; x += 3) {
      ctx.lineTo(cx + x, fillY + Math.sin(x * 0.08 + simTime * 3.4 + idx) * 3.2);
    }
    ctx.lineTo(cx + r, cy + r);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = hexToRgba(color, 0.22);
    ctx.beginPath();
    ctx.moveTo(cx - r, cy + r);
    for (var x2 = -r; x2 <= r; x2 += 3) {
      ctx.lineTo(cx + x2, fillY + Math.cos(x2 * 0.07 - simTime * 2.5 + idx) * 2.8);
    }
    ctx.lineTo(cx + r, cy + r);
    ctx.closePath();
    ctx.fill();

    // 液体内部上升微气泡
    for (var b = 0; b < 8; b++) {
      var bb = tankBubbles[(idx * 8 + b) % tankBubbles.length];
      var prog = (bb.phase + simTime * bb.speed) % 1;
      var bx = cx + bb.x * (r * 0.6);
      var by = lerp(cy + r - 4, fillY + 3, prog);
      if (by > fillY + 2) {
        ctx.fillStyle = 'rgba(255,255,255,' + ((1 - prog) * 0.45).toFixed(2) + ')';
        ctx.beginPath();
        ctx.arc(bx, by, bb.r, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();

    // 弧尾彗星光点
    stampGlow(ctx, color, cx + Math.cos(endA) * r, cy + Math.sin(endA) * r, 7, 0.9);

    ctx.textAlign = 'center';
    ctx.fillStyle = c.text;
    ctx.font = '700 15px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(pct.toFixed(0) + '%', cx, cy + 2);
    ctx.fillStyle = c.muted;
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.fillText(label, cx, cy + 16);
  }

  function drawHaloGauge(ctx, cx, cy, r, pct, color, label, c, dashedInner, spinDir) {
    if (r <= 6) return;
    if (dashedInner) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(simTime * 0.55 * (spinDir || 1));
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = hexToRgba(color, 0.42);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, r - 7, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    ctx.strokeStyle = hexToRgba(color, 0.16);
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();

    var endA = -Math.PI / 2 + TAU * (pct / 100);
    ctx.strokeStyle = hexToRgba(color, 0.25);
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, endA);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, endA);
    ctx.stroke();

    stampGlow(ctx, color, cx + Math.cos(endA) * r, cy + Math.sin(endA) * r, 8, 0.95);

    ctx.textAlign = 'center';
    ctx.fillStyle = c.text;
    ctx.font = '700 15px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(pct.toFixed(0) + '%', cx, cy + 2);
    ctx.fillStyle = c.muted;
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.fillText(label, cx, cy + 16);
  }

  // ==================== 左侧 Widget 2: 多核拓扑 / 雷达 / 连续热力谱 ====================
  function drawCoreViz(ctx, w, h, c) {
    ctx.clearRect(0, 0, w, h);
    var cores = smooth.cores.length ? smooth.cores : [smooth.cpu];

    if (currentSkin === 'cyber-fluid') {
      var rings = [
        { label: target.labels.cpu || 'CPU', val: smooth.cpu, col: c.primary },
        { label: target.labels.mem || 'RAM', val: smooth.mem, col: c.secondary },
        { label: target.labels.disk || 'DISK', val: smooth.diskMax, col: c.tertiary },
        { label: target.labels.swap || 'SWAP', val: smooth.swap, col: c.accent }
      ];
      var cx = w * 0.29, cy = h * 0.50;
      var maxR = Math.min(w * 0.25, h * 0.42);

      // 缓慢旋转的外圈分度仪虚线环
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(simTime * 0.25);
      ctx.setLineDash([2, 5]);
      ctx.strokeStyle = hexToRgba(c.primary, 0.24);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, maxR + 6, 0, TAU);
      ctx.stroke();
      ctx.restore();

      for (var i = 0; i < rings.length; i++) {
        var r = maxR - i * (maxR * 0.21);
        var item = rings[i];
        if (r <= 4) continue;
        ctx.strokeStyle = hexToRgba(item.col, 0.14);
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, TAU);
        ctx.stroke();

        var endA = -Math.PI / 2 + TAU * clamp(item.val / 100, 0.02, 1);
        ctx.strokeStyle = hexToRgba(item.col, 0.24);
        ctx.lineWidth = 8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx, cy, r, -Math.PI / 2, endA);
        ctx.stroke();

        ctx.strokeStyle = item.col;
        ctx.lineWidth = 4.6;
        ctx.beginPath();
        ctx.arc(cx, cy, r, -Math.PI / 2, endA);
        ctx.stroke();

        stampGlow(ctx, item.col, cx + Math.cos(endA) * r, cy + Math.sin(endA) * r, 5.5, 0.9);

        var ly = h * 0.24 + i * (h * 0.18);
        var lx = w * 0.58;
        stampGlow(ctx, item.col, lx, ly - 3, 5.5, 0.9);
        ctx.font = '600 11px system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillStyle = c.muted;
        ctx.fillText(item.label, lx + 10, ly);
        ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'right';
        ctx.fillStyle = c.text;
        ctx.fillText(item.val.toFixed(0) + '%', w - 8, ly);
      }
      return;
    }

    if (currentSkin === 'holo-orbit') {
      // 渐隐 90° 极坐标雷达扫描 + 脉动靶点
      var rx = w * 0.34, ry = h * 0.50;
      var rad = Math.min(w * 0.28, h * 0.44);
      ctx.strokeStyle = hexToRgba(c.primary, 0.25);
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

      // 8 片渐变透明度的平滑拖尾扫描扇区
      var sweep = simTime * 1.9;
      ctx.save();
      ctx.translate(rx, ry);
      for (var sw = 0; sw < 10; sw++) {
        var a0 = sweep - (sw + 1) * 0.12;
        var a1 = sweep - sw * 0.12;
        ctx.fillStyle = hexToRgba(c.secondary, (1 - sw / 10) * 0.16);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, rad, a0, a1);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = c.secondary;
      ctx.lineWidth = 1.6;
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
        var bCol = cv > 75 ? c.tertiary : c.secondary;
        stampGlow(ctx, bCol, rx + Math.cos(ca) * cr, ry + Math.sin(ca) * cr, 5.5, 0.92);
      }

      ctx.textAlign = 'left';
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.fillStyle = c.muted;
      ctx.fillText('CORES', w * 0.67, h * 0.28);
      ctx.fillText('PEAK', w * 0.67, h * 0.54);
      ctx.fillText('AVG', w * 0.67, h * 0.80);
      ctx.font = '700 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = c.text;
      ctx.fillText(cores.length + 'C', w * 0.67, h * 0.40);
      ctx.fillStyle = maxCore > 75 ? c.tertiary : c.secondary;
      ctx.fillText(maxCore.toFixed(0) + '%', w * 0.67, h * 0.66);
      ctx.fillStyle = c.text;
      ctx.fillText((sumCore / cores.length).toFixed(0) + '%', w * 0.67, h * 0.92);
      return;
    }

    if (currentSkin === 'quantum') {
      // Style C: 连续滚动等离子热力光谱图（时间帧 × 核心色谱）
      var hist = thermalHistory.length ? thermalHistory : [cores];
      var cols = Math.max(12, hist.length);
      var rows = cores.length;
      var pad = 8;
      var gw = w - pad * 2;
      var gh = h - pad * 2;
      var cellW = gw / cols;
      var cellH = gh / rows;

      ctx.save();
      for (var tIdx = 0; tIdx < hist.length; tIdx++) {
        var frame = hist[tIdx];
        var xPos = pad + (cols - hist.length + tIdx) * cellW;
        for (var rIdx = 0; rIdx < rows; rIdx++) {
          var v = clamp(frame[rIdx % frame.length] || 0, 0, 100);
          var yPos = pad + rIdx * cellH;
          var rCol = v >= 78 ? c.danger : v >= 52 ? c.accent : v >= 26 ? c.secondary : c.primary;
          ctx.fillStyle = hexToRgba(rCol, 0.22 + (v / 100) * 0.78);
          ctx.fillRect(xPos, yPos, cellW + 0.6, cellH - 1.2);
          if (v > 65) {
            stampGlow(ctx, rCol, xPos + cellW * 0.5, yPos + cellH * 0.5, Math.max(cellW, cellH) * 0.8, 0.32);
          }
        }
      }
      ctx.strokeStyle = hexToRgba(c.primary, 0.35);
      ctx.lineWidth = 1;
      ctx.strokeRect(pad, pad, gw, gh);
      ctx.restore();
      return;
    }

    // Style D: kinetic-hud 垂直分段核心均衡器 + 峰值掉落帽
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
      var peakSeg = Math.min(segs - 1, Math.max(0, Math.round((kPeak / 100) * segs) - 1));
      var bx = pX + k * (colW + cGap);
      for (var sg = 0; sg < segs; sg++) {
        var by = h - 16 - (sg + 1) * segH - sg * segGapY;
        var isLit = sg < litSegs;
        var isPk = sg === peakSeg;
        var segColor = sg >= 8 ? c.danger : sg >= 6 ? c.secondary : c.primary;
        ctx.fillStyle = isPk ? '#ffffff' : isLit ? segColor : hexToRgba(c.primary, 0.10);
        ctx.fillRect(bx, by, colW, segH);
      }
      ctx.fillStyle = c.muted;
      ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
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
