/* 后台：AI 打分代理（绕开页面 CORS）、统计、打开设置页
 * Chrome：MV3 service worker，自己 importScripts 加载公共模块
 * Firefox：MV3 事件页，公共模块在 manifest 的 background.scripts 里按顺序加载
 */
if (typeof importScripts === 'function') {
  importScripts('common/util.js', 'common/settings.js');
}

const AI_TTL = 7 * 24 * 60 * 60 * 1000;
const AI_CACHE_KEY = 'aiCache';
const SUMMARY_TTL = 7 * 24 * 60 * 60 * 1000;
const SUMMARY_CACHE_KEY = 'summaryCache';

const SYSTEM_PROMPT = `你是一个视频相关性判定器。给你一个「当前视频」和若干「候选视频」，判断每个候选与当前视频在内容主题上是否真正相关。

评分标准（0-100）：
- 85-100：同一主题/同一系列/同一事件/同一知识点，只是换角度或换集数
- 60-84：同一细分领域，顺带看有意义
- 35-59：只是同一大类，或泛泛相关
- 0-34：无关；或只是平台推荐逻辑凑上来的（同分区热门、泛娱乐、整活、明星八卦、蹭热点）

硬性规则：如果候选属于「泛娱乐消遣内容」（搞笑整活、鬼畜、明星八卦、情感营销号、标题党、没有具体信息量的泛热点），分数必须 ≤ 30，不管分区是否相同。

只输出 JSON，不要任何解释文字：
{"results":[{"id":"BV1xxxxxxxxx","score":72,"reason":"12字以内理由"}]}`;

function buildUserPrompt(current, candidates) {
  const lines = [];
  lines.push('【当前视频】');
  lines.push(`标题：${current.title || ''}`);
  lines.push(`分区：${current.tname || '未知'}`);
  if (current.tags && current.tags.length) lines.push(`标签：${current.tags.slice(0, 12).join('、')}`);
  if (current.up) lines.push(`UP主：${current.up}`);
  if (current.desc) lines.push(`简介：${String(current.desc).slice(0, 160)}`);
  lines.push('');
  lines.push(`【候选视频】共 ${candidates.length} 条`);
  candidates.forEach((cand, i) => {
    const parts = [`${i + 1}. id=${cand.bvid}`, `标题=${cand.title || ''}`];
    parts.push(`分区=${cand.tname || '未知'}`);
    if (cand.up) parts.push(`UP主=${cand.up}`);
    lines.push(parts.join(' | '));
  });
  lines.push('');
  lines.push('请为每条候选取 0-100 分，按上面格式输出 JSON（id 用原样 BV 号）。');
  return lines.join('\n');
}

function extractJson(text) {
  if (!text) return null;
  const fenced = String(text).match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : String(text);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (e) {
    return null;
  }
}

function chatUrl(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) return '';
  if (/\/chat\/completions$/.test(base)) return base;
  return base + '/chat/completions';
}

async function hasOriginPermission(url) {
  try {
    const origin = new URL(url).origin + '/*';
    return await chrome.permissions.contains({ origins: [origin] });
  } catch (e) {
    return false;
  }
}

