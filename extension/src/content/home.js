/* 极简首页：接管 www.bilibili.com/ ，只留搜索、时钟和几个入口 */
(() => {
  const BMM = globalThis.BMM;

  const LINK_DEFS = BMM.HOME_LINK_DEFS;

  const BYPASS_KEY = 'bmm.homeBypassUntil';
  const BYPASS_MS = 10 * 60 * 1000;
  /* 折叠状态放 localStorage：不触发 chrome.storage 变更，首页不会因此整块重挂载 */
  const COLLAPSE_KEY = 'bmm.watchCollapsed';

  const readCollapsed = () => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === '1';
    } catch (e) {
      return false;
    }
  };

  const writeCollapsed = (v) => {
    try {
      localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0');
    } catch (e) {
      /* ignore */
    }
  };

  const readBypass = () => {
    try {
      return Number(sessionStorage.getItem(BYPASS_KEY) || 0) > Date.now();
    } catch (e) {
      return false;
    }
  };

  const setBypass = () => {
    try {
      sessionStorage.setItem(BYPASS_KEY, String(Date.now() + BYPASS_MS));
    } catch (e) {
      /* ignore */
    }
  };

  const greeting = (hour) => {
    if (hour < 5) return '夜猫子，早点睡';
    if (hour < 9) return '早上好';
    if (hour < 12) return '上午好';
    if (hour < 14) return '中午好';
    if (hour < 18) return '下午好';
    if (hour < 23) return '晚上好';
    return '夜深了';
  };

  const pad = (n) => String(n).padStart(2, '0');

  const fmtDuration = (s) => {
    s = Number(s) || 0;
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
  };

  /* 标题原样显示（保留【】等装饰括号）；卡片窄，只把连续空白压成一个空格 */
  const tidyTitle = (raw) => String(raw || '').replace(/\s+/g, ' ').trim();

  const clearBypass = () => {
    try {
      sessionStorage.removeItem(BYPASS_KEY);
    } catch (e) {
      /* ignore */
    }
  };

  /* 临时看原首页时，给一个随时能回到极简首页的入口 */
  const mountBypassExit = () => {
    let destroyed = false;
    let btn = null;
    const observer = new MutationObserver(() => render());

    const render = () => {
      if (destroyed || !document.body) return;
      if (document.getElementById('bmm-bypass-exit')) return;
      btn = BMM.el(
        'button',
        {
          id: 'bmm-bypass-exit',
          class: 'bmm-bypass-exit',
          title: '回到极简首页（临时查看原首页还剩不到 10 分钟）',
          onclick: () => {
            clearBypass();
            location.reload();
          }
        },
        '回到极简首页'
      );
      document.body.appendChild(btn);
    };

    if (document.body) render();
    else observer.observe(document.documentElement, { childList: true, subtree: true });

    return {
      destroy() {
        destroyed = true;
        observer.disconnect();
        if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
        const stray = document.getElementById('bmm-bypass-exit');
        if (stray) stray.remove();
      }
    };
  };

  BMM.mountHome = (settings) => {
    if (!settings.home.enabled) return { destroy() {} };
    if (readBypass()) return mountBypassExit();

    const html = document.documentElement;
    html.classList.add('bmm-home');

    let destroyed = false;
    let root = null;
    let clockTimer = null;
    let themeMode = (settings.ui && settings.ui.theme) || 'auto';
    const waitObserver = new MutationObserver(() => {
      if (root) return;
      tryMount();
    });

    const buildLinks = () => {
      const items = [];
      const enabled = settings.home.quickLinks || [];
      for (const key of enabled) {
        const def = LINK_DEFS[key];
        if (def) items.push(BMM.el('a', { class: 'bmm-link', href: def.url }, def.label));
      }
      for (const extra of settings.home.extraLinks || []) {
        if (extra && extra.label && extra.url) {
          items.push(BMM.el('a', { class: 'bmm-link', href: extra.url }, extra.label));
        }
      }
      return items;
    };

    const buildWatch = () => {
      const max = BMM.WATCHLIST_MAX || 9;
      const list = ((settings.home && settings.home.watchlist) || []).slice(0, max);
      /* 控件行只留「箭头 + 在看视频」，居中；条目数与管理入口在设置页里 */
      const head = () =>
        BMM.el(
          'div',
          { class: 'bmm-watch-head' },
          BMM.el(
            'button',
            {
              class: 'bmm-watch-toggle',
              type: 'button',
              title: readCollapsed() ? '展开在看视频' : '收起在看视频',
              onclick: (ev) => {
                const btn = ev.currentTarget;
                const box = btn.closest('.bmm-watch');
                if (!box) return;
                const next = !box.classList.contains('is-collapsed');
                box.classList.toggle('is-collapsed', next);
                btn.title = next ? '展开在看视频' : '收起在看视频';
                writeCollapsed(next);
              }
            },
            BMM.el('span', { class: 'bmm-watch-chev' }),
            BMM.el('span', { class: 'bmm-watch-label' }, '在看视频')
          )
        );

      /* 没有条目时也给个入口：否则功能完全不可见，会被当成“没实现” */
      if (!list.length) {
        return BMM.el(
          'div',
          { class: 'bmm-watch bmm-watch-empty' },
          BMM.el(
            'button',
            { class: 'bmm-watch-add', onclick: () => BMM.send({ type: 'open:options' }) },
            `＋ 添加在看视频（最多 ${max} 个）`
          )
        );
      }

      const grid = BMM.el('div', { class: 'bmm-watch-grid' });
      const missing = [];
      /* 列数：1 个单列、2-4 个两列、5-9 个三列 —— 这样 9 个正好 3×3，不会出现 8+1 的独孤行 */
      const cols = list.length <= 1 ? 1 : list.length <= 4 ? 2 : 3;
      for (const item of list) {
        const pic = BMM.httpsify ? BMM.httpsify(item.pic) : item.pic || '';
        if (!pic) missing.push(item);
        const card = BMM.el(
          'a',
          {
            class: 'bmm-watch-card',
            href: `https://www.bilibili.com/video/${item.bvid}/`,
            title: [item.title, item.up].filter(Boolean).join('\n')
          },
          BMM.el(
            'div',
            { class: 'bmm-watch-thumb', 'data-thumb': item.bvid },
            pic
              ? BMM.el('img', { src: pic, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })
              : BMM.el('span', { class: 'bmm-watch-nopic' }, '加载中'),
            item.duration
              ? BMM.el('span', { class: 'bmm-watch-duration' }, fmtDuration(item.duration))
              : null
          ),
          /* 封面 + 文字两层：标题两行截断，UP 主另起一行小字（原来只能 hover 才看得到） */
          BMM.el(
            'div',
            { class: 'bmm-watch-text' },
            BMM.el('div', { class: 'bmm-watch-title' }, tidyTitle(item.title) || item.bvid),
            item.up ? BMM.el('div', { class: 'bmm-watch-meta' }, item.up) : null
          )
        );
        grid.appendChild(card);
      }
      const wrap = BMM.el(
        'div',
        { class: 'bmm-watch' + (readCollapsed() ? ' is-collapsed' : '') },
        /* 网格在上、控件行在下：控件钉在底部不动，展开时卡片往上长 */
        grid,
        head()
      );
      wrap.style.setProperty('--bmm-watch-cols', String(cols));

      /* 封面缺失的条目异步补全（不阻塞首屏） */
      if (missing.length) {
        (async () => {
          for (const item of missing) {
            if (destroyed) return;
            const meta = await BMM.api.meta(item.bvid);
            if (destroyed || !meta || !meta.pic) continue;
            item.pic = meta.pic;
            const thumb = document.querySelector(`#bmm-home-root [data-thumb="${item.bvid}"]`);
            if (!thumb || thumb.querySelector('img')) continue;
            thumb.insertBefore(
              BMM.el('img', { src: meta.pic, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }),
              thumb.firstChild
            );
            const nopic = thumb.querySelector('.bmm-watch-nopic');
            if (nopic) nopic.remove();
          }
        })();
      }
      return wrap;
    };

    const render = () => {
      const now = new Date();
      const clock = BMM.el('div', { class: 'bmm-clock', id: 'bmm-clock' }, `${pad(now.getHours())}:${pad(now.getMinutes())}`);
      const sub = BMM.el(
        'div',
        { class: 'bmm-sub', id: 'bmm-sub' },
        `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 周${'日一二三四五六'[now.getDay()]} · ${greeting(now.getHours())}`
      );

      const input = BMM.el('input', {
        class: 'bmm-input',
        id: 'bmm-search-input',
        type: 'text',
        placeholder: '搜索 B 站，或粘贴 BV 号直达',
        autocomplete: 'off',
        spellcheck: 'false'
      });

      const form = BMM.el(
        'form',
        {
          class: 'bmm-search',
          onsubmit: (ev) => {
            ev.preventDefault();
            const value = input.value.trim();
            if (!value) return;
            const bv = value.match(/BV[0-9A-Za-z]{10}/);
            if (bv) location.href = `https://www.bilibili.com/video/${bv[0]}/`;
            else location.href = `https://search.bilibili.com/all?keyword=${encodeURIComponent(value)}`;
          }
        },
        input,
        BMM.el('button', { class: 'bmm-search-btn', type: 'submit' }, '搜索')
      );

      const statBar = BMM.el('div', { class: 'bmm-stats', id: 'bmm-stats' }, settings.home.showStats ? '正在读取今日统计…' : '');

      const themeBtn = BMM.el(
        'button',
        {
          class: 'bmm-ghost bmm-theme',
          title: `外观：${BMM.THEME_LABEL[themeMode]}（点击切换）`,
          onclick: async () => {
            themeMode = BMM.nextTheme(themeMode);
            BMM.applyTheme(themeMode);
            themeBtn.textContent = BMM.THEME_LABEL[themeMode];
            themeBtn.title = `外观：${BMM.THEME_LABEL[themeMode]}（点击切换）`;
            await BMM.patchSettings({ ui: { theme: themeMode } });
          }
        },
        BMM.THEME_LABEL[themeMode]
      );

      /* 在看视频：有内容时作为独立区块放在下方；空列表时把入口按钮塞进主区，避免被 flex:1 推到底部孤单的一个。
         设置里关掉（showWatchlist === false）时整块不渲染，也不去请求封面 */
      const showWatch = settings.home.showWatchlist !== false;
      const watchEl = showWatch ? buildWatch() : null;
      const isEmptyEntry = !!(watchEl && watchEl.classList.contains('bmm-watch-empty'));

      root = BMM.el(
        'div',
        {
          id: 'bmm-home-root',
          class: 'bmm-home'
        },
        BMM.el(
          'div',
          { class: 'bmm-home-head' },
          BMM.el('div', { class: 'bmm-brand' }, 'bilibili', BMM.el('span', { class: 'bmm-brand-sub' }, '极简模式')),
          BMM.el(
            'div',
            { class: 'bmm-head-actions' },
            themeBtn,
            BMM.el(
              'button',
              {
                class: 'bmm-ghost',
                title: '临时查看原首页（10 分钟）',
                onclick: () => {
                  setBypass();
                  location.reload();
                }
              },
              '原首页'
            ),
            BMM.el(
              'button',
              { class: 'bmm-ghost', title: '设置', onclick: () => BMM.send({ type: 'open:options' }) },
              '设置'
            )
          )
        ),
        BMM.el(
          'div',
          { class: 'bmm-home-main' },
          settings.home.showClock ? clock : null,
          settings.home.showClock ? sub : null,
          form,
          BMM.el('nav', { class: 'bmm-links' }, buildLinks()),
          isEmptyEntry ? watchEl : null
        ),
        isEmptyEntry ? null : watchEl,
        BMM.el(
          'div',
          { class: 'bmm-home-foot' },
          statBar,
          BMM.el('span', { class: 'bmm-ver', title: '当前运行的扩展版本' }, `v${BMM.VERSION}`)
        )
      );

      html.classList.add('bmm-home');
      document.body.insertBefore(root, document.body.firstChild);

      if (settings.home.showClock) {
        clockTimer = setInterval(() => {
          if (destroyed) return;
          const t = new Date();
          const clockEl = document.getElementById('bmm-clock');
          const subEl = document.getElementById('bmm-sub');
          if (clockEl) clockEl.textContent = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
          if (subEl) {
            subEl.textContent = `${t.getFullYear()} 年 ${t.getMonth() + 1} 月 ${t.getDate()} 日 周${'日一二三四五六'[t.getDay()]} · ${greeting(t.getHours())}`;
          }
        }, 10000);
      }

      if (settings.home.showStats) refreshStats();
      const focusInput = () => {
        const el = document.getElementById('bmm-search-input');
        if (el) el.focus();
      };
      const onKey = (ev) => {
        if (ev.key === '/' ) {
          ev.preventDefault();
          focusInput();
        }
      };
      window.addEventListener('keydown', onKey);
      root._bmmKeyHandler = onKey;
      focusInput();
    };

    const refreshStats = async () => {
      const res = await BMM.send({ type: 'stats:get' });
      const el = document.getElementById('bmm-stats');
      if (!el || !res || !res.ok) return;
      const s = res.stats || {};
      el.textContent = `今日拦截 ${s.intercepts || 0} 次 · 过滤推荐 ${s.hidden || 0} 条`;
    };

    const tryMount = () => {
      if (destroyed || root) return;
      if (!document.body) return;
      waitObserver.disconnect();
      render();
    };

    /* 页面被框架重渲染时兜底把我们的首页塞回去 */
    const bodyObserver = new MutationObserver(() => {
      if (destroyed || !root) return;
      if (!document.getElementById('bmm-home-root')) {
        if (document.body) document.body.insertBefore(root, document.body.firstChild);
      }
    });

    if (document.body) tryMount();
    else waitObserver.observe(document.documentElement, { childList: true, subtree: true });

    /* 兵家必争：万一 body 一直没出现，别把页面变成一片空白 */
    setTimeout(() => {
      if (!destroyed && !root) {
        waitObserver.disconnect();
        html.classList.remove('bmm-home');
      }
    }, 3000);

    bodyObserver.observe(document.documentElement, { childList: true, subtree: false });

    return {
      destroy() {
        destroyed = true;
        waitObserver.disconnect();
        bodyObserver.disconnect();
        clearInterval(clockTimer);
        if (root && root._bmmKeyHandler) window.removeEventListener('keydown', root._bmmKeyHandler);
        if (root && root.parentNode) root.parentNode.removeChild(root);
        html.classList.remove('bmm-home');
        root = null;
      }
    };
  };
})();
