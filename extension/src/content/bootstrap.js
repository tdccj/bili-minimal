/* 入口：按页面类型挂载对应模块，并处理 B 站站内的无刷新跳转 */
(() => {
  const BMM = globalThis.BMM;
  let settings = null;
  let mounted = null;
  let currentPage = null;
  let lastUrl = location.href;
  let unwatchSystemTheme = null;

  const teardown = () => {
    if (mounted && typeof mounted.destroy === 'function') {
      try {
        mounted.destroy();
      } catch (err) {
        BMM.log('teardown', err);
      }
    }
    mounted = null;
  };

  const applyTheme = () => {
    BMM.applyTheme((settings && settings.ui && settings.ui.theme) || 'auto');
  };

  const route = (force) => {
    const page = BMM.detectPage(location);
    if (!force && page === currentPage) return;
    teardown();
    currentPage = page;
    if (!settings) return;
    try {
      if (page === 'home' && BMM.mountHome) mounted = BMM.mountHome(settings);
      else if (page === 'video' && BMM.mountVideo) mounted = BMM.mountVideo(settings);
    } catch (err) {
      BMM.log('mount 失败', err);
    }
  };

  /* 只有 ui.theme 变了就别重挂载，省得视频页白重算一遍 */
  const onlyThemeChanged = (prev, next) => {
    if (!prev || !next) return false;
    const strip = (obj) => JSON.stringify({ ...obj, ui: undefined });
    return strip(prev) === strip(next) && (prev.ui || {}).theme !== (next.ui || {}).theme;
  };

  (async () => {
    try {
      await BMM.loadLearnedTids();
      settings = await BMM.loadSettings();
    } catch (err) {
      BMM.log('初始化失败', err);
      return;
    }
    applyTheme();
    route(true);

    unwatchSystemTheme = BMM.watchSystemTheme(() => {
      if (((settings && settings.ui && settings.ui.theme) || 'auto') === 'auto') applyTheme();
    });

    /* B 站连播 / 站内跳转不会重新加载文档，这里轮询 URL */
    setInterval(() => {
      if (location.href === lastUrl) return;
      lastUrl = location.href;
      route(false);
    }, 400);

    BMM.onSettingsChange(async () => {
      const prev = settings;
      settings = await BMM.loadSettings();
      applyTheme();
      if (onlyThemeChanged(prev, settings)) return;
      route(true);
    });

    window.addEventListener('pagehide', () => {
      if (unwatchSystemTheme) unwatchSystemTheme();
    });

    if (chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg && msg.type === 'bmm:refresh') route(true);
      });
    }
  })();
})();