async function requestChat(ai, messages, useJsonFormat, opts) {
  const url = chatUrl(ai.baseUrl);
  const headers = { 'Content-Type': 'application/json' };
  if (ai.apiKey) headers.Authorization = 'Bearer ' + ai.apiKey;

  /* bare：只发 model/messages/stream。有些兼容接口不认 temperature 或 response_format，
   * 第一次被拒后就用这个最小请求体再试一次，少一道兼容性坑。 */
  const bare = !!(opts && opts.bare);
  const body = {
    model: ai.model || 'gpt-4o-mini',
    messages,
    stream: false
  };
  if (!bare) body.temperature = typeof ai.temperature === 'number' ? ai.temperature : 0;
  if (useJsonFormat && !bare) body.response_format = { type: 'json_object' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(5000, ai.timeoutMs || 20000));
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}（${url}）：${text.slice(0, 200)}` };
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: '返回不是 JSON：' + text.slice(0, 200) };
    }
    const content =
      (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) ||
      (json.message && json.content) ||
      '';
    return { ok: true, content: Array.isArray(content) ? content.map((c) => c.text || '').join('') : content };
  } catch (err) {
    const raw = err && err.name === 'AbortError' ? `请求超时（超过 ${Math.round((ai.timeoutMs || 20000) / 1000)} 秒没返回）` : String((err && err.message) || err);
    const networkish = /NetworkError|Failed to fetch|Load failed|Network request failed/i.test(raw);
    return {
      ok: false,
      error: networkish
        ? `网络请求失败（${raw}）：请检查接口地址是否正确、是否已点「授权该域名」；Firefox 下该接口需要允许浏览器跨域调用`
        : raw
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callAI(ai, current, candidates) {
  if (!(await hasOriginPermission(ai.baseUrl))) {
    let origin = '';
    try {
      origin = new URL(ai.baseUrl).origin;
    } catch (e) {
      /* ignore */
    }
    return { ok: false, error: `未授权访问 ${origin || ai.baseUrl}，请到设置页点击「授权该域名」` };
  }

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildUserPrompt(current, candidates) }
  ];

  let res = await requestChat(ai, messages, true);
  /* 部分兼容接口不认 response_format，会回 400/404/422：去掉它再试一次（401/403 是鉴权问题，不重试） */
  if (!res.ok && res.status && [400, 404, 405, 422].includes(res.status)) {
    res = await requestChat(ai, messages, false, { bare: true });
  }
  if (!res.ok) return res;

  const parsed = extractJson(res.content);
  if (!parsed) return { ok: false, error: 'AI 返回无法解析：' + String(res.content || '').slice(0, 200) };

  const list = Array.isArray(parsed) ? parsed : parsed.results || parsed.items || parsed.data || [];
  const byId = new Map(candidates.map((c, i) => [String(i + 1), c.bvid]));
  const items = [];
  for (const entry of list) {
    if (!entry) continue;
    const rawId = String(entry.id || entry.bvid || entry.video_id || '').trim();
    let bvid = rawId;
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) {
      const matched = candidates.find((c) => c.bvid === bvid);
      if (!matched) bvid = byId.get(rawId) || '';
    }
    if (!bvid) continue;
    const score = Number(entry.score);
    if (!Number.isFinite(score)) continue;
    items.push({
      bvid,
      score: Math.max(0, Math.min(100, Math.round(score))),
      reason: String(entry.reason || '').slice(0, 40)
    });
  }
  return { ok: true, items };
}

async function loadAiCache() {
  try {
    const got = await chrome.storage.local.get(AI_CACHE_KEY);
    return got[AI_CACHE_KEY] || {};
  } catch (e) {
    return {};
  }
}

function pruneAiCache(cache) {
  const keys = Object.keys(cache);
  if (keys.length <= 800) return;
  keys
    .map((k) => ({ k, ts: (cache[k] && cache[k].ts) || 0 }))
    .sort((a, b) => a.ts - b.ts)
    .slice(0, keys.length - 800)
    .forEach(({ k }) => delete cache[k]);
}

async function aiScore(payload) {
  const current = payload && payload.current;
  const candidates = (payload && payload.candidates) || [];
  if (!current || !candidates.length) return { ok: true, results: {} };

  const settings = await BMM.loadSettings();
  const ai = settings.ai || {};
  if (!ai.enabled) return { ok: false, error: 'AI 未启用' };
  if (!ai.baseUrl) return { ok: false, error: '未配置接口地址' };

  const model = ai.model || 'gpt-4o-mini';
  const cache = await loadAiCache();
  const results = {};
  const todo = [];

  for (const cand of candidates) {
    const sig = `${current.bvid}|${cand.bvid}|${model}`;
    const hit = cache[sig];
    if (hit && Date.now() - hit.ts < AI_TTL) {
      results[cand.bvid] = { score: hit.score, reason: hit.reason, src: 'cache' };
    } else {
      todo.push(cand);
    }
  }
  if (!todo.length) return { ok: true, results };

  const res = await callAI(ai, current, todo);
  if (!res.ok) return { ok: false, error: res.error, results };

  for (const item of res.items) {
    results[item.bvid] = { score: item.score, reason: item.reason, src: 'ai' };
    cache[`${current.bvid}|${item.bvid}|${model}`] = { score: item.score, reason: item.reason, ts: Date.now() };
  }
  pruneAiCache(cache);
  try {
    await chrome.storage.local.set({ [AI_CACHE_KEY]: cache });
  } catch (e) {
    /* ignore */
  }
  return { ok: true, results };
}

/* ---------------- AI 总结（拦截页）：字幕 → 论点 / 结论 / 数据 ----------------
 * 分块和编排在内容脚本（summary.js），这里只负责「一块一次调用」与「汇总一次调用」。
 * 切块参数见 util.js 的 BMM.SUMMARY_CHUNK / SUMMARY_MAX_BLOCKS。
 */

const SUMMARY_PROMPT = `你是视频内容提炼器。输入是一个 B 站视频的逐字稿（可能带 [mm:ss] 时间标记），或平台生成的摘要。

