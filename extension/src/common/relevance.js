/* 本地相关性打分：不联网、不看账号，纯文本相似度 + 分区/标签/UP 主信号
 * 输出 0-100 分，作为 AI 的预筛与兜底（没配 API Key 时完全靠它）
 */
(() => {
  const BMM = (globalThis.BMM = globalThis.BMM || {});

  const STOP_BIGRAMS = new Set([
    '这个', '那个', '什么', '怎么', '可以', '就是', '不是', '我们', '你们', '他们', '自己',
    '如果', '因为', '所以', '然后', '现在', '已经', '还是', '这样', '那样', '真的', '一下',
    '时候', '没有', '知道', '视频', '官方', '合集', '完整', '全片', '高清', '最新', '一个',
    '为什', '么会', '我的', '你的', '他的', '她的', '这是', '那是', '么样', '到底', '如何'
  ]);

  /* 中文按 bigram 切分，英文数字按词切分 */
  BMM.tokenize = (text) => {
    const set = new Set();
    const str = String(text || '').toLowerCase();
    if (!str) return set;

    for (const word of str.match(/[a-z][a-z0-9+#.]{1,}/g) || []) {
      if (word.length >= 2) set.add(word);
    }
    for (const num of str.match(/\d{2,}/g) || []) set.add('#' + num);

    for (const run of str.match(/[\u4e00-\u9fff]+/g) || []) {
      if (run.length === 1) {
        set.add(run);
        continue;
      }
      for (let i = 0; i < run.length - 1; i++) {
        const bg = run.slice(i, i + 2);
        if (!STOP_BIGRAMS.has(bg)) set.add(bg);
      }
    }
    return set;
  };

  /* 集合余弦相似度 */
  const cosine = (a, b) => {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    const [small, big] = a.size <= b.size ? [a, b] : [b, a];
    for (const token of small) if (big.has(token)) inter++;
    return inter / Math.sqrt(a.size * b.size);
  };

  /**
   * @param {object} cur  当前视频 { title, tname, tid, tags, up, duration }
   * @param {object} cand 候选视频 { title, tname, tid, up, duration }
   * @returns {{score:number, reasons:string[]}}
   */
  BMM.heuristicScore = (cur, cand) => {
    const reasons = [];
    const curTokens = BMM.tokenize(cur.title);
    const candTokens = BMM.tokenize(cand.title);
    const curTags = new Set((cur.tags || []).map((t) => String(t).toLowerCase()));
    const candTags = new Set((cand.tags || []).map((t) => String(t).toLowerCase()));
    let score = 0;

    const sameTname = !!(cur.tname && cand.tname && cur.tname === cand.tname);
    const curZone = BMM.zoneOfTid(cur.tid);
    const candZone = BMM.zoneOfTid(cand.tid);
    const sameZone = !!(curZone && candZone && curZone === candZone);

    if (sameTname) {
      score += 26;
      reasons.push('同分区');
    } else if (sameZone) {
      score += 10;
      reasons.push('同大区');
    }

    const titleSim = cosine(curTokens, candTokens);
    score += Math.min(36, Math.round(titleSim * 100));
    if (titleSim >= 0.18) reasons.push('标题相似');

    /* 当前视频的标签/主题词直接出现在候选标题里 —— 同系列、同话题的强信号 */
    let tagHit = 0;
    const candTitle = String(cand.title || '').toLowerCase();
    for (const tag of curTags) {
      if (tag.length >= 2 && candTitle.includes(tag)) tagHit++;
    }
    if (tagHit) {
      score += Math.min(24, 10 + tagHit * 6);
      reasons.push('命中标签');
    }

    const tagSim = cosine(curTags, candTags);
    if (tagSim > 0.25) {
      score += Math.min(16, Math.round(tagSim * 30));
      reasons.push('标签重合');
    }

    if (cur.up && cand.up && cur.up === cand.up) {
      score += 16;
      reasons.push('同 UP 主');
    }

    if (cur.duration && cand.duration) {
      const diff = Math.abs(cur.duration - cand.duration) / Math.max(cur.duration, cand.duration);
      if (diff < 0.25) score += 4;
    }

    if (BMM.isEntertainment(cand)) {
      score -= 28;
      reasons.push('娱乐向');
    }
    if (BMM.CLICKBAIT_RE.test(cand.title || '')) {
      score -= 8;
      reasons.push('标题党');
    }
    if (!cand.tname) score -= 4;

    /* 完全没有任何主题交集时，不给高分（防止热门/同大区蒙上来看） */
    if (titleSim === 0 && !sameTname && !tagHit && !(cur.up && cand.up === cur.up)) {
      score = Math.min(score, 26);
    }

    return { score: BMM.clamp(Math.round(score), 0, 100), reasons };
  };

  /* 拦截规则匹配 */
  BMM.evaluateBlock = (cur, block) => {
    if (!block || !block.enabled) return null;
    if (!cur) return null;

    const tnames = (block.tnames || []).map((s) => String(s).trim()).filter(Boolean);
    const keywords = (block.keywords || []).map((s) => String(s).trim()).filter(Boolean);
    const whitelist = (block.whitelist || []).map((s) => String(s).trim()).filter(Boolean);
    const fields = block.fields || {};

    const haystacks = [];
    if (fields.title !== false) haystacks.push(cur.title || '');
    if (fields.tags) haystacks.push((cur.tags || []).join(' '));
    if (fields.upname) haystacks.push(cur.up || '');
    if (fields.desc) haystacks.push(cur.desc || '');

    const haystack = haystacks.join(' ');
    if (whitelist.some((word) => haystack.includes(word))) return null;

    if (cur.tname && tnames.includes(cur.tname)) {
      return { type: '分区', value: cur.tname };
    }
    for (const word of keywords) {
      if (!word) continue;
      for (const text of haystacks) {
        if (String(text).includes(word)) return { type: '关键词', value: word };
      }
    }
    return null;
  };
})();
