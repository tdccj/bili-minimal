/* B 站字幕 / 官方 AI 总结抓取（在内容脚本里跑，才能带上登录 cookie）
 *
 * 为什么不放 background：扩展源与 bilibili.com 属于跨站，SESSDATA 默认 SameSite=Lax，
 * 后台 fetch 带不上登录态 → 字幕接口会返回空列表（未登录）。内容脚本的请求与页面同站，
 * 天然带 cookie，也带 Referer，不容易被风控（与 bili-api.js 同一个理由）。
 *
 * 字幕文件在 hdslb CDN 上：优先内容脚本直接下载（B 站播放器能下，说明 CDN 许可 CORS），
 * 失败再退回 background（有 host 权限，无需 cookie）。
 */
(() => {
  const BMM = (globalThis.BMM = globalThis.BMM || {});
  const API = 'https://api.bilibili.com';
  const KEY_STORE = 'bmmWbiKey';
  const KEY_TTL = 12 * 60 * 60 * 1000;

  /* wbi 混入表的固定置换，取自 B 站前端实现 */
  const MIXIN_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28,
    14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21,
    56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
  ];

  /* 只需要处理 ASCII（签名输入已 URL 编码），但顺带支持 UTF-8 更安全 */
  const md5 = (input) => {
    const bytes = [];
    for (let i = 0; i < input.length; i++) {
      const c = input.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (let k = 0; k < 4; k++) bytes.push((bitLen >>> (8 * k)) & 0xff);
    for (let k = 0; k < 4; k++) bytes.push(0);

    const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    const K = [];
    for (let i = 0; i < 64; i++) K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;

    for (let off = 0; off < bytes.length; off += 64) {
      const M = [];
      for (let k = 0; k < 16; k++) {
        M[k] = bytes[off + k * 4] | (bytes[off + k * 4 + 1] << 8) | (bytes[off + k * 4 + 2] << 16) | (bytes[off + k * 4 + 3] << 24);
      }
      let A = a0;
      let B = b0;
      let C = c0;
      let D = d0;
      for (let i = 0; i < 64; i++) {
        let F;
        let g;
        if (i < 16) {
          F = (B & C) | (~B & D);
          g = i;
        } else if (i < 32) {
          F = (D & B) | (~D & C);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          F = B ^ C ^ D;
          g = (3 * i + 5) % 16;
        } else {
          F = C ^ (B | ~D);
          g = (7 * i) % 16;
        }
        const tmp = D;
        D = C;
        C = B;
        const sum = (F + A + K[i] + M[g]) | 0;
        const sh = S[(i >> 4) * 4 + (i % 4)];
        B = (B + ((sum << sh) | (sum >>> (32 - sh)))) | 0;
        A = tmp;
      }
      a0 = (a0 + A) | 0;
      b0 = (b0 + B) | 0;
      c0 = (c0 + C) | 0;
      d0 = (d0 + D) | 0;
    }

    const hex = (n) => {
      let s = '';
      for (let k = 0; k < 4; k++) s += ((n >>> (8 * k)) & 0xff).toString(16).padStart(2, '0');
      return s;
    };
    return hex(a0) + hex(b0) + hex(c0) + hex(d0);
  };

  const getJson = async (path, params) => {
    const qs = params ? '?' + Object.keys(params).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`).join('&') : '';
    const res = await fetch(API + path + qs, { credentials: 'include', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  };

  /* ---------- wbi key（12 小时缓存） ---------- */
  let keyCache = null;
  let keyLoading = null;

  const readKeyStore = async () => {
    try {
      const got = await chrome.storage.local.get(KEY_STORE);
      const hit = got[KEY_STORE];
      if (hit && hit.imgKey && hit.subKey && Date.now() - hit.ts < KEY_TTL) return hit;
    } catch (e) {
      /* ignore */
    }
    return null;
  };

  const getKeys = async (force) => {
    if (!force && keyCache && Date.now() - keyCache.ts < KEY_TTL) return keyCache;
    if (!force) {
      const stored = await readKeyStore();
      if (stored) {
        keyCache = stored;
        return stored;
      }
    }
    if (keyLoading) return keyLoading;
    keyLoading = (async () => {
      const json = await getJson('/x/web-interface/nav');
      const wbi = (json && json.data && json.data.wbi_img) || {};
      const pick = (url) => String(url || '').split('/').pop().split('.')[0];
      const imgKey = pick(wbi.img_url);
      const subKey = pick(wbi.sub_url);
      const fresh = { imgKey, subKey, ts: Date.now(), login: !!(json && json.data && json.data.isLogin) };
      if (!imgKey || !subKey) throw new Error('拿不到 wbi key');
      keyCache = fresh;
      try {
        await chrome.storage.local.set({ [KEY_STORE]: fresh });
      } catch (e) {
        /* ignore */
      }
      return fresh;
    })();
    try {
      return await keyLoading;
    } finally {
      keyLoading = null;
    }
  };

  const sign = (params, keys) => {
    const mixin = MIXIN_TAB.map((i) => (keys.imgKey + keys.subKey)[i]).join('').slice(0, 32);
    const all = { ...params, wts: Math.floor(Date.now() / 1000) };
    const query = Object.keys(all)
      .sort()
      .map((k) => {
        const val = String(all[k]).replace(/[!'()*]/g, '');
        return `${encodeURIComponent(k)}=${encodeURIComponent(val)}`;
      })
      .join('&');
    return `${query}&w_rid=${md5(query + mixin)}`;
  };

  /* 带 wbi 签名的请求；遇到风控（-352 / -403）重取 key 再试一次 */
  const signedGet = async (path, params) => {
    let keys = await getKeys(false);
    let json = await getJson(path + '?' + sign(params, keys));
    if (json && (json.code === -352 || json.code === -403 || json.code === -401)) {
      keys = await getKeys(true);
      json = await getJson(path + '?' + sign(params, keys));
    }
    return json;
  };

  /* ---------- 工具 ---------- */
  const mmss = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  };

  const LAN_ORDER = ['ai-zh', 'zh-CN', 'zh-Hans', 'zh', 'zh-Hant', 'ai-en', 'en'];

  /* subtitle_url 优先；部分接口只给 subtitle_url_v2（subtitle.bilibili.com） */
  const trackUrl = (item) => String((item && (item.subtitle_url || item.subtitle_url_v2)) || '').trim();

  /* http:// 与 // 都升到 https，避免混合内容 / SW 仅放行 https 的 allowlist 拒收 */
  const absSubtitleUrl = (url) => {
    let u = String(url || '').trim();
    if (!u) return '';
    if (u.startsWith('//')) u = 'https:' + u;
    if (typeof BMM.httpsify === 'function') return BMM.httpsify(u);
    return u.replace(/^http:\/\//i, 'https://');
  };

  const pickSubtitle = (list, meta) => {
    let items = (list || []).filter((x) => trackUrl(x));
    if (!items.length) return null;
    /* dm/view 偶发脏数据：优先 URL 路径里同时带上当前 aid+cid 的轨道 */
    if (meta && meta.aid && meta.cid) {
      const aid = String(meta.aid);
      const cid = String(meta.cid);
      const matched = items.filter((x) => {
        const u = trackUrl(x);
        return u.includes(aid) && u.includes(cid);
      });
      if (matched.length) items = matched;
    }
    for (const want of LAN_ORDER) {
      const hit = items.find((x) => String(x.lan || '').startsWith(want) || String(x.lan_doc || '').includes(want));
      if (hit) return hit;
    }
    return items[0];
  };

  /* 把字幕 body 压成「每 30 秒一段 + 时间戳」的文本：省 token，又保留时间定位 */
  const subtitleToText = (body) => {
    const rows = Array.isArray(body) ? body : [];
    const out = [];
    let buf = [];
    let segStart = 0;
    for (const row of rows) {
      const content = String((row && row.content) || '').trim();
      if (!content) continue;
      const from = Number(row.from) || 0;
      if (!buf.length) segStart = from;
      if (from - segStart >= 30) {
        out.push(`[${mmss(segStart)}] ${buf.join('')}`);
        buf = [];
        segStart = from;
      }
      buf.push(content);
    }
    if (buf.length) out.push(`[${mmss(segStart)}] ${buf.join('')}`);
    return out.join('\n');
  };

  const fetchSubtitleText = async (url) => {
    const abs = absSubtitleUrl(url);
    if (!abs) throw new Error('字幕地址为空');
    let text = '';
    try {
      const res = await fetch(abs, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      text = await res.text();
    } catch (err) {
      /* 内容脚本受页面 CORS 约束；退回后台（host 权限，无需 cookie） */
      BMM.log('字幕直连失败，改走后台', err);
      /* 云端文本下载失败时走后台（host 权限，无需 cookie）；后台没响应时重试几次 */
      const res = await BMM.sendRetry({ type: 'sub:fetch', url: abs });
      if (!res || !res.ok) throw new Error((res && res.error) || '字幕下载失败');
      text = res.text;
    }
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error('字幕不是 JSON');
    }
    return subtitleToText((json && json.body) || []);
  };

  const tryPickedTrack = async (picked) => {
    const url = trackUrl(picked);
    if (!url) return null;
    const text = await fetchSubtitleText(url);
    if (text && text.length > 40) {
      return { ok: true, kind: 'subtitle', text, lang: picked.lan_doc || picked.lan || '', chars: text.length };
    }
    return null;
  };

  /* ---------- 主流程 ---------- */
  const ids = async (bvid, cur) => {
    let cid = cur && cur.cid;
    let aid = cur && cur.aid;
    let mid = cur && cur.mid;
    if (!cid || !aid) {
      const json = await getJson('/x/web-interface/view', { bvid });
      const d = (json && json.data) || {};
      cid = cid || d.cid;
      aid = aid || d.aid;
      mid = mid || (d.owner && d.owner.mid);
    }
    return { bvid, cid, aid, mid };
  };

  /**
   * 取视频的文本素材：逐字稿优先，没有就退 B 站官方 AI 总结。
   * @returns {Promise<{ok:true, kind:'subtitle'|'official', text:string, lang:string, chars:number}|{ok:false, code:string, error:string}>}
   */
  const collect = async (bvid, cur) => {
    let meta;
    try {
      meta = await ids(bvid, cur || {});
    } catch (err) {
      return { ok: false, code: 'ERROR', error: '取视频信息失败：' + ((err && err.message) || err) };
    }
    if (!meta.cid) return { ok: false, code: 'ERROR', error: '拿不到 cid' };

    /* 登录态：优先用缓存的 nav.isLogin；拿不到 key 时不当作已登录 */
    let login = true;
    try {
      const keys = await getKeys(false);
      login = keys.login !== false;
    } catch (e) {
      /* ignore */
    }

    let needLoginSubtitle = false;

    /* 1. 字幕列表（player/wbi/v2；未登录时常 need_login_subtitle + 空列表） */
    try {
      const json = await signedGet('/x/player/wbi/v2', { bvid: meta.bvid, cid: meta.cid });
      const data = (json && json.data) || {};
      needLoginSubtitle = !!data.need_login_subtitle;
      const subs = (data.subtitle && data.subtitle.subtitles) || [];
      const picked = pickSubtitle(subs, meta);
      if (picked) {
        const hit = await tryPickedTrack(picked);
        if (hit) return hit;
      }
    } catch (err) {
      BMM.log('字幕接口失败', err);
    }

    /* 2. 匿名可用的 AI/人工字幕列表（dm/view）；player 空列表时兜底 */
    if (meta.aid && meta.cid) {
      try {
        const json = await signedGet('/x/v2/dm/view', {
          type: 1,
          oid: meta.cid,
          pid: meta.aid
        });
        const subs = (json && json.data && json.data.subtitle && json.data.subtitle.subtitles) || [];
        const picked = pickSubtitle(subs, meta);
        if (picked) {
          const hit = await tryPickedTrack(picked);
          if (hit) return hit;
        }
      } catch (err) {
        BMM.log('dm/view 字幕列表失败', err);
      }
    }

    /* 3. 官方 AI 总结（同样需要登录） */
    if (meta.aid && meta.cid && meta.mid) {
      try {
        const json = await signedGet('/x/web-interface/view/conclusion/get', {
          aid: meta.aid,
          cid: meta.cid,
          up_mid: meta.mid
        });
        const result = json && json.data && json.data.model_result;
        if (result) {
          const parts = [];
          if (result.summary) parts.push(String(result.summary));
          for (const section of result.outline || []) {
            const title = String((section && section.title) || '').trim();
            if (title) parts.push(`\n[章节] ${title}`);
            for (const kp of (section && section.key_point) || []) {
              const content = String((kp && kp.content) || '').trim();
              if (content) parts.push(`- ${content}`);
            }
          }
          const text = parts.join('\n').trim();
          if (text.length > 40) {
            return { ok: true, kind: 'official', text, lang: 'B站官方 AI 总结', chars: text.length };
          }
        }
      } catch (err) {
        BMM.log('官方总结接口失败', err);
      }
    }

    /* player 明确要求登录、且 dm/view / 总结都没拿到文本 → 提示登录；否则才说「没有字幕」 */
    if (needLoginSubtitle || !login) {
      return { ok: false, code: 'NEED_LOGIN', error: '这个接口要登录 B 站才给字幕：请先登录再试' };
    }
    return { ok: false, code: 'NO_TEXT', error: '这个视频没有可用字幕，B 站也没有生成 AI 总结' };
  };

  BMM.sub = { collect, mmss, _md5: md5 };
})();