只依据输入文本提炼，不得补充文本以外的知识，不得猜测，不得评价视频好坏。输出严格的 JSON：

{"tldr":"一句话说清这个视频讲了什么、结论倾向如何（≤60字）",
 "points":[{"claim":"核心论点，一句结论性陈述（≤50字）","evidence":"文本里的关键支撑：例子/数字/因果（≤60字，没有就留空字符串）","ts":"mm:ss 或空字符串"}],
 "conclusions":["作者明确给出的结论/建议/判断（≤50字）"],
 "data":[{"item":"指标名（≤20字）","value":"数值+单位（≤20字）","context":"限定条件（≤30字，没有就留空）","ts":"mm:ss 或空字符串"}],
 "caveats":["作者提到的前提、局限、争议或未验证的部分（≤50字）"]}

要求：
- points 3-6 条，按重要性排序；conclusions 0-4 条；data 最多 10 条；caveats 0-3 条。没有就空数组。
- 时间点优先取文本里最近的 [mm:ss] 标记，取不到就留空字符串。
- 不要写「视频介绍了…」「UP主表示…」这类空话，直接给内容。
- 文本里没有的信息一律不得出现，宁可少写也不要编造。
- 只输出 JSON，不要任何解释文字或代码块标记。`;

const MAP_PROMPT = `这是视频逐字稿的一个片段（可能不是开头，也可能不是结尾）。只依据这段文本抽取，不得补充外部知识：

{"points":[{"claim":"这段里的论点/结论/主张（≤50字）","ts":"mm:ss 或空字符串"}],
 "data":[{"item":"指标名","value":"数值+单位","context":"限定条件","ts":"mm:ss 或空字符串"}]}

