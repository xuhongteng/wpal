// Wpal 声明式主题与布局注册中心：
// 将皮肤配色、图表形态与布局模式解耦为可扩展配置对象，便于后续以插件/外部 JSON 形式扩展自定义皮肤。
(function (global) {
  'use strict';

  var SKIN_KEY = 'wpal-skin';
  var LAYOUT_KEY = 'wpal-layout';

  // 内置五套大屏视觉皮肤（Palette + Hero/Widget 渲染标识）
  var skins = {
    'cyber-fluid': {
      id: 'cyber-fluid',
      nameKey: 'skin.cyber_fluid',
      heroTitleKey: 'hero.title.cyber_fluid',
      mode: 'dark',
      chartMode: 'area',
      swatch: ['#38bdf8', '#2dd4bf', '#0b0d10'],
      colors: {
        // 克制取向：中性近黑底上只保留两个冷色数据色，暖色一律留给"需要注意"的语义
        primary: '#38bdf8',
        secondary: '#2dd4bf',
        tertiary: '#818cf8',
        accent: '#f59e0b',
        warn: '#f59e0b',
        danger: '#f87171',
        text: '#e6edf3',
        muted: '#8b98a5',
        grid: 'rgba(255, 255, 255, 0.06)',
        tooltipBg: 'rgba(13, 16, 20, 0.96)',
        tooltipBorder: 'rgba(255, 255, 255, 0.12)',
        cpu: '#38bdf8',
        cpuUser: '#38bdf8',
        cpuSys: '#2dd4bf',
        iowait: '#f59e0b',
        steal: '#f87171',
        mem: '#2dd4bf',
        swap: '#f59e0b',
        diskRead: '#818cf8',
        diskWrite: '#f59e0b',
        netRx: '#38bdf8',
        netTx: '#2dd4bf',
        pointer: 'rgba(255, 255, 255, 0.35)',
        dotBg: '#0b0d10'
      }
    },
    'holo-orbit': {
      id: 'holo-orbit',
      nameKey: 'skin.holo_orbit',
      heroTitleKey: 'hero.title.holo_orbit',
      mode: 'dark',
      chartMode: 'area',
      swatch: ['#a78bfa', '#38bdf8', '#0b0a12'],
      colors: {
        // 克制取向：保留紫色身份但压低饱和度，网格与边框不再带色相
        primary: '#a78bfa',
        secondary: '#38bdf8',
        tertiary: '#f472b6',
        accent: '#f59e0b',
        warn: '#f59e0b',
        danger: '#fb7185',
        text: '#ece9f5',
        muted: '#9a93b0',
        grid: 'rgba(255, 255, 255, 0.06)',
        tooltipBg: 'rgba(17, 15, 26, 0.96)',
        tooltipBorder: 'rgba(255, 255, 255, 0.12)',
        cpu: '#38bdf8',
        cpuUser: '#38bdf8',
        cpuSys: '#a78bfa',
        iowait: '#f472b6',
        steal: '#fb7185',
        mem: '#a78bfa',
        swap: '#f472b6',
        diskRead: '#38bdf8',
        diskWrite: '#fb923c',
        netRx: '#38bdf8',
        netTx: '#c4b5fd',
        pointer: 'rgba(255, 255, 255, 0.35)',
        dotBg: '#0b0a12'
      }
    },
    'quantum': {
      id: 'quantum',
      nameKey: 'skin.quantum',
      heroTitleKey: 'hero.title.quantum',
      mode: 'dark',
      chartMode: 'area',
      swatch: ['#22d3ee', '#2dd4bf', '#080c0e'],
      colors: {
        // 克制取向：保留青绿身份，底色从深青海蓝收回到中性近黑
        primary: '#22d3ee',
        secondary: '#2dd4bf',
        tertiary: '#f59e0b',
        accent: '#f59e0b',
        warn: '#f59e0b',
        danger: '#f87171',
        text: '#e2f1f3',
        muted: '#7f9ea3',
        grid: 'rgba(255, 255, 255, 0.06)',
        tooltipBg: 'rgba(11, 17, 20, 0.96)',
        tooltipBorder: 'rgba(255, 255, 255, 0.12)',
        cpu: '#22d3ee',
        cpuUser: '#22d3ee',
        cpuSys: '#2dd4bf',
        iowait: '#f59e0b',
        steal: '#f87171',
        mem: '#2dd4bf',
        swap: '#f59e0b',
        diskRead: '#22d3ee',
        diskWrite: '#fb923c',
        netRx: '#2dd4bf',
        netTx: '#22d3ee',
        pointer: 'rgba(255, 255, 255, 0.35)',
        dotBg: '#080c0e'
      }
    },
    'kinetic-hud': {
      id: 'kinetic-hud',
      nameKey: 'skin.kinetic_hud',
      heroTitleKey: 'hero.title.kinetic_hud',
      mode: 'dark',
      chartMode: 'bars',
      swatch: ['#a3e635', '#facc15', '#070808'],
      colors: {
        // 克制取向：保留荧光绿身份与零圆角线框，但网格与提示框回到中性
        primary: '#a3e635',
        secondary: '#facc15',
        tertiary: '#4ade80',
        accent: '#facc15',
        warn: '#facc15',
        danger: '#ef4444',
        text: '#e9f0d8',
        muted: '#8a9a6b',
        grid: 'rgba(255, 255, 255, 0.06)',
        tooltipBg: 'rgba(12, 14, 12, 0.96)',
        tooltipBorder: 'rgba(255, 255, 255, 0.12)',
        cpu: '#a3e635',
        cpuUser: '#a3e635',
        cpuSys: '#4ade80',
        iowait: '#facc15',
        steal: '#ef4444',
        mem: '#a3e635',
        swap: '#facc15',
        diskRead: '#a3e635',
        diskWrite: '#facc15',
        netRx: '#a3e635',
        netTx: '#4ade80',
        pointer: 'rgba(255, 255, 255, 0.35)',
        dotBg: '#070808'
      }
    },
    'minimal': {
      id: 'minimal',
      nameKey: 'skin.minimal',
      heroTitleKey: 'hero.title.minimal',
      mode: 'dark',
      chartMode: 'area',
      swatch: ['#ededef', '#8a8a92', '#0a0a0b'],
      colors: {
        // 极致简约：全中性灰阶，数据色只有"白 / 灰"两级，暖色与红色只留给"需要注意"的语义
        primary: '#ededef',
        secondary: '#a1a1a8',
        tertiary: '#6b6b72',
        accent: '#f59e0b',
        warn: '#f59e0b',
        danger: '#f87171',
        text: '#ededef',
        muted: '#7c7c84',
        grid: 'rgba(255, 255, 255, 0.05)',
        tooltipBg: 'rgba(12, 12, 13, 0.96)',
        tooltipBorder: 'rgba(255, 255, 255, 0.10)',
        cpu: '#ededef',
        cpuUser: '#ededef',
        cpuSys: '#a1a1a8',
        iowait: '#f59e0b',
        steal: '#f87171',
        mem: '#ededef',
        swap: '#a1a1a8',
        diskRead: '#ededef',
        diskWrite: '#a1a1a8',
        netRx: '#ededef',
        netTx: '#a1a1a8',
        pointer: 'rgba(255, 255, 255, 0.35)',
        dotBg: '#0a0a0b'
      }
    }
  };

  // 内置两套布局：全景大屏驾驶舱（默认）与紧凑运维网格
  var layouts = {
    bigscreen: { id: 'bigscreen', nameKey: 'layout.bigscreen' },
    compact: { id: 'compact', nameKey: 'layout.compact' }
  };

  var listeners = [];
  var currentSkin = 'cyber-fluid';
  var currentLayout = 'bigscreen';

  function readStorage(key, fallback) {
    try {
      var v = global.localStorage.getItem(key);
      return v || fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeStorage(key, val) {
    try {
      global.localStorage.setItem(key, val);
    } catch (_) {
      // 无痕模式或禁用存储时忽略持久化失败，保持内存状态生效
    }
  }

  function emit() {
    var payload = {
      skin: currentSkin,
      layout: currentLayout,
      colors: api.getColors(),
      skinSpec: api.getSkin()
    };
    listeners.forEach(function (fn) {
      try { fn(payload); } catch (_) {}
    });
  }

  function applyDom() {
    var root = document.documentElement;
    var spec = skins[currentSkin] || skins['cyber-fluid'];
    root.setAttribute('data-skin', spec.id);
    root.setAttribute('data-theme', spec.mode || 'dark');
    root.setAttribute('data-layout', currentLayout);
  }

  // 启动即按本地缓存恢复，若命中旧版废弃键值则自动回退到默认风格
  var savedSkin = readStorage(SKIN_KEY, 'cyber-fluid');
  if (skins[savedSkin]) currentSkin = savedSkin;
  var savedLayout = readStorage(LAYOUT_KEY, 'bigscreen');
  if (layouts[savedLayout]) currentLayout = savedLayout;
  applyDom();

  var api = {
    get skin() { return currentSkin; },
    get layout() { return currentLayout; },

    listSkins: function () {
      return Object.keys(skins).map(function (k) { return skins[k]; });
    },

    listLayouts: function () {
      return Object.keys(layouts).map(function (k) { return layouts[k]; });
    },

    getSkin: function (id) {
      return skins[id || currentSkin] || skins['cyber-fluid'];
    },

    getColors: function () {
      return api.getSkin().colors;
    },

    isDark: function () {
      return api.getSkin().mode !== 'light';
    },

    registerSkin: function (id, spec) {
      if (!id || !spec || !spec.colors) return;
      skins[id] = Object.assign({ id: id, mode: 'dark', chartMode: 'area' }, spec);
      if (currentSkin === id) {
        applyDom();
        emit();
      }
    },

    registerLayout: function (id, spec) {
      if (!id || !spec) return;
      layouts[id] = Object.assign({ id: id }, spec);
    },

    applySkin: function (id) {
      if (!skins[id] || currentSkin === id) return;
      currentSkin = id;
      writeStorage(SKIN_KEY, id);
      applyDom();
      emit();
    },

    applyLayout: function (id) {
      if (!layouts[id] || currentLayout === id) return;
      currentLayout = id;
      writeStorage(LAYOUT_KEY, id);
      applyDom();
      emit();
    },

    onChange: function (fn) {
      if (typeof fn === 'function') listeners.push(fn);
    }
  };

  global.WpalTheme = api;
})(window);
