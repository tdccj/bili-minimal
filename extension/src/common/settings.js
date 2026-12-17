/* 设置读写（chrome.storage.local），内容脚本 / 选项页 / background 共用 */
(() => {
  const BMM = (globalThis.BMM = globalThis.BMM || {});

  BMM.HOME_LINK_DEFS = {
    dynamic: { label: '动态', url: 'https://t.bilibili.com/' },
    toview: { label: '稍后再看', url: 'https://www.bilibili.com/watchlater/#/list' },
    history: { label: '观看历史', url: 'https://www.bilibili.com/account/history' },
    popular: { label: '热门', url: 'https://www.bilibili.com/v/popular/all' },
    rank: { label: '排行榜', url: 'https://www.bilibili.com/v/popular/rank/all' },
    space: { label: '我的空间', url: 'https://space.bilibili.com/' },
    message: { label: '消息', url: 'https://message.bilibili.com/' },
    search: { label: '搜索', url: 'https://search.bilibili.com/' },
    anime: { label: '追番', url: 'https://www.bilibili.com/anime/' },
    cinema: { label: '放映厅', url: 'https://www.bilibili.com/cinema/' }
  };

  BMM.SCHEMA_VERSION = 2;
  /* 首页「在看视频」最多放几个 */
  BMM.WATCHLIST_MAX = 9;

  BMM.DEFAULTS = {
    version: 1,
    schemaVersion: BMM.SCHEMA_VERSION,
    home: {
      enabled: true,
      showClock: true,
      showStats: true,
      /* 看视频组件总开关：关掉后首页不渲染这块，也不去拉封面/标题 */
      showWatchlist: true,
      quickLinks: ['dynamic', 'toview', 'history', 'popular', 'rank', 'space'],
      extraLinks: [],
      watchlist: []
    },
    rec: {
      enabled: true,
      mode: 'hybrid', // local（仅本地规则）| ai（仅 AI）| hybrid（本地预筛 + AI 复判）
      threshold: 60,
      hideMode: 'remove', // remove（直接移除）| dim（淡化保留，点一下可看）
      hideSpecialCards: false, // 直播 / 活动 / 广告卡（默认不隐藏，1.1.2 起改为关）
      showScore: false,
      aiMax: 20
    },
    block: {
      enabled: true,
      tnames: [],
      keywords: [],
      whitelist: [],
      fields: { title: true, tags: true, upname: false, desc: false },
      autoBack: 0, // 秒；0 = 不自动返回
      allowPass: true,
      /* 拦截页是否提供「暂停拦截」（半小时 / 今天） */
      allowPause: true,
      /* 临时暂停拦截：{ mode: 'hour' | 'today', at, until }；null = 未暂停。
       * 到 until 自动失效，不做定时器：正在看的页面不会因为到点而被突然拦下。 */
      pause: null,
      alsoFilterRec: true
    },
    ai: {
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      timeoutMs: 20000,
      temperature: 0
    },
    /* 拦截页 / 视频页的「AI 总结」：默认关；开启后仍默认需手动点开，除非再开「一天内自动总结」 */
    summary: {
      enabled: false,
      /* 发布未满 24 小时的视频：进页后自动打开总结页（会取字幕并调用 AI） */
      autoWithinDay: false
    }
  };

  BMM.clone = (obj) => JSON.parse(JSON.stringify(obj));

  BMM.merge = (base, patch) => {
    const out = BMM.clone(base);
    const walk = (target, src) => {
      for (const key of Object.keys(src || {})) {
        const val = src[key];
        if (val === undefined) continue;
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          const cur = target[key];
          if (cur && typeof cur === 'object' && !Array.isArray(cur)) walk(cur, val);
          else target[key] = BMM.clone(val);
        } else {
          target[key] = Array.isArray(val) ? BMM.clone(val) : val;
        }
      }
    };
    walk(out, patch);
    return out;
  };

  BMM.loadSettings = async () => {
    let stored = null;
    try {
      const got = await chrome.storage.local.get('settings');
      stored = got.settings || null;
    } catch (e) {
      stored = null;
    }
    const merged = BMM.merge(BMM.DEFAULTS, stored || {});

    /* 设置结构迁移（只跑一次）：
     * schema 1 → 2：老版本把「隐藏直播/活动/广告卡」默认设成 true，这里统一关掉一次 */
    const storedSchema = (stored && stored.schemaVersion) || 1;
    if (stored && storedSchema < BMM.SCHEMA_VERSION) {
      merged.rec.hideSpecialCards = false;
      merged.schemaVersion = BMM.SCHEMA_VERSION;
      try {
        await chrome.storage.local.set({ settings: merged });
      } catch (e) {
        /* ignore */
      }
    }
    return merged;
  };

  /* 局部更新：patch 为深层合并对象 */
  BMM.patchSettings = async (patch) => {
    const cur = await BMM.loadSettings();
    const next = BMM.merge(cur, patch);
    await chrome.storage.local.set({ settings: next });
    return next;
  };

  BMM.saveSettings = async (settings) => {
    const next = BMM.merge(BMM.DEFAULTS, settings);
    await chrome.storage.local.set({ settings: next });
    return next;
  };

  /* ---------------- 拦截的临时暂停 ----------------
   * 记录放在 settings.block.pause（chrome.storage.local），所以跨标签页、跨页面类型共享，
   * 由 bootstrap 的 onSettingsChange 自动重新判定；到 until 自然失效即可，不需要定时器。
   */
  BMM.PAUSE_MODES = {
    hour: { label: '30 分钟' },
    today: { label: '今天' }
  };

  /* 「今天」= 到本地时间 24:00，不是固定 24 小时 */
  BMM.pauseUntilOf = (mode, now = Date.now()) => {
    if (mode === 'today') {
      const d = new Date(now);
      d.setHours(24, 0, 0, 0);
      return d.getTime();
    }
    return now + 30 * 60 * 1000;
  };

  /* 有效的暂停记录；没暂停或已过期都返回 null */
  BMM.blockPauseState = (settings, now = Date.now()) => {
    const pause = settings && settings.block && settings.block.pause;
    const until = Number(pause && pause.until) || 0;
    if (!until || until <= now) return null;
    return { mode: pause.mode === 'today' ? 'today' : 'hour', at: Number(pause.at) || 0, until };
  };

  BMM.blockPaused = (settings, now = Date.now()) => !!BMM.blockPauseState(settings, now);

  /* 暂停拦截：mode = 'hour'（半小时）| 'today'（到今天 24:00） */
  BMM.pauseBlock = async (mode) => {
    const now = Date.now();
    return BMM.patchSettings({
      block: {
        pause: {
          mode: mode === 'today' ? 'today' : 'hour',
          at: now,
          until: BMM.pauseUntilOf(mode, now)
        }
      }
    });
  };

  /* 提前恢复拦截 */
  BMM.resumeBlock = async () => BMM.patchSettings({ block: { pause: null } });

  /* 到期时间的短文案：今天 21:40 / 明天 00:00 / 12月3日 08:00 */
  BMM.fmtPauseUntil = (until) => {
    const d = new Date(Number(until) || 0);
    if (!Number(until)) return '';
    const p = (n) => String(n).padStart(2, '0');
    const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
    const now = new Date();
    const dayOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((dayOf(d) - dayOf(now)) / 86400000);
    if (diff <= 0) return `今天 ${hm}`;
    if (diff === 1) return `明天 ${hm}`;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  };

  BMM.onSettingsChange = (cb) => {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) cb(changes.settings.newValue || null);
    });
  };
})();