规则：points 最多 4 条、data 最多 4 条，按重要性排序；文本里没有就空数组；只输出 JSON。`;

const sumChat = async (ai, system, user) => {
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];
  let res = await requestChat(ai, messages, true);
  /* 部分兼容接口不认 response_format，会回 400/404/422：去掉它再试一次（401/403 是鉴权问题，不重试） */
  if (!res.ok && res.status && [400, 404, 405, 422].includes(res.status)) {
    res = await requestChat(ai, messages, false, { bare: true });
  }
  if (!res.ok) return res;
  const parsed = extractJson(res.content);
  if (!parsed) return { ok: false, error: 'AI 返回无法解析：' + String(res.content || '').slice(0, 160) };
  return { ok: true, data: parsed };
};

const asArray = (v) => (Array.isArray(v) ? v : []);
const asText = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const asTs = (v) => {
  const s = asText(v, 8);
  return /^\d{1,2}:\d{2}(:\d{2})?$/.test(s) ? s : '';
};

const normalizePoints = (list, limit) =>
  asArray(list)
    .map((p) => ({ claim: asText(p && p.claim, 80), evidence: asText(p && p.evidence, 120), ts: asTs(p && p.ts) }))
    .filter((p) => p.claim)
    .slice(0, limit);

const normalizeData = (list, limit) =>
  asArray(list)
    .map((d) => ({
      item: asText(d && d.item, 30),
      value: asText(d && d.value, 30),
      context: asText(d && d.context, 50),
      ts: asTs(d && d.ts)
    }))
    .filter((d) => d.item && d.value)
    .slice(0, limit);

const normalizeSummary = (obj) => ({
  tldr: asText(obj && (obj.tldr || obj.summary), 200),
  points: normalizePoints(obj && obj.points, 8),
  conclusions: asArray(obj && obj.conclusions)
    .map((c) => asText(c, 80))
    .filter(Boolean)
    .slice(0, 5),
  data: normalizeData(obj && obj.data, 12),
  caveats: asArray(obj && obj.caveats)
    .map((c) => asText(c, 80))
    .filter(Boolean)
    .slice(0, 4)
});

/* ---------------- AI 总结：内容脚本逐块调用，后台只负责单次提炼 ----------------
 * 为什么拆成三条消息：一次 sendMessage 里跑完「取字幕 → 4 块并发 → 汇总」要一两分钟，
 * 中间没有消息往返，Firefox 的 MV3 事件页空闲 30 秒就会被卸载，sendResponse 随之作废
 * （表现为内容脚本收到 Could not establish connection）。拆开后每次往返都在秒级，
 * 内容脚本那边再加一个心跳消息，后台就不会中途被挂起。
 */
const SUMMARY_KEY_VERSION = 's3';

const summaryKey = (bvid, cid, model, chars) => `${SUMMARY_KEY_VERSION}|${bvid}|${cid}|${model}|${chars}`;

const dedupeBy = (list, keyOf) => {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = keyOf(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
};

async function loadSummaryCache() {
  try {
    const got = await chrome.storage.local.get(SUMMARY_CACHE_KEY);
    return got[SUMMARY_CACHE_KEY] || {};
  } catch (e) {
    return {};
  }
}

function pruneSummaryCache(cache) {
  const keys = Object.keys(cache);
  if (keys.length <= 60) return;
  keys
    .map((k) => ({ k, ts: (cache[k] && cache[k].ts) || 0 }))
    .sort((a, b) => a.ts - b.ts)
    .slice(0, keys.length - 60)
    .forEach(({ k }) => delete cache[k]);
}

/* 取 AI 配置并校验：不检查 ai.enabled（复判与总结是两个独立开关） */
async function resolveAiForSummary() {
  const settings = await BMM.loadSettings();
  const ai = settings.ai || {};
  if (!ai.baseUrl) return { error: { ok: false, code: 'AI_OFF', error: '未配置 AI 接口地址' } };
  if (!(await hasOriginPermission(ai.baseUrl))) {
    return { error: { ok: false, code: 'NO_PERM', error: '尚未授权 AI 接口域名，请到设置页点「授权该域名」' } };
  }
  const model = ai.model || 'gpt-4o-mini';
  /* 总结是长请求：单次最长 90s，不沿用复判的 20s */
  return { ai: { ...ai, timeoutMs: Math.max(Number(ai.timeoutMs) || 20000, 90000) }, model };
}

async function aiSummaryLookup(payload) {
  const p = payload || {};
  const settings = await BMM.loadSettings();
  const model = (settings.ai && settings.ai.model) || 'gpt-4o-mini';
  const key = summaryKey(p.bvid || '', p.cid || 0, model, Number(p.chars) || 0);
  const cache = await loadSummaryCache();
  const hit = cache[key];
  if (hit && Date.now() - hit.ts < SUMMARY_TTL && hit.data) return { ok: true, cached: true, ...hit.data };
  return { ok: false, code: 'NO_CACHE' };
}

/* 单块提炼（map） */
async function aiSummaryChunk(payload) {
  const p = payload || {};
  const cfg = await resolveAiForSummary();
  if (cfg.error) return cfg.error;

  const chunk = String(p.chunk || '').trim();
  if (!chunk) return { ok: false, code: 'AI_FAIL', error: '片段为空' };
  const index = Number(p.index) || 0;
  const total = Number(p.total) || 1;

  const res = await sumChat(cfg.ai, MAP_PROMPT, `【片段 ${index + 1}/${total}】\n${chunk}`);
  if (!res.ok) return { ok: false, code: 'AI_FAIL', error: res.error };
  return {
    ok: true,
    data: {
      points: normalizePoints(res.data && res.data.points, 6),
      data: normalizeData(res.data && res.data.data, 6)
    }
  };
}

/* 汇总（reduce）或短字幕直出，并写缓存 */
async function aiSummaryMerge(payload) {
  const p = payload || {};
  const cfg = await resolveAiForSummary();
  if (cfg.error) return cfg.error;

  const chars = Number(p.chars) || 0;
  const title = p.title || '(未知)';
  let result = null;

  if (p.chunk) {
    const res = await sumChat(
      cfg.ai,
      SUMMARY_PROMPT,
      `【视频标题】${title}\n【素材类型】${p.source === 'official' ? '平台生成的摘要' : '逐字稿'}\n\n【正文】\n${String(p.chunk)}`
    );
    if (!res.ok) return { ok: false, code: 'AI_FAIL', error: res.error };
    result = normalizeSummary(res.data);
  } else {
    const points = dedupeBy(
      Array.isArray(p.points) ? p.points : [],
      (x) => String((x && x.claim) || '').slice(0, 12)
    ).slice(0, 30);
    const data = dedupeBy(
      Array.isArray(p.data) ? p.data : [],
      (x) => `${(x && x.item) || ''}${(x && x.value) || ''}`
    ).slice(0, 24);

    if (!points.length && !data.length) {
      return { ok: false, code: 'AI_FAIL', error: 'AI 调用失败：' + (p.lastError || '片段里没有可提炼的内容') };
    }

    const brief = [
      '【各片段要点】',
      ...points.map((x) => `- ${x.claim}${x.ts ? ` (${x.ts})` : ''}`),
      '',
      '【各片段数据】',
      ...data.map((x) => `- ${x.item}：${x.value}${x.context ? `（${x.context}）` : ''}${x.ts ? ` (${x.ts})` : ''}`)
    ].join('\n');

    const res = await sumChat(
      cfg.ai,
      SUMMARY_PROMPT,
      `【视频标题】${title}\n【说明】以下是长视频分块提炼后的要点，请据此产出最终结果。\n\n${brief}`
    );
    if (!res.ok) return { ok: false, code: 'AI_FAIL', error: res.error };
    result = normalizeSummary(res.data);
  }

  /* 覆盖不全 / 部分块失败时，如实写进「前提与局限」 */
  const caveats = [];
  if (Number(p.covered) < 1) {
    caveats.push(
      `视频较长，只抽取了约 ${Math.round(Math.min(1, Number(p.covered)) * 100)}% 的片段，可能缺少前因后果`
    );
  }
  if (Number(p.failed) > 0) {
    caveats.push(`有 ${p.failed}/${p.total} 个片段提炼失败，内容可能不完整`);
  }
  if (caveats.length) result.caveats = [...caveats, ...result.caveats].slice(0, 4);

  const out = {
    ok: true,
    source: p.source || 'subtitle',
    lang: p.lang || '',
    chars,
    model: cfg.model,
    chunks: Number(p.total) || 1,
    result
  };

  const cache = await loadSummaryCache();
  cache[summaryKey(p.bvid || '', p.cid || 0, cfg.model, chars)] = { ts: Date.now(), data: out };
  pruneSummaryCache(cache);
  try {
    await chrome.storage.local.set({ [SUMMARY_CACHE_KEY]: cache });
  } catch (e) {
    /* ignore */
  }
  return out;
}

/* 字幕文件兜底下载：内容脚本受页面 CORS 限制时用（只允许字幕 CDN，避免变成任意代理） */
async function subFetch(url) {
  const raw = String(url || '');
  if (!/^https:\/\/([\w.-]*hdslb\.com|subtitle\.bilibili\.com)\//.test(raw)) {
    return { ok: false, error: '不允许的地址' };
  }
  try {
    const res = await fetch(raw, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
    return { ok: true, text: await res.text() };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

async function aiTest(payload) {
  const settings = await BMM.loadSettings();
  const ai = { ...settings.ai, ...(payload && payload.ai ? payload.ai : {}) };
  if (!ai.baseUrl) return { ok: false, error: '未配置接口地址' };
  if (!(await hasOriginPermission(ai.baseUrl))) {
    return { ok: false, error: '尚未授权该域名，请先点击「授权该域名」' };
  }
  const started = Date.now();
  const res = await requestChat(
    ai,
    [
      { role: 'system', content: '你是一个测试助手，只输出 JSON。' },
      { role: 'user', content: '输出 {"ok":true}，不要其它内容' }
    ],
    true
  );
  if (!res.ok) return res;
  return { ok: true, latency: Date.now() - started, content: String(res.content || '').slice(0, 200) };
}

async function getStats() {
  const today = BMM.todayKey();
  try {
    const got = await chrome.storage.local.get('stats');
    const stats = got.stats || {};
    if (stats.date === today) return { intercepts: 0, hidden: 0, ...stats };
    return { date: today, intercepts: 0, hidden: 0 };
  } catch (e) {
    return { date: today, intercepts: 0, hidden: 0 };
  }
}

async function bumpStats(field, n) {
  const stats = await getStats();
  if (field === 'intercepts' || field === 'hidden') {
    stats[field] = (stats[field] || 0) + (Number(n) || 1);
  }
  stats.date = BMM.todayKey();
  try {
    await chrome.storage.local.set({ stats });
  } catch (e) {
    /* ignore */
  }
  return stats;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case 'ai:score':
          sendResponse(await aiScore(msg.payload));
          break;
        case 'ai:test':
          sendResponse(await aiTest(msg.payload));
          break;
        case 'ai:summary:lookup':
          sendResponse(await aiSummaryLookup(msg.payload));
          break;
        case 'ai:summary:chunk':
          sendResponse(await aiSummaryChunk(msg.payload));
          break;
        case 'ai:summary:merge':
          sendResponse(await aiSummaryMerge(msg.payload));
          break;
        case 'sub:fetch':
          sendResponse(await subFetch(msg.url));
          break;
        case 'ping':
          sendResponse({ ok: true, version: BMM.VERSION });
          break;
        case 'stats:get':
          sendResponse({ ok: true, stats: await getStats() });
          break;
        case 'stats:bump':
          sendResponse({ ok: true, stats: await bumpStats(msg.field, msg.n) });
          break;
        case 'open:options':
          chrome.runtime.openOptionsPage();
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false, error: 'unknown message: ' + (msg && msg.type) });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String((err && err.message) || err) });
    }
  })();
  return true;
});

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});
