/* ==========================================================================
   Wpal 原生 Canvas 流动遥测图表引擎（零外部依赖）
   特性：60fps 最新点插值过渡、流动能量光束、实时呼吸信标、多图联动十字准星
   ========================================================================== */
(() => {
  'use strict';

  const groups = new Map();
  const instances = new Set();
  let rafId = 0;

  function joinGroup(name, inst) {
    if (!name) return;
    if (!groups.has(name)) groups.set(name, new Set());
    groups.get(name).add(inst);
  }

  function leaveGroup(name, inst) {
    if (!name || !groups.has(name)) return;
    const set = groups.get(name);
    set.delete(inst);
    if (!set.size) groups.delete(name);
  }

  function syncGroupCrosshair(name, source, idx) {
    if (!name || !groups.has(name)) return;
    groups.get(name).forEach((inst) => {
      if (inst === source) return;
      if (inst.syncIdx !== idx) {
        inst.syncIdx = idx;
        inst._draw(performance.now());
      }
    });
  }

  // 全局共享唯一 RAF 循环：仅当存在处于实时流动状态且页面可见的图表时驱动重绘
  function ensureTicker() {
    if (rafId || document.visibilityState === 'hidden') return;
    let active = false;
    instances.forEach((inst) => {
      if (inst._needsLoop()) active = true;
    });
    if (!active) return;

    const tick = (now) => {
      rafId = 0;
      if (document.visibilityState === 'hidden') return;
      let keep = false;
      instances.forEach((inst) => {
        if (inst._needsLoop()) {
          inst._draw(now);
          keep = true;
        }
      });
      if (keep) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') ensureTicker();
  });

  function pickColor(s) {
    if (s.lineStyle && s.lineStyle.color) return s.lineStyle.color;
    if (s.itemStyle && typeof s.itemStyle.color === 'string') return s.itemStyle.color;
    const ac = s.areaStyle && s.areaStyle.color;
    if (typeof ac === 'string') return ac;
    if (ac && Array.isArray(ac.colorStops) && ac.colorStops.length) {
      return ac.colorStops[0].color;
    }
    return '#38bdf8';
  }

  function buildGradient(ctx, top, bottom, colorCfg) {
    if (typeof colorCfg === 'string') return colorCfg;
    if (colorCfg && Array.isArray(colorCfg.colorStops) && colorCfg.colorStops.length) {
      const grad = ctx.createLinearGradient(0, top, 0, bottom);
      colorCfg.colorStops.forEach((st) => grad.addColorStop(st.offset, st.color));
      return grad;
    }
    return 'rgba(56, 189, 248, 0.2)';
  }

  function hexAlpha(hex, a) {
    if (!hex || typeof hex !== 'string') return `rgba(56,189,248,${a})`;
    let c = hex.replace('#', '');
    if (c.length === 3) c = c.split('').map((x) => x + x).join('');
    const num = parseInt(c, 16);
    if (Number.isNaN(num)) return `rgba(56,189,248,${a})`;
    return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${a})`;
  }

  function mergeOption(prev, next, notMerge) {
    if (notMerge || !prev) {
      return {
        group: next.group || '',
        liveFlow: Boolean(next.liveFlow),
        emptyText: next.emptyText || '',
        grid: { ...(next.grid || {}) },
        tooltip: next.tooltip ? { ...next.tooltip } : null,
        axisPointer: next.axisPointer ? { ...next.axisPointer } : null,
        xAxis: next.xAxis ? { ...next.xAxis } : {},
        yAxis: next.yAxis ? { ...next.yAxis } : {},
        series: (next.series || []).map((s) => ({ ...s })),
      };
    }
    const out = {
      group: next.group !== undefined ? next.group : prev.group,
      liveFlow: next.liveFlow !== undefined ? Boolean(next.liveFlow) : prev.liveFlow,
      renderStyle: next.renderStyle !== undefined ? next.renderStyle : prev.renderStyle,
      emptyText: next.emptyText !== undefined ? next.emptyText : prev.emptyText,
      grid: next.grid ? { ...prev.grid, ...next.grid } : prev.grid,
      tooltip: next.tooltip ? { ...(prev.tooltip || {}), ...next.tooltip } : prev.tooltip,
      axisPointer: next.axisPointer ? { ...(prev.axisPointer || {}), ...next.axisPointer } : prev.axisPointer,
      xAxis: next.xAxis ? { ...(prev.xAxis || {}), ...next.xAxis } : prev.xAxis,
      yAxis: next.yAxis ? { ...(prev.yAxis || {}), ...next.yAxis } : prev.yAxis,
      series: prev.series ? prev.series.map((s) => ({ ...s })) : [],
    };
    if (Array.isArray(next.series)) {
      next.series.forEach((s, i) => {
        out.series[i] = out.series[i] ? { ...out.series[i], ...s } : { ...s };
      });
    }
    return out;
  }

  function traceSmoothLine(ctx, pts, minY, maxY) {
    const n = pts.length;
    if (!n) return;
    ctx.moveTo(pts[0][0], pts[0][1]);
    if (n === 1) return;
    if (n === 2) {
      ctx.lineTo(pts[1][0], pts[1][1]);
      return;
    }
    const clampY = (y) => Math.max(minY, Math.min(maxY, y));
    for (let i = 0; i < n - 1; i++) {
      const p0 = pts[i > 0 ? i - 1 : i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2 < n ? i + 2 : i + 1];
      const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
      const cp1y = clampY(p1[1] + (p2[1] - p0[1]) / 6);
      const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
      const cp2y = clampY(p2[1] - (p3[1] - p1[1]) / 6);
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2[0], p2[1]);
    }
  }

  class ChartInstance {
    constructor(container) {
      this.el = container;
      this.opt = null;
      this.groupName = '';
      this.hoverIdx = -1;
      this.syncIdx = -1;
      this.hoverPos = null;
      this.width = 0;
      this.height = 0;
      this.prevEnds = [];
      this.animStart = 0;
      this.animDur = 420;
      this.lastPushAt = 0;
      this.sampleIntervalMs = 1000;
      this.lastTailTs = null;

      const cs = getComputedStyle(container);
      if (cs.position === 'static') {
        container.style.position = 'relative';
      }

      this.canvas = document.createElement('canvas');
      this.canvas.style.display = 'block';
      this.canvas.style.width = '100%';
      this.canvas.style.height = '100%';
      container.innerHTML = '';
      container.appendChild(this.canvas);

      this.tip = document.createElement('div');
      this.tip.style.cssText =
        'position:absolute;pointer-events:none;z-index:30;display:none;' +
        'border-radius:6px;padding:8px 11px;font-size:11px;' +
        'box-shadow:0 10px 28px rgba(0,0,0,0.45);white-space:nowrap;' +
        'backdrop-filter:blur(10px);';
      container.appendChild(this.tip);

      this.ctx = this.canvas.getContext('2d');
      instances.add(this);
      this._bindEvents();
      this.resize();
    }

    _needsLoop() {
      if (!this.opt || !this.opt.liveFlow) return false;
      const times = (this.opt.xAxis && this.opt.xAxis.data) || [];
      return times.length > 1;
    }

    _bindEvents() {
      this.canvas.addEventListener('mousemove', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        this.hoverPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        this._draw(performance.now());
      });
      this.canvas.addEventListener('mouseleave', () => {
        this.hoverIdx = -1;
        this.hoverPos = null;
        this.tip.style.display = 'none';
        if (this.groupName) syncGroupCrosshair(this.groupName, this, -1);
        this._draw(performance.now());
      });

      if (typeof ResizeObserver !== 'undefined') {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(this.el);
      }
    }

    setOption(opt, notMerge = false) {
      const now = performance.now();
      // 记录上一次末端值与采样推进时间，供 60fps 示波器平滑左移使用
      if (this.opt && this.opt.series && !notMerge) {
        this.prevEnds = this.opt.series.map((s) => {
          const d = s.data || [];
          return d.length ? Number(d[d.length - 1]) || 0 : 0;
        });
        this.animStart = now;
      } else {
        this.prevEnds = [];
        this.animStart = 0;
      }

      const merged = mergeOption(this.opt, opt || {}, notMerge);
      const nextTimes = (merged.xAxis && merged.xAxis.data) || [];
      const nextTail = nextTimes.length ? nextTimes[nextTimes.length - 1] : null;
      if (merged.liveFlow && nextTail !== null && nextTail !== this.lastTailTs) {
        if (this.lastPushAt > 0) {
          const dt = now - this.lastPushAt;
          if (dt >= 400 && dt <= 4000) {
            this.sampleIntervalMs = this.sampleIntervalMs * 0.6 + dt * 0.4;
          }
        }
        this.lastPushAt = now;
        this.lastTailTs = nextTail;
      } else if (!merged.liveFlow) {
        this.lastPushAt = 0;
        this.lastTailTs = nextTail;
      }

      if (merged.group !== this.groupName) {
        leaveGroup(this.groupName, this);
        this.groupName = merged.group || '';
        joinGroup(this.groupName, this);
      }
      this.opt = merged;
      this._draw(now);
      ensureTicker();
    }

    resize() {
      const w = this.el.clientWidth || 300;
      const h = this.el.clientHeight || 160;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (this.width !== w || this.height !== h || this.canvas.width !== Math.round(w * dpr)) {
        this.width = w;
        this.height = h;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
      }
      this._draw(performance.now());
    }

    _positionTip(x, y, w, h) {
      this.tip.style.display = 'block';
      const tw = this.tip.offsetWidth || 150;
      const th = this.tip.offsetHeight || 60;
      let left = x + 14;
      if (left + tw > w - 4) left = x - tw - 14;
      if (left < 4) left = 4;
      let top = y - th / 2;
      if (top < 4) top = 4;
      if (top + th > h - 4) top = Math.max(4, h - th - 4);
      this.tip.style.left = `${left}px`;
      this.tip.style.top = `${top}px`;
    }

    _applyTipTheme() {
      const tp = this.opt.tooltip || {};
      const ts = tp.textStyle || {};
      this.tip.style.background = tp.backgroundColor || 'rgba(13, 20, 36, 0.94)';
      this.tip.style.border = `1px solid ${tp.borderColor || 'rgba(148, 163, 184, 0.22)'}`;
      this.tip.style.color = ts.color || '#e2e8f0';
    }

    _draw(nowMs) {
      if (!this.opt || !this.ctx) return;
      const now = nowMs || performance.now();
      const w = this.width || this.el.clientWidth || 300;
      const h = this.height || this.el.clientHeight || 160;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const g = this.opt.grid || {};
      const padL = g.left ?? 46;
      const padR = g.right ?? 14;
      const padT = g.top ?? 12;
      const padB = g.bottom ?? 22;
      const plotW = Math.max(10, w - padL - padR);
      const plotH = Math.max(10, h - padT - padB);

      const xAxis = this.opt.xAxis || {};
      const yAxis = this.opt.yAxis || {};
      const times = xAxis.data || [];
      const series = this.opt.series || [];
      const n = times.length;
      const isDark = document.documentElement.getAttribute('data-theme') !== 'light';

      // 计算最新点 60fps 插值进度
      let easeK = 1;
      if (this.opt.liveFlow && this.animStart > 0 && n > 1) {
        const rawK = Math.min(1, (now - this.animStart) / this.animDur);
        easeK = 1 - (1 - rawK) ** 3;
      }

      const valueAt = (s, si, i) => {
        const arr = s.data || [];
        const v = Number(arr[i]) || 0;
        if (i === n - 1 && easeK < 1 && si < this.prevEnds.length) {
          const prevV = this.prevEnds[si];
          return prevV + (v - prevV) * easeK;
        }
        return v;
      };

      const stacks = {};
      let rawMax = 0;
      series.forEach((s, si) => {
        if (s.stack) {
          if (!stacks[s.stack]) stacks[s.stack] = new Array(n).fill(0);
          for (let i = 0; i < n; i++) {
            const v = valueAt(s, si, i);
            stacks[s.stack][i] += v;
            if (stacks[s.stack][i] > rawMax) rawMax = stacks[s.stack][i];
          }
        } else {
          for (let i = 0; i < n; i++) {
            const v = valueAt(s, si, i);
            if (v > rawMax) rawMax = v;
          }
        }
      });

      const yMin = typeof yAxis.min === 'number' ? yAxis.min : 0;
      let yMax = 100;
      if (typeof yAxis.max === 'function') {
        yMax = yAxis.max({ max: rawMax, min: yMin });
      } else if (typeof yAxis.max === 'number') {
        yMax = yAxis.max;
      } else {
        yMax = rawMax > 0 ? rawMax : 1;
      }
      if (yMax <= yMin) yMax = yMin + 1;

      const tickCount = (typeof yAxis.interval === 'number' && yAxis.interval > 0)
        ? Math.max(1, Math.round((yMax - yMin) / yAxis.interval))
        : 4;
      const gridColor = (yAxis.splitLine && yAxis.splitLine.lineStyle && yAxis.splitLine.lineStyle.color)
        || 'rgba(148, 163, 184, 0.1)';
      const yLabelCfg = yAxis.axisLabel || {};
      const xLabelCfg = xAxis.axisLabel || {};
      const mutedColor = yLabelCfg.color || '#64748b';
      const monoFont = '"SF Mono", Monaco, "JetBrains Mono", Consolas, monospace';

      // 1. 水平网格线与 Y 轴刻度
      ctx.font = `10px ${monoFont}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 1;
      for (let t = 0; t <= tickCount; t++) {
        const ratio = t / tickCount;
        const y = padT + plotH * (1 - ratio);
        const val = yMin + (yMax - yMin) * ratio;

        ctx.strokeStyle = gridColor;
        ctx.beginPath();
        ctx.moveTo(padL, Math.round(y) + 0.5);
        ctx.lineTo(w - padR, Math.round(y) + 0.5);
        ctx.stroke();

        let txt = String(Math.round(val));
        if (typeof yLabelCfg.formatter === 'function') {
          txt = yLabelCfg.formatter(val);
        } else if (typeof yLabelCfg.formatter === 'string') {
          txt = yLabelCfg.formatter.replace('{value}', txt);
        }
        ctx.fillStyle = mutedColor;
        ctx.fillText(txt, padL - 6, y);
      }

      if (n === 0) {
        this.tip.style.display = 'none';
        if (this.opt.emptyText) {
          ctx.fillStyle = mutedColor;
          ctx.font = '11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(this.opt.emptyText, padL + plotW / 2, padT + plotH / 2);
        }
        return;
      }

      const isGlideActive = Boolean(this.opt.liveFlow && n >= 6 && this.lastPushAt > 0 && this.sampleIntervalMs > 0);
      const glideFrac = isGlideActive
        ? Math.min(1, Math.max(0, (now - this.lastPushAt) / this.sampleIntervalMs))
        : 1;
      const slotDx = n > 1 ? plotW / (n - 1) : 0;
      const glideShiftX = isGlideActive ? slotDx * (1 - glideFrac) : 0;

      const xAt = (i) => (n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
      const xPlotAt = (i) => xAt(i) + glideShiftX;
      const yAt = (v) => padT + plotH * (1 - Math.min(1, Math.max(0, (v - yMin) / (yMax - yMin))));

      // 2. X 轴时间刻度
      ctx.font = `10px ${monoFont}`;
      ctx.fillStyle = xLabelCfg.color || mutedColor;
      ctx.textBaseline = 'top';
      const maxLabels = Math.max(2, Math.floor(plotW / 72));
      const step = (typeof xLabelCfg.interval === 'number' && xLabelCfg.interval >= 0)
        ? xLabelCfg.interval + 1
        : Math.max(1, Math.ceil(n / maxLabels));
      for (let i = 0; i < n; i += step) {
        const lbl = typeof xLabelCfg.formatter === 'function'
          ? xLabelCfg.formatter(times[i], i)
          : String(times[i]);
        if (!lbl) continue;
        const x = xAt(i);
        if (i === 0) ctx.textAlign = 'left';
        else if (x > w - padR - 32) ctx.textAlign = 'right';
        else ctx.textAlign = 'center';
        ctx.fillText(lbl, x, padT + plotH + 6);
      }

      // 3. 绘制曲线与流动光束（在绘图区内裁剪，实现丝滑左移示波器效果）
      const runningStack = {};
      const seriesPoints = [];
      const beamPhase = ((now % 3200) / 3200) * 1.4 - 0.2;
      const pulsePhase = (now % 1600) / 1600;

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT - 6, plotW + 3, plotH + 10);
      ctx.clip();

      series.forEach((s, si) => {
        const baseY = new Array(n).fill(padT + plotH);
        const pts = new Array(n);

        if (s.stack) {
          if (!runningStack[s.stack]) runningStack[s.stack] = new Array(n).fill(0);
          const prev = runningStack[s.stack];
          for (let i = 0; i < n; i++) {
            const val = valueAt(s, si, i);
            baseY[i] = yAt(prev[i]);
            prev[i] += val;
            pts[i] = [xPlotAt(i), yAt(prev[i])];
          }
        } else {
          for (let i = 0; i < n; i++) {
            pts[i] = [xPlotAt(i), yAt(valueAt(s, si, i))];
          }
        }
        const col = pickColor(s);
        seriesPoints.push({ s, pts, color: col });

        // 动能战术 HUD 等皮肤可将 renderStyle 设为 'bars'，以高频垂直能量柱替代平滑曲线
        const styleMode = s.renderStyle || this.opt.renderStyle || 'area';
        if (styleMode === 'bars') {
          const isDashed = s.lineStyle && s.lineStyle.type === 'dashed';
          const slotW = Math.max(2, plotW / Math.max(n, 1));
          const barW = Math.max(1.5, Math.min(8, slotW * 0.62));
          ctx.save();
          for (let i = 0; i < n; i++) {
            const topY = pts[i][1];
            const botY = s.stack ? baseY[i] : (padT + plotH);
            const bh = botY - topY;
            if (bh < 0.8) continue;
            const bx = pts[i][0] - barW * 0.5;
            if (isDashed) {
              ctx.fillStyle = hexAlpha(col, 0.55);
              ctx.fillRect(bx, topY, barW, Math.min(2, bh));
            } else {
              const barGrad = ctx.createLinearGradient(0, topY, 0, botY);
              barGrad.addColorStop(0, col);
              barGrad.addColorStop(1, hexAlpha(col, 0.22));
              ctx.fillStyle = barGrad;
              ctx.fillRect(bx, topY, barW, bh);
              // 顶部高亮电平帽与横扫光脉冲
              const waveDist = Math.abs((pts[i][0] - padL) / Math.max(1, plotW) - beamPhase);
              const sweepBoost = this.opt.liveFlow && waveDist < 0.12 ? (1 - waveDist / 0.12) * 0.55 : 0;
              ctx.fillStyle = '#ffffff';
              ctx.globalAlpha = Math.min(1, (i === n - 1 ? 0.85 : 0.42) + sweepBoost);
              ctx.fillRect(bx, topY, barW, 1.8);
              ctx.globalAlpha = 1;
            }
          }
          ctx.restore();
          return;
        }

        if (s.areaStyle) {
          ctx.save();
          ctx.beginPath();
          traceSmoothLine(ctx, pts, padT, padT + plotH);
          if (s.stack) {
            for (let i = n - 1; i >= 0; i--) {
              ctx.lineTo(xPlotAt(i), baseY[i]);
            }
          } else {
            ctx.lineTo(pts[n - 1][0], padT + plotH);
            ctx.lineTo(pts[0][0], padT + plotH);
          }
          ctx.closePath();
          ctx.fillStyle = buildGradient(ctx, padT, padT + plotH, s.areaStyle.color);
          ctx.fill();
          ctx.restore();
        }

        const lw = s.lineStyle && typeof s.lineStyle.width === 'number' ? s.lineStyle.width : 1.6;
        if (lw > 0) {
          // softLine 由皮肤按需开启（克制风格）：把外晕与流光束压到几乎不可见，只留一根干净的线
          // bareLine 进一步连外晕、流光束与呼吸光环都去掉，只留主线与端点
          const soft = !!this.opt.softLine;
          const bare = !!this.opt.bareLine;

          // 双通道光学霓虹描边：先铺宽外晕，再描高亮主线
          if (!bare && isDark && (!s.lineStyle || s.lineStyle.type !== 'dashed') && lw >= 1.5) {
            ctx.save();
            ctx.beginPath();
            traceSmoothLine(ctx, pts, padT, padT + plotH);
            ctx.strokeStyle = hexAlpha(col, soft ? 0.09 : 0.24);
            ctx.lineWidth = soft ? lw * 2.2 : lw * 3.4;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.stroke();
            ctx.restore();
          }

          ctx.save();
          ctx.beginPath();
          traceSmoothLine(ctx, pts, padT, padT + plotH);
          ctx.strokeStyle = col;
          ctx.lineWidth = lw;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          if (s.lineStyle && s.lineStyle.type === 'dashed') {
            ctx.setLineDash([4, 4]);
          }
          ctx.stroke();
          ctx.restore();

          // 实时流动能量光束：沿主曲线扫过一段柔和流光，赋予数据鲜活流动感
          if (!bare && this.opt.liveFlow && n > 2 && (!s.lineStyle || s.lineStyle.type !== 'dashed') && lw >= 1.6) {
            ctx.save();
            const beamGrad = ctx.createLinearGradient(padL, 0, padL + plotW, 0);
            const p0 = Math.max(0, Math.min(1, beamPhase - 0.16));
            const p1 = Math.max(0, Math.min(1, beamPhase));
            const p2 = Math.max(0, Math.min(1, beamPhase + 0.16));
            beamGrad.addColorStop(0, 'rgba(255,255,255,0)');
            if (p0 > 0) beamGrad.addColorStop(p0, 'rgba(255,255,255,0)');
            if (p1 > 0 && p1 < 1) {
              beamGrad.addColorStop(p1, isDark ? (soft ? 'rgba(255,255,255,0.26)' : 'rgba(255,255,255,0.82)') : hexAlpha(col, 0.85));
            }
            if (p2 < 1) beamGrad.addColorStop(p2, 'rgba(255,255,255,0)');
            beamGrad.addColorStop(1, 'rgba(255,255,255,0)');

            ctx.beginPath();
            traceSmoothLine(ctx, pts, padT, padT + plotH);
            ctx.strokeStyle = beamGrad;
            ctx.lineWidth = soft ? lw : lw + 1.1;
            ctx.lineCap = 'round';
            ctx.stroke();
            ctx.restore();
          }

          // 实时呼吸信标：贴合右缘随实时波形起伏的脉冲光环
          if (this.opt.liveFlow && (!s.lineStyle || s.lineStyle.type !== 'dashed') && lw >= 1.6 && n >= 1) {
            let bx = pts[n - 1][0];
            let by = pts[n - 1][1];
            if (isGlideActive && n >= 2 && glideFrac < 1) {
              bx = padL + plotW;
              by = pts[n - 2][1] + (pts[n - 1][1] - pts[n - 2][1]) * glideFrac;
            }
            ctx.save();
            if (!bare) {
              ctx.strokeStyle = col;
              ctx.globalAlpha = (1 - pulsePhase) * 0.68;
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.arc(bx, by, 3.2 + pulsePhase * 8.5, 0, Math.PI * 2);
              ctx.stroke();
            }

            ctx.globalAlpha = 1;
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(bx, by, bare ? 2.2 : 3.2, 0, Math.PI * 2);
            ctx.fill();

            if (!bare) {
              ctx.fillStyle = '#ffffff';
              ctx.beginPath();
              ctx.arc(bx, by, 1.4, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          }
        }
      });

      ctx.restore(); // 结束绘图区裁剪

      // 4. 悬停 / 联动十字准星与 Tooltip
      let hovered = false;
      let activeIdx = -1;

      if (this.hoverPos && this.hoverPos.x >= padL && this.hoverPos.x <= w - padR &&
          this.hoverPos.y >= padT && this.hoverPos.y <= padT + plotH) {
        const ratio = (this.hoverPos.x - padL) / plotW;
        activeIdx = n === 1 ? 0 : Math.min(n - 1, Math.max(0, Math.round(ratio * (n - 1))));
        hovered = true;
        if (this.hoverIdx !== activeIdx) {
          this.hoverIdx = activeIdx;
          if (this.groupName) syncGroupCrosshair(this.groupName, this, activeIdx);
        }
      } else {
        if (this.hoverIdx !== -1) {
          this.hoverIdx = -1;
          if (this.groupName) syncGroupCrosshair(this.groupName, this, -1);
        }
        if (this.syncIdx >= 0) {
          activeIdx = Math.min(n - 1, this.syncIdx);
        }
      }

      if (activeIdx >= 0 && activeIdx < n) {
        const hx = xAt(activeIdx);
        const ptrCfg = (this.opt.axisPointer && this.opt.axisPointer.lineStyle) || {};
        ctx.save();
        ctx.strokeStyle = ptrCfg.color || '#38bdf8';
        ctx.globalAlpha = hovered ? (ptrCfg.opacity ?? 0.55) : 0.35;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(Math.round(hx) + 0.5, padT);
        ctx.lineTo(Math.round(hx) + 0.5, padT + plotH);
        ctx.stroke();
        ctx.restore();

        seriesPoints.forEach(({ s, pts, color }) => {
          const lw = s.lineStyle && typeof s.lineStyle.width === 'number' ? s.lineStyle.width : 1.6;
          if (lw <= 0 && !s.areaStyle) return;
          const pt = pts[activeIdx];
          if (!pt) return;
          ctx.save();
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(pt[0], pt[1], hovered ? 3.5 : 2.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = isDark ? '#0b1120' : '#ffffff';
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.restore();
        });
      }

      if (hovered && activeIdx >= 0 && this.opt.tooltip && typeof this.opt.tooltip.formatter === 'function') {
        const params = series.map((s, si) => {
          const c = seriesPoints[si].color;
          return {
            axisValue: times[activeIdx],
            seriesName: s.name || '',
            value: (s.data || [])[activeIdx] ?? 0,
            marker: `<span style="display:inline-block;margin-right:6px;border-radius:50%;width:7px;height:7px;background-color:${c};"></span>`,
          };
        });
        this._applyTipTheme();
        this.tip.innerHTML = this.opt.tooltip.formatter(params);
        this._positionTip(xAt(activeIdx), this.hoverPos.y, w, h);
      } else {
        this.tip.style.display = 'none';
      }
    }
  }

  window.WpalChart = {
    init(container) {
      return new ChartInstance(container);
    },
  };
})();
