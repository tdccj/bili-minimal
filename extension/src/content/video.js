/* 视频页：①命中屏蔽规则则拦截 ②按相关度过滤右侧推荐 */
(() => {
  const BMM = globalThis.BMM;

  const LIST_SELECTORS = ['.recommend-list-v1 .rec-list', '#reco_list', '.rec-list'];
  const PASS_KEY = 'bmm.passStore';
  /* 「暂停拦截」不白给：连续放行两次之后才在拦截页露出来 */
  const PASS_STAT_KEY = 'bmm.passStats';
  const PASS_STAT_WINDOW = 30 * 60 * 1000;

  const readPass = () => {
    try {
      return JSON.parse(sessionStorage.getItem(PASS_KEY) || '{}');
    } catch (e) {
      return {};
    }
  };

  const readPassStats = () => {
    try {
      const raw = JSON.parse(sessionStorage.getItem(PASS_STAT_KEY) || '{}');
      return { n: Number(raw.n) || 0, at: Number(raw.at) || 0 };
    } catch (e) {
      return { n: 0, at: 0 };
    }
  };

  /* 30 分钟内的连续放行次数（和单视频放行时长同一窗口，过期就不算「连续」） */
  const recentPassCount = () => {
    const { n, at } = readPassStats();
    return Date.now() - at <= PASS_STAT_WINDOW ? n : 0;
  };

  const bumpPassStats = () => {
    const prev = readPassStats();
    /* 上一次放行已经超出窗口就重新数，别让昨天攒的次数把今天的一次算成「连续」 */
    const fresh = Date.now() - prev.at <= PASS_STAT_WINDOW ? prev.n : 0;
    const next = { n: fresh + 1, at: Date.now() };
    try {
      sessionStorage.setItem(PASS_STAT_KEY, JSON.stringify(next));
    } catch (e) {
      /* ignore */
    }
    return next.n;
  };

  const isPassed = (bvid) => {
    const store = readPass();
    const until = store[bvid] || 0;
    return until > Date.now();
  };

  const setPassed = (bvid) => {
    const store = readPass();
    store[bvid] = Date.now() + 30 * 60 * 1000;
    try {
      sessionStorage.setItem(PASS_KEY, JSON.stringify(store));
    } catch (e) {
      /* ignore */
    }
  };

  const hasBlockRules = (block) =>
    !!(block && block.enabled && ((block.tnames || []).length || (block.keywords || []).length));

  BMM.mountVideo = (settings) => {
    let destroyed = false;
    let lastBvid = '';
    let detail = null;
    let busy = false;
    let showAll = false;
    let toastDismissed = false;
    let hiddenShown = false;
    let interceptShown = false;
    let aiError = '';
    let timer = null;
    let curtainEl = null;
    let overlayEl = null;
    let summaryMounted = null;
    let entryEl = null;
    let summaryPageOpen = false;
    /* 本页会话里已经自动打开过总结的 bvid，避免 tick/refresh 反复弹 */
    const autoSummaryTried = new Set();
    let pausedStates = null;
    let countdownTimer = null;
    let muteTimer = null;
    const scores = new Map(); // bvid -> { local, ai, final, reasons, cand, blocked }
    const aiAsked = new Set();

    /* ---------- 幕布：规则检查期间先遮住，避免内容闪一下 ---------- */
    const showCurtain = () => {
      if (curtainEl || document.getElementById('bmm-curtain')) return;
      curtainEl = BMM.el(
        'div',
        { id: 'bmm-curtain', class: 'bmm-curtain' },
        BMM.el('div', { class: 'bmm-curtain-box' }, BMM.el('span', { class: 'bmm-spinner' }), '正在核对屏蔽规则…')
      );
      (document.body || document.documentElement).appendChild(curtainEl);
    };

    const hideCurtain = () => {
      if (curtainEl && curtainEl.parentNode) curtainEl.parentNode.removeChild(curtainEl);
      curtainEl = null;
    };

    /* ---------- 拦截页 ---------- */
    const removeOverlay = () => {
      clearInterval(countdownTimer);
      clearInterval(muteTimer);
      countdownTimer = null;
      muteTimer = null;
      if (summaryMounted) {
        try {
          summaryMounted.destroy();
        } catch (e) {
          /* ignore */
        }
        summaryMounted = null;
      }
      if (overlayEl && overlayEl.parentNode) overlayEl.parentNode.removeChild(overlayEl);
      overlayEl = null;
      document.documentElement.classList.remove('bmm-blocked');
    };

    /* ---------- 未被拦截的视频：右下角入口 + 独立总结页 ---------- */
    const dropEntry = () => {
      if (entryEl) {
        entryEl.remove();
        entryEl = null;
      }
    };

    const pauseVideos = () => {
      const list = [...document.querySelectorAll('video')];
      const states = list.map((v) => ({ v, paused: v.paused, muted: v.muted }));
      list.forEach((v) => {
        try {
          v.pause();
          v.muted = true;
        } catch (e) {
          /* ignore */
        }
      });
      return states;
    };

    const restoreVideos = (states) => {
      (states || []).forEach(({ v, paused, muted }) => {
        try {
          v.muted = muted;
          if (!paused) v.play();
        } catch (e) {
          /* ignore */
        }
      });
    };

    const closeSummaryPage = () => {
      if (!summaryPageOpen) return;
      summaryPageOpen = false;
      removeOverlay();
      restoreVideos(pausedStates);
      pausedStates = null;
      ensureEntry();
    };

    /* 总结页：复用拦截页的遮罩与卡片样式，只是不显示任何拦截相关内容 */
    const showSummaryOverlay = (cur) => {
      removeOverlay();
      document.documentElement.classList.add('bmm-blocked');
      summaryPageOpen = true;

      const summary = BMM.mountSummary({
        cur,
        settings,
        aiReady: !!(settings.ai && settings.ai.baseUrl),
        autoOpen: true,
        hideSwitch: true,
        onBehind: (behind) => {
          if (overlayEl) overlayEl.classList.toggle('bmm-behind', !!behind);
          document.documentElement.classList.toggle('bmm-blocked', !behind);
        },
        onJump: (sec) => {
          closeSummaryPage();
          document.querySelectorAll('video').forEach((v) => {
            try {
              if (Number(sec) > 0) v.currentTime = Number(sec);
              v.muted = false;
              v.play();
            } catch (e) {
              /* ignore */
            }
          });
        }
      });

      const card = BMM.el(
        'div',
        { class: 'bmm-block-card bmm-sum-card' },
        BMM.el('div', { class: 'bmm-block-tag' }, 'AI 总结'),
        BMM.el('h1', { class: 'bmm-block-h' }, cur.title || '(无标题)'),
        BMM.el(
          'p',
          { class: 'bmm-block-meta' },
          [cur.tname || BMM.tnameOfTid(cur.tid), cur.up].filter(Boolean).join(' · ')
        ),
        summary.el,
        BMM.el(
          'div',
          { class: 'bmm-block-actions bmm-sum-back' },
          BMM.el('button', { type: 'button', class: 'bmm-btn bmm-close-back', onclick: () => closeSummaryPage() }, '关闭，回到视频')
        )
      );

      summaryMounted = summary;
      overlayEl = BMM.el(
        'div',
        { id: 'bmm-block-root', class: 'bmm-block bmm-sum-page' },
        BMM.el('div', { class: 'bmm-block-glow' }),
        card,
        /* 右上角常驻的关闭：卡片滚动时也跟着，不用滚到底找按钮 */
        BMM.el(
          'button',
          {
            type: 'button',
            class: 'bmm-close-x',
            title: '关闭，回到视频（Esc）',
            'aria-label': '关闭',
            onclick: () => closeSummaryPage()
          },
          '×'
        )
      );
      (document.body || document.documentElement).appendChild(overlayEl);
    };

    const openSummaryPage = () => {
      if (destroyed || summaryPageOpen) return;
      const bvid = lastBvid || BMM.bvidOf(location.pathname);
      if (!bvid) return;
      dropEntry();
      pausedStates = pauseVideos();
      const cur = (detail && detail.current) || {
        bvid,
        title: (document.title || '').replace(/_哔哩哔哩.*$/, ''),
        tid: 0,
        tname: '',
        tags: [],
        up: '',
        desc: '',
        duration: 0,
        pubdate: 0,
        cid: 0,
        aid: 0,
        mid: 0
      };
      showSummaryOverlay(cur);
    };

    /* 发布未满 24h：复用独立总结页（autoOpen），不碰拦截页开关 */
    const maybeAutoSummary = (cur) => {
      if (destroyed || summaryPageOpen || overlayEl) return;
      const sum = settings.summary;
      if (!sum || !sum.enabled || !sum.autoWithinDay || !BMM.mountSummary) return;
      const bvid = cur && cur.bvid;
      if (!bvid || autoSummaryTried.has(bvid)) return;
      const pub = Number(cur.pubdate) || 0;
      if (!pub) return;
      const ageSec = Date.now() / 1000 - pub;
      if (ageSec < 0 || ageSec > 86400) return;
      if (isPlayerFullscreen()) return;
      autoSummaryTried.add(bvid);
      openSummaryPage();
    };

    const ensureEntry = () => {
      if (destroyed) return;
      if (!settings.summary || !settings.summary.enabled || !BMM.mountSummary) return;
      if (overlayEl) return; /* 拦截页 / 总结页打开时不显示入口 */
      if (entryEl && entryEl.isConnected) return;
      entryEl = BMM.el(
        'button',
        {
          id: 'bmm-sum-entry',
          type: 'button',
          class: 'bmm-sum-entry',
          title: '根据字幕总结这个视频的核心论点、结论和数据',
          onclick: () => openSummaryPage()
        },
        'AI 总结'
      );
      (document.body || document.documentElement).appendChild(entryEl);
    };

    const syncEntryVisibility = () => {
      if (!entryEl) return;
      entryEl.classList.toggle('bmm-entry-hidden', isPlayerFullscreen());
    };

    const showOverlay = (cur, hit) => {
      removeOverlay();
      document.documentElement.classList.add('bmm-blocked');

      const passBtn = settings.block.allowPass
        ? BMM.el(
            'button',
            {
              class: 'bmm-btn',
              onclick: () => {
                /* 先写 sessionStorage（同步），再刷新：反过来的话刷新后还会被拦。
                 * 刷新能一并清掉拦截时的暂停 / 静音 / 幕布，播放器状态更干净。 */
                bumpPassStats();
                setPassed(cur.bvid);
                location.reload();
              }
            },
            '本次继续观看'
          )
        : null;

      /* 暂停拦截：先等设置落盘再刷新，否则刷新后读到的还是旧设置，下一秒又被拦 */
      const pauseBtn = (mode, label, title) =>
        BMM.el(
          'button',
          {
            type: 'button',
            class: 'bmm-pause-btn',
            title,
            onclick: async () => {
              await BMM.pauseBlock(mode);
              location.reload();
            }
          },
          label
        );

      /* 逃生口别一上来就给：连续两次「本次继续观看」之后才露出「暂停拦截」 */
      const showPause = settings.block.allowPause !== false && recentPassCount() >= 2;
      const pauseRow = !showPause
        ? null
        : BMM.el(
            'div',
            { class: 'bmm-block-pause' },
            BMM.el('span', { class: 'bmm-pause-label' }, '总被拦？'),
            pauseBtn('hour', '暂停拦截 30 分钟', '30 分钟内所有视频都不再拦截，到点自动恢复'),
            pauseBtn('today', '今天都不拦截', '今天剩下的时间都不再拦截，24:00 自动恢复'),
            BMM.el('span', { class: 'bmm-pause-note' }, '设置页可随时恢复')
          );

      const autoBack = Number(settings.block.autoBack) || 0;
      const hintEl =
        settings.block.allowPass || autoBack > 0
          ? BMM.el(
              'p',
              { class: 'bmm-block-hint', id: 'bmm-block-hint' },
              settings.block.allowPass ? '「本次继续观看」仅对当前视频、30 分钟内有效' : ''
            )
          : null;

      const card = BMM.el(
        'div',
        { class: 'bmm-block-card' },
        BMM.el('div', { class: 'bmm-block-tag' }, '已按你的规则拦截'),
        BMM.el('h1', { class: 'bmm-block-h' }, `命中${hit.type}：${hit.value}`),
        BMM.el('p', { class: 'bmm-block-title' }, cur.title || '(无标题)'),
        BMM.el(
          'p',
          { class: 'bmm-block-meta' },
          [cur.tname || BMM.tnameOfTid(cur.tid) || '未知分区', cur.up].filter(Boolean).join(' · ')
        ),
        BMM.el(
          'div',
          { class: 'bmm-block-actions' },
          BMM.el('button', { class: 'bmm-btn bmm-btn-primary', onclick: () => (location.href = 'https://www.bilibili.com/') }, '返回首页'),
          passBtn,
          BMM.el('button', { class: 'bmm-btn', onclick: () => BMM.send({ type: 'open:options' }) }, '修改规则')
        ),
        hintEl
      );

      /* AI 总结开关：只读字幕提炼论点/结论/数据，不播放视频；点时间戳才跳到那一段并解除本次拦截 */
      if (settings.summary && settings.summary.enabled && BMM.mountSummary) {
        summaryMounted = BMM.mountSummary({
          cur,
          settings,
          aiReady: !!(settings.ai && settings.ai.baseUrl),
          onBehind: (behind) => {
            if (overlayEl) overlayEl.classList.toggle('bmm-behind', !!behind);
            /* 让位时把页面滚动还回去，B 站面板才能正常操作 */
            document.documentElement.classList.toggle('bmm-blocked', !behind);
          },
          onJump: (sec) => {
            setPassed(cur.bvid);
            removeOverlay();
            applyCards();
            document.querySelectorAll('video').forEach((v) => {
              try {
                if (Number(sec) > 0) v.currentTime = Number(sec);
                v.muted = false;
                v.play();
              } catch (e) {
                /* ignore */
              }
            });
          }
        });
        card.appendChild(summaryMounted.el);
      }

      /* 暂停行永远在最底下：AI 总结紧跟着主按钮，逃生口不能抢它的位置 */
      if (pauseRow) card.appendChild(pauseRow);

      overlayEl = BMM.el('div', { id: 'bmm-block-root', class: 'bmm-block' }, BMM.el('div', { class: 'bmm-block-glow' }), card);
      (document.body || document.documentElement).appendChild(overlayEl);

      /* 别让它在背后出声 */
      let tries = 0;
      muteTimer = setInterval(() => {
        tries++;
        document.querySelectorAll('video').forEach((v) => {
          try {
            v.pause();
            v.muted = true;
          } catch (e) {
            /* ignore */
          }
        });
        if (tries > 20 || destroyed) clearInterval(muteTimer);
      }, 300);

      if (autoBack > 0) {
        let left = autoBack;
        const hint = card.querySelector('#bmm-block-hint');
        const tick = () => {
          if (hint) hint.textContent = `${left} 秒后自动返回首页`;
          if (left <= 0) {
            clearInterval(countdownTimer);
            location.href = 'https://www.bilibili.com/';
            return;
          }
          left--;
        };
        tick();
        countdownTimer = setInterval(tick, 1000);
      }
    };

    /* ---------- 收集右侧推荐卡片 ---------- */
    const collectCards = () => {
      const out = [];
      const seen = new Set();
      for (const sel of LIST_SELECTORS) {
        let lists;
        try {
          lists = document.querySelectorAll(sel);
        } catch (e) {
          continue;
        }
        for (const list of lists) {
          for (const child of list.children) {
            if (!child || child.nodeType !== 1 || seen.has(child)) continue;
            seen.add(child);
            const link = child.querySelector('a[href*="/video/"]');
            const bvid = link ? BMM.bvidOf(link.getAttribute('href')) : null;
            const titleEl = child.querySelector('p.title, .title');
            const title = titleEl ? (titleEl.getAttribute('title') || titleEl.textContent || '').trim() : '';
            const upEl = child.querySelector('.upname .name, .up-name, .name');
            const up = upEl ? (upEl.textContent || '').trim() : '';
            out.push({ el: child, bvid, title, up, isSpecial: !bvid });
          }
        }
      }
      return out;
    };

    /* ---------- 打分 ---------- */
    const recomputeFinal = () => {
      const mode = settings.rec.mode;
      for (const s of scores.values()) {
        if (mode === 'ai') s.final = s.ai != null ? s.ai : s.local;
        else if (mode === 'hybrid') s.final = s.ai != null ? Math.round(s.ai * 0.7 + s.local * 0.3) : s.local;
        else s.final = s.local;
      }
    };

    const scoreCards = async (cur) => {
      const cards = collectCards();
      if (!cards.length) return;
      const related = new Map(((detail && detail.related) || []).map((x) => [x.bvid, x]));

      /* 关联接口里没有的卡片：少量补充拉取（有缓存，最多 5 个/轮） */
      const unknown = cards.filter((c) => c.bvid && !related.has(c.bvid) && !scores.has(c.bvid));
      for (const card of unknown.slice(0, 5)) {
        if (destroyed) return;
        const meta = await BMM.api.meta(card.bvid);
        if (meta) related.set(card.bvid, meta);
      }
      if (destroyed) return;

      for (const card of cards) {
        if (!card.bvid || scores.has(card.bvid)) continue;
        const cand = related.get(card.bvid) || {
          bvid: card.bvid,
          title: card.title,
          tname: '',
          tid: 0,
          up: card.up,
          duration: 0
        };
        const local = BMM.heuristicScore(cur, cand);
        let blocked = null;
        if (settings.block.alsoFilterRec && hasBlockRules(settings.block)) {
          blocked = BMM.evaluateBlock(
            { ...cand, tags: [], desc: '' },
            { ...settings.block, fields: { title: true, tags: false, upname: false, desc: false } }
          );
        }
        scores.set(card.bvid, { local: local.score, reasons: local.reasons, cand, blocked, ai: null, final: local.score });
      }
      recomputeFinal();

      const rec = settings.rec;
      if (rec.mode === 'local' || !settings.ai.enabled) return;

      const need = cards
        .filter((c) => c.bvid && !aiAsked.has(c.bvid))
        .sort((a, b) => ((scores.get(b.bvid) || {}).local || 0) - ((scores.get(a.bvid) || {}).local || 0))
        .slice(0, Math.max(5, Number(rec.aiMax) || 20));
      if (!need.length) return;

      need.forEach((c) => aiAsked.add(c.bvid));
      const res = await BMM.send({
        type: 'ai:score',
        payload: {
          current: {
            bvid: cur.bvid,
            title: cur.title,
            tname: cur.tname || BMM.tnameOfTid(cur.tid),
            tags: cur.tags || [],
            up: cur.up,
            desc: cur.desc
          },
          candidates: need.map((c) => {
            const meta = (scores.get(c.bvid) || {}).cand || {};
            return {
              bvid: c.bvid,
              title: meta.title || c.title,
              tname: meta.tname || '',
              up: meta.up || c.up
            };
          })
        }
      });
      if (destroyed) return;
      if (res && res.ok && res.results) {
        aiError = '';
        for (const bvid of Object.keys(res.results)) {
          const s = scores.get(bvid);
          if (!s) continue;
          s.ai = res.results[bvid].score;
          s.aiReason = res.results[bvid].reason || '';
        }
        recomputeFinal();
      } else if (res && !res.ok) {
        aiError = res.error || 'AI 调用失败';
        BMM.log('AI 失败', aiError);
      }
    };

    /* ---------- 应用隐藏 ---------- */
    /* 播放器全屏（网页全屏 / 真全屏）时藏起来，别挡画面 */
    const isPlayerFullscreen = () => {
      if (document.fullscreenElement || document.webkitFullscreenElement) return true;
      return !!document.querySelector('[data-screen="full"], [data-screen="web"]');
    };

    /* 提示条做成悬浮条：绝不往 B 站 Vue 管理的容器里插节点，避免打乱它的 vdom diff */
    const updateNote = (hidden) => {
      let note = document.getElementById('bmm-rec-note');
      const fullscreen = isPlayerFullscreen();
      const need = (hidden > 0 || !!aiError || showAll) && !toastDismissed && !fullscreen;

      if (!need) {
        if (note) note.remove();
        return;
      }
      if (!note) {
        note = BMM.el('div', { id: 'bmm-rec-note', class: 'bmm-rec-note' });
        (document.body || document.documentElement).appendChild(note);
      }
      /* 右下角有「AI 总结」入口时，浮条往上让一格 */
      note.style.bottom = entryEl ? '66px' : '';

      /* 内容没变就不重建，避免每秒刷新导致闪烁 */
      const sig = [hidden, aiError, showAll ? 1 : 0].join('|');
      if (note.dataset.bmmSig === sig) return;
      note.dataset.bmmSig = sig;

      note.textContent = '';
      if (showAll) {
        note.append(
          BMM.el('span', { class: 'bmm-note-text' }, `已临时显示全部推荐${hidden ? `（其中 ${hidden} 条被判为不相关）` : ''}`),
          BMM.el('button', { class: 'bmm-note-link', onclick: () => { showAll = false; applyCards(); } }, '恢复过滤')
        );
      } else {
        note.append(
          BMM.el('span', { class: 'bmm-note-text' }, `已过滤 ${hidden} 条不相关推荐`),
          BMM.el('button', { class: 'bmm-note-link', onclick: () => { showAll = true; applyCards(); } }, '显示')
        );
      }
      note.append(
        BMM.el(
          'button',
          {
            class: 'bmm-note-close',
            title: '关闭提示（本次打开页面内不再显示）',
            'aria-label': '关闭',
            onclick: () => {
              toastDismissed = true;
              applyCards();
            }
          },
          '×'
        )
      );
      if (aiError) {
        note.append(BMM.el('div', { class: 'bmm-note-err' }, `AI 过滤未生效：${aiError}`));
      }
    };

    const applyCards = () => {
      if (destroyed) return;
      const rec = settings.rec;
      const threshold = Number(rec.threshold) || 60;
      const dim = rec.hideMode === 'dim';
      const cards = collectCards();
      let hidden = 0;

      for (const card of cards) {
        const s = card.bvid ? scores.get(card.bvid) : null;
        let hide = false;
        if (!showAll && rec.enabled) {
          if (card.isSpecial && rec.hideSpecialCards) hide = true;
          else if (s && s.blocked) hide = true;
          else if (s && s.final < threshold) hide = true;
        }
        card.el.classList.toggle('bmm-hide', hide && !dim);
        card.el.classList.toggle('bmm-dim', hide && dim);
        if (hide) hidden++;

        if (rec.showScore && s) {
          const tip = [`相关度 ${s.final}`].concat(s.aiReason ? [s.aiReason] : s.reasons.slice(0, 3)).join(' · ');
          card.el.setAttribute('data-bmm-score', tip);
          card.el.title = tip;
        }
      }

      updateNote(hidden);

      syncEntryVisibility();

      if (hidden > 0 && !hiddenShown) {
        hiddenShown = true;
        BMM.send({ type: 'stats:bump', field: 'hidden', n: hidden });
      }
    };

    /* ---------- 主流程 ---------- */
    const refresh = async () => {
      const bvid = BMM.bvidOf(location.pathname);
      if (!bvid) return;
      if (bvid !== lastBvid) {
        lastBvid = bvid;
        scores.clear();
        aiAsked.clear();
        showAll = false;
        hiddenShown = false;
        interceptShown = false;
        aiError = '';
        detail = null;
        removeOverlay();
      }

      if (hasBlockRules(settings.block) && !BMM.blockPaused(settings) && !isPassed(bvid)) showCurtain();

      const data = await BMM.api.detail(bvid);
      if (destroyed) return;
      detail = data;

      const cur = data
        ? data.current
        : {
            bvid,
            title: (document.title || '').replace(/_哔哩哔哩.*$/, ''),
            tname: '',
            tid: 0,
            tags: [],
            up: '',
            duration: 0
          };

      /* 1. 拦截判定（「暂停拦截」期间整段跳过；到期后下一次进视频页自动恢复） */
      let blocked = false;
      if (hasBlockRules(settings.block) && !BMM.blockPaused(settings) && !isPassed(bvid)) {
        const hit = BMM.evaluateBlock(cur, settings.block);
        if (hit) {
          blocked = true;
          showOverlay(cur, hit);
          if (!interceptShown) {
            interceptShown = true;
            BMM.send({ type: 'stats:bump', field: 'intercepts', n: 1 });
          }
        }
      }
      hideCurtain();
      /* 没被拦截：给一个总结入口，不打扰；被拦截时用拦截页里的开关 */
      if (blocked) dropEntry();
      else {
        ensureEntry();
        maybeAutoSummary(cur);
      }

      /* 2. 推荐过滤 */
      if (settings.rec.enabled) {
        await scoreCards(cur);
        if (destroyed) return;
      }
      applyCards();
    };

    const tick = async () => {
      if (destroyed) return;
      const bvid = BMM.bvidOf(location.pathname);
      if (!bvid) return;
      if (bvid !== lastBvid) {
        await refresh();
        return;
      }
      if (busy) return;
      if (settings.rec.enabled && detail) {
        const cards = collectCards();
        const unscored = cards.some((c) => c.bvid && !scores.has(c.bvid));
        if (unscored) {
          busy = true;
          try {
            await scoreCards(detail.current);
          } finally {
            busy = false;
          }
          if (destroyed) return;
        }
      }
      applyCards();
    };

    const onFsChange = () => applyCards();
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);

    /* Esc 只关独立总结页，不影响拦截页 */
    const onKeydown = (ev) => {
      if (ev.key === 'Escape' && summaryPageOpen) closeSummaryPage();
    };
    document.addEventListener('keydown', onKeydown, true);

    refresh();
    timer = setInterval(tick, 1000);

    return {
      destroy() {
        destroyed = true;
        clearInterval(timer);
        document.removeEventListener('fullscreenchange', onFsChange);
        document.removeEventListener('webkitfullscreenchange', onFsChange);
        document.removeEventListener('keydown', onKeydown, true);
        hideCurtain();
        removeOverlay();
        if (summaryMounted) {
          try {
            summaryMounted.destroy();
          } catch (e) {
            /* ignore */
          }
          summaryMounted = null;
        }
        const note = document.getElementById('bmm-rec-note');
        if (note) note.remove();
        document.querySelectorAll('.bmm-hide, .bmm-dim').forEach((el) => el.classList.remove('bmm-hide', 'bmm-dim'));
        document.querySelectorAll('[data-bmm-score]').forEach((el) => {
          el.removeAttribute('data-bmm-score');
          el.removeAttribute('title');
        });
      }
    };
  };
})();
