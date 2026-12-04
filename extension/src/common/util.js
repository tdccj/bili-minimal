/* 通用小工具（内容脚本 / 选项页 / Service Worker 共用） */
(() => {
  const BMM = (globalThis.BMM = globalThis.BMM || {});
  /* 版本号唯一来源是 manifest，避免手写漂移 */
  try {
    BMM.VERSION = chrome.runtime.getManifest().version;
  } catch (e) {
    BMM.VERSION = '0.0.0';
  }
  BMM.DEBUG = false;

  /* ---------------- 外观（跟随系统 / 浅色 / 深色） ---------------- */
  BMM.THEME_MODES = ['auto', 'light', 'dark'];
  BMM.THEME_LABEL = { auto: '跟随系统', light: '浅色', dark: '深色' };

  BMM.resolveTheme = (mode) => {
    if (mode === 'light' || mode === 'dark') return mode;
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch (e) {
      return 'dark';
    }
  };

  /* 把解析后的主题写到 html[data-bmm-theme]，样式只需两套变量 */
  BMM.applyTheme = (mode, doc) => {
    const html = (doc || document).documentElement;
    const wanted = BMM.THEME_MODES.includes(mode) ? mode : 'auto';
    const resolved = BMM.resolveTheme(wanted);
    html.dataset.bmmTheme = resolved;
    html.dataset.bmmThemeMode = wanted;
    return resolved;
  };

  BMM.nextTheme = (mode) => {
    const idx = BMM.THEME_MODES.indexOf(mode);
    return BMM.THEME_MODES[(idx + 1) % BMM.THEME_MODES.length];
  };

  /* 系统主题变化时回调（仅当扩展处于「跟随系统」时需要） */
  BMM.watchSystemTheme = (onChange) => {
    try {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      const handler = () => onChange(mq.matches ? 'light' : 'dark');
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    } catch (e) {
      return () => {};
    }
  };

  /* B 站接口的 pic 有时是 http://，在扩展页 / https 页面会被当作混合内容拦截，统一升到 https */
  BMM.httpsify = (url) => String(url || '').replace(/^http:\/\//i, 'https://');

  BMM.log = (...args) => {
    if (BMM.DEBUG) console.log('[BiliMinimal]', ...args);
  };

  /* 创建 DOM 元素：BMM.el('div', {class:'x', text:'hi'}, child, 'text') */
  BMM.el = (tag, attrs, ...children) => {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const val = attrs[key];
        if (val === undefined || val === null || val === false) continue;
        if (key === 'class') node.className = val;
        else if (key === 'text') node.textContent = val;
        else if (key === 'style' && typeof val === 'object') Object.assign(node.style, val);
        else if (key.startsWith('on') && typeof val === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else node.setAttribute(key, val === true ? '' : String(val));
      }
    }
    for (const child of children.flat(3)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  };

  /* 从 URL / 字符串中提取视频号 */
  BMM.bvidOf = (url) => {
    const str = String(url || '');
    const bv = str.match(/BV[0-9A-Za-z]{10}/);
    if (bv) return bv[0];
    const av = str.match(/\/video\/av(\d+)/);
    return av ? 'av' + av[1] : null;
  };

  /* 页面类型：home / video / other */
  BMM.detectPage = (loc) => {
    const path = loc.pathname || '/';
    if (path === '/' || path === '/index.html') return 'home';
    if (/^\/video\/(BV[0-9A-Za-z]{10}|av\d+)/.test(path)) return 'video';
    return 'other';
  };

  BMM.clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

  BMM.todayKey = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  BMM.debounce = (fn, ms = 200) => {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  };

  BMM.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------------- AI 总结：分块（内容脚本切块、后台只负责单次调用） ----------------
   * 分块放在内容脚本做，是为了让每次消息往返都短：Firefox 的 MV3 事件页空闲 30 秒
   * 就会被卸载，一个几分钟不返回的 sendMessage 会被判成「后台没有响应」。
   */
  BMM.SUMMARY_CHUNK = 9000;
  BMM.SUMMARY_MAX_BLOCKS = 6;

  /* 在换行 / 时间标记处切块，避免把一句话截断 */
  BMM.chunkText = (text, size) => {
    const out = [];
    let rest = String(text || '');
    const limit = Math.max(1000, Number(size) || BMM.SUMMARY_CHUNK);
    while (rest.length > limit) {
      let cut = rest.lastIndexOf('\n[', limit);
      if (cut < limit * 0.5) cut = rest.lastIndexOf('\n', limit);
      if (cut < limit * 0.5) cut = rest.lastIndexOf('。', limit);
      if (cut < limit * 0.5) cut = limit;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out.filter(Boolean);
  };

  /* 块数超上限时等距取样（必保首块），返回覆盖率 */
  BMM.sampleChunks = (chunks, max) => {
    const limit = Math.max(1, Number(max) || BMM.SUMMARY_MAX_BLOCKS);
    if (chunks.length <= limit) return { chunks, covered: 1 };
    const step = (chunks.length - 1) / (limit - 1);
    const picked = [];
    for (let i = 0; i < limit; i++) picked.push(chunks[Math.round(i * step)]);
    return { chunks: picked, covered: limit / chunks.length };
  };

  /* 后台不可用时的典型错误：Firefox 事件页冷启动没醒、或扩展刚更新导致内容脚本上下文失效 */
  BMM.isConnError = (err) =>
    /Receiving end|context invalidated|message port closed|Could not establish connection/i.test(String(err || ''));

  /* 与 background 通信（内容脚本 / 选项页通用） */
  BMM.send = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(res === undefined ? { ok: false, error: 'no response' } : res);
        });
      } catch (err) {
        resolve({ ok: false, error: String((err && err.message) || err) });
      }
    });

  /* 带重试的 send：只对「连不上后台」重试，业务错误（含 AI 报错）原样返回 */
  BMM.sendRetry = async (msg, tries = 3) => {
    let res = null;
    for (let i = 0; i < Math.max(1, tries); i++) {
      res = await BMM.send(msg);
      if (!(res && res.ok === false && BMM.isConnError(res.error))) return res;
      await BMM.sleep(400 * (i + 1));
    }
    return res;
  };

  BMM.learnedTids = {};

  BMM.loadLearnedTids = async () => {
    try {
      const got = await chrome.storage.local.get('learnedTids');
      BMM.learnedTids = got.learnedTids || {};
    } catch (e) {
      BMM.learnedTids = {};
    }
    return BMM.learnedTids;
  };

  /* 运行时学习：把接口返回的 tid→tname 落盘，补齐静态表没有的分区 */
  let learnQueue = {};
  let learnTimer = null;
  BMM.learnTids = (map) => {
    if (!map) return;
    let dirty = false;
    for (const key of Object.keys(map)) {
      const tid = Number(key);
      const name = map[key];
      if (!tid || !name) continue;
      if (BMM.learnedTids[tid] === name) continue;
      learnQueue[tid] = name;
      BMM.learnedTids[tid] = name;
      dirty = true;
    }
    if (!dirty) return;
    clearTimeout(learnTimer);
    learnTimer = setTimeout(async () => {
      const patch = { ...BMM.learnedTids, ...learnQueue };
      learnQueue = {};
      try {
        await chrome.storage.local.set({ learnedTids: patch });
      } catch (e) {
        /* ignore */
      }
    }, 3000);
  };
})();
