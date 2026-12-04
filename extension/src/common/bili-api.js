/* B 站接口封装（在内容脚本里跑）
 * 关键点：内容脚本的 fetch 继承 www.bilibili.com 的 Origin，而 api.bilibili.com 会
 * 反射该 Origin（access-control-allow-origin: https://www.bilibili.com），所以能带
 * cookie 正常请求，也顺带带上 Referer，不容易被风控。
 */
(() => {
  const BMM = (globalThis.BMM = globalThis.BMM || {});
  const API = 'https://api.bilibili.com';
  const CACHE_KEY = 'bmmApiCache';
  const DETAIL_TTL = 20 * 60 * 1000; // 当前视频 + 关联列表
  const VIEW_TTL = 3 * 24 * 60 * 60 * 1000; // 单个视频的 tid

  let cache = null;
  let cacheLoading = null;
  let saveTimer = null;

  async function loadCache() {
    if (cache) return cache;
    if (!cacheLoading) {
      cacheLoading = chrome.storage.local
        .get(CACHE_KEY)
        .then((got) => {
          cache = got[CACHE_KEY] || { detail: {}, view: {} };
          cache.detail = cache.detail || {};
          cache.view = cache.view || {};
          return cache;
        })
        .catch(() => {
          cache = { detail: {}, view: {} };
          return cache;
        });
    }
    return cacheLoading;
  }

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!cache) return;
      try {
        chrome.storage.local.set({ [CACHE_KEY]: cache });
      } catch (e) {
        /* ignore */
      }
    }, 1500);
  }

  function prune(section, keep) {
    const keys = Object.keys(cache[section]);
    if (keys.length <= keep) return;
    keys
      .map((k) => ({ k, ts: cache[section][k] && cache[section][k].ts ? cache[section][k].ts : 0 }))
      .sort((a, b) => a.ts - b.ts)
      .slice(0, keys.length - keep)
      .forEach(({ k }) => delete cache[section][k]);
  }

  async function getJson(path) {
    const res = await fetch(API + path, {
      credentials: 'include',
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    if (!json || json.code !== 0) throw new Error('api code ' + (json && json.code));
    return json.data;
  }

  const compactRelated = (item) => ({
    bvid: item.bvid,
    title: item.title || '',
    tname: item.tname || '',
    tid: item.tid || 0,
    up: (item.owner && item.owner.name) || '',
    duration: item.duration || 0,
    view: (item.stat && item.stat.view) || 0
  });

  /**
   * 拉取「当前视频 + 标签 + 关联推荐」一次搞定
   * @returns {Promise<{current:object, related:object[]}|null>}
   */
  async function detail(bvid) {
    if (!bvid) return null;
    await loadCache();
    const hit = cache.detail[bvid];
    if (hit && Date.now() - hit.ts < DETAIL_TTL) return hit.data;

    try {
      const data = await getJson(`/x/web-interface/view/detail?bvid=${encodeURIComponent(bvid)}`);
      const view = data.View || {};
      const tags = (data.Tags || []).map((t) => t && t.tag_name).filter(Boolean);
      const related = (data.Related || []).map(compactRelated).filter((x) => x.bvid);
      const cur = {
        bvid: view.bvid || bvid,
        title: view.title || '',
        desc: view.desc || '',
        tid: view.tid || 0,
        tname: view.tname || BMM.tnameOfTid(view.tid),
        tags,
        up: (view.owner && view.owner.name) || '',
        duration: view.duration || 0,
        pubdate: view.pubdate || 0,
        /* AI 总结要用的 id（字幕 / 官方总结接口都要） */
        cid: view.cid || 0,
        aid: view.aid || 0,
        mid: (view.owner && view.owner.mid) || 0
      };

      /* 顺手学习 tid → 分区名 */
      const learn = {};
      for (const item of data.Related || []) if (item.tid && item.tname) learn[item.tid] = item.tname;
      BMM.learnTids(learn);

      const result = { current: cur, related };
      cache.detail[bvid] = { ts: Date.now(), data: result };
      prune('detail', 12);
      prune('view', 200);
      persist();
      return result;
    } catch (err) {
      BMM.log('detail 拉取失败', err);
      return null;
    }
  }

  /* 单个视频的补充信息（关联列表里没出现的卡片） */
  async function meta(bvid) {
    if (!bvid) return null;
    await loadCache();
    const hit = cache.view[bvid];
    if (hit && Date.now() - hit.ts < VIEW_TTL) return hit.data;
    try {
      const view = await getJson(`/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`);
      const data = {
        bvid: view.bvid || bvid,
        title: view.title || '',
        tid: view.tid || 0,
        tname: view.tname || BMM.tnameOfTid(view.tid),
        up: (view.owner && view.owner.name) || '',
        duration: view.duration || 0,
        pic: BMM.httpsify(view.pic),
        view: (view.stat && view.stat.view) || 0
      };
      if (data.tid && data.tname) BMM.learnTids({ [data.tid]: data.tname });
      cache.view[bvid] = { ts: Date.now(), data };
      prune('view', 200);
      persist();
      return data;
    } catch (err) {
      BMM.log('meta 拉取失败', bvid, err);
      return null;
    }
  }

  BMM.api = { detail, meta };
})();
