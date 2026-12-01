// Wpal 声明式主题与布局注册中心：
// 将皮肤配色、图表形态与布局模式解耦为可扩展配置对象，便于后续以插件/外部 JSON 形式扩展自定义皮肤。
(function (global) {
  'use strict';

  var SKIN_KEY = 'wpal-skin';
  var LAYOUT_KEY = 'wpal-layout';

  // 内置四套科幻大屏视觉皮肤（Palette + Hero/Widget 渲染标识）
  var skins = {
    'cyber-fluid': {
      id: 'cyber-fluid',
      nameKey: 'skin.cyber_fluid',
      heroTitleKey: 'hero.title.cyber_fluid',
      mode: 'dark',
      chartMode: 'area',
      swatch: ['#00f0ff', '#00e5a8', '#071b26'],
      colors: {
        primary: '#00f0ff',
        secondary: '#00e5a8',
        tertiary: '#38bdf8',
        accent: '#f59e0b',
        warn: '#fb923c',
        danger: '#ff4d6d',
        text: '#dcf6ff',
        muted: '#6aa4b8',
        grid: 'rgba(0, 240, 255, 0.11)',
        tooltipBg: 'rgba(5, 19, 29, 0.94)',
        tooltipBorder: 'rgba(0, 240, 255, 0.42)',
        cpu: '#00f0ff',
        cpuUser: '#00f0ff',
        cpuSys: '#00e5a8',
        iowait: '#f59e0b',
        steal: '#ff4d6d',
        mem: '#00e5a8',
        swap: '#fb923c',
        diskRead: '#38bdf8',
        diskWrite: '#f59e0b',
        netRx: '#00f0ff',
        netTx: '#00e5a8',
        pointer: 'rgba(0, 240, 255, 0.48)',
        dotBg: '#04121b'
      }
    },
    'holo-orbit': {
      id: 'holo-orbit',
      nameKey: 'skin.holo_orbit',
      heroTitleKey: 'hero.title.holo_orbit',
      mode: 'dark',
      chartMode: 'area',
      swatch: ['#a855f7', '#38bdf8', '#f472b6'],
      colors: {
        primary: '#a855f7',
        secondary: '#38bdf8',
        tertiary: '#f472b6',
        accent: '#f472b6',
        warn: '#fbbf24',
        danger: '#fb7185',
        text: '#f1ebff',
        muted: '#9b8ec4',
        grid: 'rgba(168, 85, 247, 0.14)',
        tooltipBg: 'rgba(17, 11, 36, 0.94)',
        tooltipBorder: 'rgba(168, 85, 247, 0.48)',
        cpu: '#38bdf8',
        cpuUser: '#38bdf8',
        cpuSys: '#a855f7',
        iowait: '#f472b6',
        steal: '#fb7185',
        mem: '#a855f7',
        swap: '#f472b6',
        diskRead: '#38bdf8',
        diskWrite: '#f472b6',
        netRx: '#22d3ee',
        netTx: '#c084fc',
        pointer: 'rgba(168, 85, 247, 0.50)',
        dotBg: '#0c071b'
      }
    },
    'quantum': {
      id: 'quantum',
      nameKey: 'skin.quantum',
      heroTitleKey: 'hero.title.quantum',
      mode: 'dark',
      chartMode: 'area',
      swatch: ['#22d3ee', '#2dd4bf', '#f59e0b'],
      colors: {
        primary: '#22d3ee',
        secondary: '#2dd4bf',
        tertiary: '#f59e0b',
        accent: '#f59e0b',
        warn: '#f59e0b',
        danger: '#f87171',
        text: '#e0fbfc',
        muted: '#6eb4bd',
        grid: 'rgba(34, 211, 238, 0.11)',
        tooltipBg: 'rgba(4, 24, 34, 0.94)',
        tooltipBorder: 'rgba(45, 212, 191, 0.45)',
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
        netTx: '#f59e0b',
        pointer: 'rgba(34, 211, 238, 0.48)',
        dotBg: '#03151e'
      }
    },
    'kinetic-hud': {
      id: 'kinetic-hud',
      nameKey: 'skin.kinetic_hud',
      heroTitleKey: 'hero.title.kinetic_hud',
      mode: 'dark',
      chartMode: 'bars',
      swatch: ['#84cc16', '#facc15', '#060809'],
      colors: {
        primary: '#84cc16',
        secondary: '#facc15',
        tertiary: '#22c55e',
        accent: '#facc15',
        warn: '#facc15',
        danger: '#ef4444',
        text: '#ecfccb',
        muted: '#7a9456',
        grid: 'rgba(132, 204, 22, 0.12)',
        tooltipBg: 'rgba(7, 10, 8, 0.96)',
        tooltipBorder: 'rgba(132, 204, 22, 0.50)',
        cpu: '#84cc16',
        cpuUser: '#84cc16',
        cpuSys: '#22c55e',
        iowait: '#facc15',
        steal: '#ef4444',
        mem: '#a3e635',
        swap: '#facc15',
        diskRead: '#84cc16',
        diskWrite: '#facc15',
        netRx: '#a3e635',
        netTx: '#facc15',
        pointer: 'rgba(250, 204, 21, 0.50)',
        dotBg: '#060809'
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
