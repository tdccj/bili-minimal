/* 设置页逻辑：读存储 → 渲染 → 任何改动即时保存 */
(() => {
  const BMM = globalThis.BMM;
  const $ = (id) => document.getElementById(id);

  let state = null;
  let themeMode = 'auto';
  const selectedTnames = new Set();
  const HOME_LINKS = BMM.HOME_LINK_DEFS || {};
  const ENT_NAMES = new Set(
    (BMM.ENTERTAINMENT_TIDS || []).map((tid) => BMM.TID_TNAME[tid]).filter(Boolean)
  );
  let statusTimer = null;
  const WATCH_MAX = BMM.WATCHLIST_MAX || 9;

  const flash = (el, text, ok) => {
    if (!el) return;
    el.textContent = text;
    el.className = 'status' + (ok === true ? ' ok' : ok === false ? ' err' : '');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      el.textContent = '';
      el.className = 'status';
    }, 3600);
  };

  const fmtDuration = (s) => {
    s = Number(s) || 0;
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
  };

  /* 通过 B 站公开接口拉视频信息（设置页有 api.bilibili.com 的 host 权限） */
  const fetchVideoInfo = async (bvid) => {
    try {
      const res = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (!json || json.code !== 0 || !json.data) return null;
      const d = json.data;
      return {
        bvid,
        title: d.title || '',
        pic: BMM.httpsify(d.pic),
        duration: d.duration || 0,
        up: (d.owner && d.owner.name) || '',
        view: (d.stat && d.stat.view) || 0
      };
    } catch (e) {
      return null;
    }
  };

  /* ---------- 保存 ---------- */
  const collect = () => {
    const extraLinks = [];
    for (const line of ($('home-extra').value || '').split('\n')) {
      const raw = line.trim();
      if (!raw) continue;
      const parts = raw.split(/[|｜]/);
      if (parts.length < 2) continue;
      const label = parts[0].trim();
      const url = parts.slice(1).join('|').trim();
      if (label && /^https?:\/\//.test(url)) extraLinks.push({ label, url });
    }

    return BMM.merge(state, {
      ui: { theme: themeMode },
      home: {
        enabled: $('home-enabled').checked,
        showClock: $('home-clock').checked,
        showStats: $('home-stats').checked,
        showWatchlist: $('home-watchlist').checked,
        quickLinks: Object.keys(HOME_LINKS).filter((key) => {
          const chip = document.querySelector(`.chip[data-link="${key}"]`);
          return chip && chip.classList.contains('on');
        }),
        extraLinks,
        watchlist: (state.home && state.home.watchlist) || []
      },
      rec: {
        enabled: $('rec-enabled').checked,
        mode: $('rec-mode').value,
        threshold: Number($('rec-threshold').value),
        hideMode: $('rec-hidemode').value,
        hideSpecialCards: $('rec-special').checked,
        showScore: $('rec-score').checked,
        aiMax: Math.max(5, Math.min(40, Number($('rec-aimax').value) || 20))
      },
      block: {
        enabled: $('block-enabled').checked,
        tnames: Array.from(selectedTnames),
        keywords: splitLines($('block-keywords').value),
        whitelist: splitLines($('block-whitelist').value),
        fields: {
          title: $('block-f-title').checked,
          tags: $('block-f-tags').checked,
          upname: $('block-f-up').checked,
          desc: $('block-f-desc').checked
        },
        autoBack: Math.max(0, Math.min(30, Number($('block-autoback').value) || 0)),
        allowPass: $('block-pass').checked,
        allowPause: $('block-pause').checked,
        alsoFilterRec: $('block-also').checked
      },
      ai: {
        enabled: $('ai-enabled').checked,
        baseUrl: ($('ai-baseurl').value || '').trim(),
        apiKey: ($('ai-key').value || '').trim(),
        model: ($('ai-model').value || '').trim() || 'gpt-4o-mini'
      },
      summary: {
        enabled: $('ai-summary').checked,
        autoWithinDay: $('ai-summary-auto').checked
      }
    });
  };

  const splitLines = (text) =>
    String(text || '')
      .split(/[\n,，]/)
      .map((s) => s.trim())
      .filter(Boolean);

  let saveTimer = null;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      state = collect();
      await BMM.saveSettings(state);
      flash($('save-status'), '已保存', true);
    }, 250);
  };

  /* ---------- 渲染 ---------- */
  const renderHomeLinks = () => {
    const box = $('home-links');
    box.textContent = '';
    const enabled = new Set((state.home && state.home.quickLinks) || []);
    for (const key of Object.keys(HOME_LINKS)) {
      const chip = BMM.el('button', { type: 'button', class: 'chip' + (enabled.has(key) ? ' on' : ''), 'data-link': key }, HOME_LINKS[key].label);
      chip.addEventListener('click', () => {
        chip.classList.toggle('on');
        save();
      });
      box.appendChild(chip);
    }
  };

  const renderPartitions = () => {
    const box = $('block-partitions');
    box.textContent = '';
    const keyword = ($('block-search').value || '').trim().toLowerCase();
    const entries = BMM.allTnameEntries();
    for (const { tname } of entries) {
      const isEnt = ENT_NAMES.has(tname);
      const chip = BMM.el(
        'button',
        {
          type: 'button',
          class: 'chip' + (selectedTnames.has(tname) ? ' on' : '') + (keyword && !tname.toLowerCase().includes(keyword) ? ' hidden' : ''),
          'data-tname': tname
        },
        tname,
        isEnt ? BMM.el('span', { class: 'badge' }, '娱乐') : null
      );
      chip.addEventListener('click', () => {
        if (selectedTnames.has(tname)) selectedTnames.delete(tname);
        else selectedTnames.add(tname);
        chip.classList.toggle('on', selectedTnames.has(tname));
        updateCount();
        save();
      });
      box.appendChild(chip);
    }
    updateCount();
  };

  const updateCount = () => {
    $('block-count').textContent = String(selectedTnames.size);
  };

  /* 按 selectedTnames 刷新 chip 高亮（全选 / 反选 / 娱乐 / 清空共用） */
  const syncPartitionChips = () => {
    document.querySelectorAll('#block-partitions .chip').forEach((chip) => {
      chip.classList.toggle('on', selectedTnames.has(chip.getAttribute('data-tname')));
    });
    updateCount();
  };

  /* ---------- 在看视频 ---------- */
  const getWatch = () => {
    if (!state.home) state.home = {};
    if (!Array.isArray(state.home.watchlist)) state.home.watchlist = [];
    return state.home.watchlist;
  };

  const persistWatch = async () => {
    state.home.watchlist = getWatch().slice(0, WATCH_MAX);
    $('watch-count').textContent = String(state.home.watchlist.length);
    /* 赋回返回值，避免与并发 collect() 产生两份 state */
    state = await BMM.saveSettings(state);
    renderWatchList();
  };

  const renderWatchList = () => {
    const box = $('watch-list');
    if (!box) return;
    box.textContent = '';
    const list = getWatch();
    list.forEach((item, idx) => {
      const thumb = item.pic
        ? BMM.el('img', { class: 'watch-thumb', src: BMM.httpsify ? BMM.httpsify(item.pic) : item.pic, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })
        : BMM.el('div', { class: 'watch-thumb watch-thumb-empty' }, '无封面');
      const card = BMM.el(
        'div',
        { class: 'watch-item' },
        thumb,
        BMM.el(
          'div',
          { class: 'watch-info' },
          BMM.el('div', { class: 'watch-title', title: item.title || '' }, item.title || item.bvid),
          BMM.el('div', { class: 'watch-meta' }, [item.up, fmtDuration(item.duration)].filter(Boolean).join(' · '))
        )
      );
      const ops = BMM.el(
        'div',
        { class: 'watch-ops' },
        BMM.el('button', { type: 'button', class: 'mini', title: '上移', onclick: () => moveWatch(idx, -1) }, '↑'),
        BMM.el('button', { type: 'button', class: 'mini', title: '下移', onclick: () => moveWatch(idx, 1) }, '↓'),
        BMM.el('button', { type: 'button', class: 'mini', title: '删除', onclick: () => removeWatch(idx) }, '×')
      );
      card.appendChild(ops);
      if (item.bvid) {
        card.style.cursor = 'pointer';
        card.title = '打开视频页';
        card.addEventListener('click', (ev) => {
          if (ev.target.closest('.mini')) return;
          window.open(`https://www.bilibili.com/video/${item.bvid}/`, '_blank');
        });
      }
      box.appendChild(card);
    });
    $('watch-count').textContent = String(list.length);
  };

  const moveWatch = async (idx, delta) => {
    const list = getWatch();
    const to = idx + delta;
    if (to < 0 || to >= list.length) return;
    const tmp = list[idx];
    list[idx] = list[to];
    list[to] = tmp;
    await persistWatch();
    flash($('watch-status'), '已调整顺序', true);
  };

  const removeWatch = async (idx) => {
    const list = getWatch();
    list.splice(idx, 1);
    await persistWatch();
    flash($('watch-status'), '已删除', true);
  };

  const addWatch = async () => {
    const input = $('watch-input');
    const raw = (input.value || '').trim();
    const bvid = BMM.bvidOf(raw);
    if (!bvid || !/^BV/.test(bvid)) return flash($('watch-status'), '没识别出 BV 号链接', false);
    const list = getWatch();
    if (list.length >= WATCH_MAX) return flash($('watch-status'), `最多放 ${WATCH_MAX} 个`, false);
    if (list.some((x) => x.bvid === bvid)) return flash($('watch-status'), '这个视频已经在列表里了', false);
    flash($('watch-status'), '正在获取视频信息…', null);
    const info = await fetchVideoInfo(bvid);
    if (!info) return flash($('watch-status'), '获取失败，请稍后重试', false);
    list.push(info);
    input.value = '';
    await persistWatch();
    flash($('watch-status'), '已添加', true);
  };

  const syncQuickSwitch = () => {
    const on = $('block-enabled').checked;
    $('block-quick').checked = on;
    $('block-quick-text').textContent = on ? '拦截已开' : '拦截已关';
  };

  const fill = () => {
    $('home-enabled').checked = !!state.home.enabled;
    $('home-clock').checked = !!state.home.showClock;
    $('home-stats').checked = !!state.home.showStats;
    $('home-watchlist').checked = state.home.showWatchlist !== false;
    $('home-extra').value = (state.home.extraLinks || []).map((x) => `${x.label} | ${x.url}`).join('\n');
    $('watch-max').textContent = String(WATCH_MAX);
    renderWatchList();

    $('rec-enabled').checked = !!state.rec.enabled;
    $('rec-mode').value = state.rec.mode || 'hybrid';
    $('rec-threshold').value = String(state.rec.threshold ?? 60);
    $('rec-threshold-val').textContent = String(state.rec.threshold ?? 60);
    $('rec-hidemode').value = state.rec.hideMode || 'remove';
    $('rec-special').checked = !!state.rec.hideSpecialCards;
    $('rec-score').checked = !!state.rec.showScore;
    $('rec-aimax').value = String(state.rec.aiMax || 20);

    $('block-enabled').checked = !!state.block.enabled;
    syncQuickSwitch();
    $('block-keywords').value = (state.block.keywords || []).join('\n');
    $('block-whitelist').value = (state.block.whitelist || []).join('\n');
    const f = state.block.fields || {};
    $('block-f-title').checked = f.title !== false;
    $('block-f-tags').checked = !!f.tags;
    $('block-f-up').checked = !!f.upname;
    $('block-f-desc').checked = !!f.desc;
    $('block-also').checked = state.block.alsoFilterRec !== false;
    $('block-pass').checked = state.block.allowPass !== false;
    $('block-pause').checked = state.block.allowPause !== false;
    $('block-autoback').value = String(state.block.autoBack || 0);

    $('ai-enabled').checked = !!state.ai.enabled;
    $('ai-summary').checked = !!(state.summary && state.summary.enabled);
    $('ai-summary-auto').checked = !!(state.summary && state.summary.autoWithinDay);
    $('ai-baseurl').value = state.ai.baseUrl || '';
    $('ai-key').value = state.ai.apiKey || '';
    $('ai-model').value = state.ai.model || 'gpt-4o-mini';

    themeMode = (state.ui && state.ui.theme) || 'auto';
    syncThemeSegs();
    renderPauseRow();
  };

  /* 「暂停拦截」状态条：只有暂停中才显示，恢复按钮就地清掉 */
  const renderPauseRow = () => {
    const row = $('pause-row');
    if (!row) return;
    const st = BMM.blockPauseState(state);
    row.hidden = !st;
    if (!st) return;
    $('pause-until').textContent = st.mode === 'today' ? '今天 24:00' : BMM.fmtPauseUntil(st.until);
  };

  const syncThemeSegs = () => {
    document.querySelectorAll('#theme-group .seg').forEach((btn) => {
      btn.classList.toggle('on', btn.getAttribute('data-theme') === themeMode);
    });
  };

  /* ---------- 事件 ---------- */
  const bind = () => {
    document.querySelectorAll('input[type="checkbox"], select, input[type="number"], input[type="text"], input[type="password"], textarea')
      .forEach((el) => {
        /* block-search 与 watch-input 有自己的交互，不走通用保存 */
        if (el.id === 'block-search' || el.id === 'watch-input' || el.id === 'block-quick') return;
        el.addEventListener('change', save);
        if (el.tagName === 'TEXTAREA' || el.type === 'text' || el.type === 'password') {
          el.addEventListener('input', save);
        }
      });

    $('rec-threshold').addEventListener('input', (ev) => {
      $('rec-threshold-val').textContent = ev.target.value;
      save();
    });

    $('block-quick').addEventListener('change', () => {
      $('block-enabled').checked = $('block-quick').checked;
      syncQuickSwitch();
      save();
    });

    $('block-enabled').addEventListener('change', () => {
      syncQuickSwitch();
    });

    /* 提前结束「暂停拦截」：只改 pause，不动表单里可能还没落盘的其他编辑 */
    $('pause-resume').addEventListener('click', async () => {
      await BMM.resumeBlock();
      state = BMM.merge(state, { block: { pause: null } });
      renderPauseRow();
      flash($('save-status'), '已恢复拦截', true);
    });

    /* 从 B 站页面暂停后切回设置页时，状态条要跟上 */
    document.addEventListener('visibilitychange', async () => {
      if (document.hidden) return;
      const fresh = await BMM.loadSettings();
      state = BMM.merge(state, { block: { pause: fresh.block.pause } });
      renderPauseRow();
    });

    $('block-search').addEventListener('input', () => {
      const keyword = ($('block-search').value || '').trim().toLowerCase();
      document.querySelectorAll('#block-partitions .chip').forEach((chip) => {
        const name = chip.getAttribute('data-tname') || '';
        chip.classList.toggle('hidden', !!keyword && !name.toLowerCase().includes(keyword));
      });
    });

    $('theme-group').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.seg');
      if (!btn) return;
      themeMode = btn.getAttribute('data-theme') || 'auto';
      BMM.applyTheme(themeMode);
      syncThemeSegs();
      save();
    });

    BMM.watchSystemTheme(() => {
      if (themeMode === 'auto') BMM.applyTheme('auto');
    });

    $('watch-add').addEventListener('click', addWatch);
    $('watch-input').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        addWatch();
      }
    });

    $('pick-entertainment').addEventListener('click', () => {
      for (const name of ENT_NAMES) selectedTnames.add(name);
      syncPartitionChips();
      save();
    });

    $('select-all-partitions').addEventListener('click', () => {
      for (const { tname } of BMM.allTnameEntries()) selectedTnames.add(tname);
      syncPartitionChips();
      save();
    });

    $('invert-partitions').addEventListener('click', () => {
      for (const { tname } of BMM.allTnameEntries()) {
        if (selectedTnames.has(tname)) selectedTnames.delete(tname);
        else selectedTnames.add(tname);
      }
      syncPartitionChips();
      save();
    });

    $('clear-partitions').addEventListener('click', () => {
      selectedTnames.clear();
      syncPartitionChips();
      save();
    });

    $('ai-authorize').addEventListener('click', async () => {
      const raw = ($('ai-baseurl').value || '').trim();
      if (!raw) return flash($('ai-status'), '先填接口地址', false);
      let origin;
      try {
        origin = new URL(raw).origin;
      } catch (e) {
        return flash($('ai-status'), '接口地址格式不对', false);
      }
      const granted = await chrome.permissions.request({ origins: [origin + '/*'] });
      flash($('ai-status'), granted ? `已授权 ${origin}` : '授权被拒绝', granted);
      save();
    });

    $('ai-test').addEventListener('click', async () => {
      const cfg = collect();
      flash($('ai-status'), '测试中…', null);
      const res = await BMM.send({ type: 'ai:test', payload: { ai: cfg.ai } });
      if (res && res.ok) flash($('ai-status'), `连接正常，${res.latency} ms`, true);
      else flash($('ai-status'), (res && res.error) || '测试失败', false);
    });

    $('reset').addEventListener('click', async () => {
      if (!confirm('确定恢复默认设置？屏蔽分区和关键词都会被清空。')) return;
      state = BMM.clone(BMM.DEFAULTS);
      await BMM.saveSettings(state);
      selectedTnames.clear();
      fill();
      renderHomeLinks();
      renderPartitions();
      flash($('save-status'), '已恢复默认', true);
    });
  };

  (async () => {
    await BMM.loadLearnedTids();
    state = await BMM.loadSettings();
    BMM.applyTheme((state.ui && state.ui.theme) || 'auto');
    $('ver').textContent = 'v' + BMM.VERSION;
    for (const name of state.block.tnames || []) selectedTnames.add(name);
    fill();
    renderHomeLinks();
    renderPartitions();
    bind();
  })();
})();
