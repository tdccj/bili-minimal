/* 拦截页上的「AI 总结」开关与结果面板
 * 只做一件事：把字幕/官方摘要交给 background 提炼，然后把论点 / 结论 / 数据摆出来，
 * 让用户不用播放视频就知道它讲了什么。刻意不做流式（状态文案足够），保持代码简单。
 */
(() => {
  const BMM = globalThis.BMM;

  const fmtChars = (n) => (n >= 10000 ? `${(n / 10000).toFixed(1)} 万字` : `${n} 字`);

  BMM.mountSummary = ({ cur, settings, aiReady, onJump, onBehind, autoOpen, hideSwitch }) => {
    let destroyed = false;
    let open = false;
    let busy = false;
    let state = 'idle';
    let data = null;
    let errorText = '';
    let statusTextEl = null;
    let kaTimer = null;
    let lastMeta = null;
    let plainText = '';

    /* 拦截页里是「开关 + 说明」；独立总结页直接展开，不需要这一行 */
    const head = hideSwitch
      ? null
      : BMM.el(
          'div',
          { class: 'bmm-sum-head' },
          BMM.el(
            'button',
            {
              type: 'button',
              class: 'bmm-switch',
              role: 'switch',
              'aria-checked': 'false',
              'aria-label': 'AI 总结开关'
            },
            BMM.el('span', { class: 'bmm-switch-knob' })
          ),
          BMM.el('span', { class: 'bmm-sum-label' }, 'AI 总结'),
          BMM.el('span', { class: 'bmm-sum-tip' }, '根据字幕总结')
        );

    const body = BMM.el('div', { class: 'bmm-sum-body', hidden: true });
    const root = BMM.el('div', { class: 'bmm-sum' }, head, body);
    const switchEl = head ? head.querySelector('.bmm-switch') : null;

    /* 原生 append(null) 会把 null 当字符串插进去，统一走这个口子 */
    const add = (...children) => {
      for (const child of children) {
        if (child === null || child === undefined || child === false) continue;
        body.append(child);
      }
    };

    /* ---------- 状态行 ---------- */
    const setStatus = (text, spinning) => {
      body.textContent = '';
      body.hidden = false;
      statusTextEl = BMM.el('span', { class: 'bmm-sum-status-text' }, text);
      body.append(
        BMM.el(
          'div',
          { class: 'bmm-sum-status' },
          spinning ? BMM.el('span', { class: 'bmm-spinner' }) : null,
          statusTextEl
        )
      );
    };

    /* 进度更新：只改文字，不重建节点 */
    const patchStatus = (text) => {
      if (statusTextEl && statusTextEl.isConnected) statusTextEl.textContent = text;
      else setStatus(text, true);
    };

    const setError = (text, hint) => {
      state = 'error';
      errorText = text;
      body.textContent = '';
      body.hidden = false;
      body.append(
        BMM.el('div', { class: 'bmm-sum-err' }, text),
        hint ? BMM.el('div', { class: 'bmm-sum-hint' }, hint) : null,
        BMM.el(
          'div',
          { class: 'bmm-sum-actions' },
          BMM.el('button', { type: 'button', class: 'bmm-btn', onclick: () => start() }, '重试'),
          BMM.el('button', { type: 'button', class: 'bmm-btn', onclick: () => BMM.send({ type: 'open:options' }) }, '打开设置')
        )
      );
    };

    /* ---------- 动作条：点赞 / 投币 / 收藏 / 分享 / 关注 ----------
     * 界面自己画（原生按钮塞进来样式不统一），动作仍然转发给页面上的原按钮，
     * 走 B 站自己的逻辑：登录态、已赞状态、投币面板、收藏夹都交给它处理，不调任何接口。
     * 分享是自己实现的「复制链接」，不弹窗、不遮挡。
     */
    const ACTION_DEFS = [
      { key: 'like', cls: 'video-like', label: '点赞' },
      { key: 'coin', cls: 'video-coin', label: '投币' },
      { key: 'fav', cls: 'video-fav', label: '收藏' }
    ];

    const backBtn = BMM.el(
      'button',
      { type: 'button', class: 'bmm-back-sum', onclick: () => setBehind(false) },
      '← 回到总结'
    );
    try {
      (document.body || document.documentElement).appendChild(backBtn);
    } catch (e) {
      /* ignore */
    }

    /* 投币 / 收藏会弹 B 站自己的面板，遮罩让位后按钮浮上来 */
    function setBehind(on) {
      if (destroyed) return;
      backBtn.classList.toggle('show', !!on);
      if (onBehind) {
        try {
          onBehind(!!on);
        } catch (e) {
          /* ignore */
        }
      }
      if (!on) refreshActions();
    }

    const textOf = (el) => String((el && el.textContent) || '').replace(/\s+/g, ' ').trim();

    const findAction = (cls) => {
      const el = document.querySelector('.' + cls);
      /* 只认工具栏里的按钮，避免误抓别处的同名 class */
      if (!el) return null;
      return el.closest('#arc_toolbar_report, .video-toolbar-left, .video-toolbar, .video-toolbar-module') || el;
    };

    const countOf = (el) => {
      if (!el) return '';
      const numEl =
        el.querySelector('.video-toolbar-item-text, .video-toolbar-item-text span, .num, .count') || null;
      const raw = numEl ? textOf(numEl) : textOf(el);
      const m = raw.match(/\d[\d.,]*\s*[万亿]?/);
      return m ? m[0].replace(/\s+/g, '') : '';
    };

    const isActive = (el) =>
      !!el &&
      (el.classList.contains('on') ||
        el.classList.contains('active') ||
        el.classList.contains('liked') ||
        el.getAttribute('aria-pressed') === 'true');

    /* 关注按钮：视频页在 UP 主信息区右侧，结构改版过几次，多给几个候选 */
    const FOLLOW_SELECTORS = [
      '.up-info--right .follow-btn',
      '.up-panel-container .follow-btn',
      '.up-info .follow-btn',
      '.follow-btn',
      '.bili-follow-button'
    ];

    const findFollow = () => {
      for (const sel of FOLLOW_SELECTORS) {
        const el = document.querySelector(sel);
        if (el) return el;
      }
      const box = document.querySelector('.up-info--right, .up-panel-container, .up-info');
      if (!box) return null;
      return (
        [...box.querySelectorAll('button, div, span, a')].find((el) => {
          const t = textOf(el);
          return t.length <= 6 && /^(\+ ?)?关注$|^已关注$|^取消关注$/.test(t) && el.children.length <= 2;
        }) || null
      );
    };

    const followActive = (el) => /已关注|取消关注/.test(textOf(el)) || isActive(el);

    const copyText = async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {
        /* 某些页面环境不给 clipboard，退回 execCommand */
      }
      try {
        const ta = BMM.el('textarea', { style: { position: 'fixed', top: '-9999px', opacity: '0' } });
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch (e) {
        return false;
      }
    };

    /* ---------- 导出 Markdown ---------- */
    const pad2 = (n) => String(n).padStart(2, '0');

    const fmtDuration = (sec) => {
      const total = Math.max(0, Math.floor(Number(sec) || 0));
      if (!total) return '';
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const secLeft = total % 60;
      return h ? `${h}:${pad2(m)}:${pad2(secLeft)}` : `${m}:${pad2(secLeft)}`;
    };

    const fmtDate = (sec) => {
      const n = Number(sec) || 0;
      if (!n) return '';
      const d = new Date(n * 1000);
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    };

    const nowStamp = () => {
      const d = new Date();
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    };

    const videoUrl = () => {
      let p = '';
      try {
        p = new URLSearchParams(location.search).get('p') || '';
      } catch (e) {
        /* ignore */
      }
      return `https://www.bilibili.com/video/${cur.bvid}/${p && p !== '1' ? '?p=' + encodeURIComponent(p) : ''}`;
    };

    const mdEscape = (text) => String(text == null ? '' : text).replace(/\|/g, '\\|').replace(/\n+/g, ' ');

    const buildMarkdown = () => {
      const meta = lastMeta || {};
      const lines = [];
      const tname = cur.tname || BMM.tnameOfTid(cur.tid) || '未知';

      lines.push(`# ${cur.title || '(无标题)'}`, '');
      lines.push('| 项 | 内容 |', '| --- | --- |');
      lines.push(`| 分区 | ${mdEscape(tname)} |`);
      lines.push(`| UP 主 | ${mdEscape(cur.up || '未知')} |`);
      const dur = fmtDuration(cur.duration);
      if (dur) lines.push(`| 时长 | ${dur} |`);
      const pub = fmtDate(cur.pubdate);
      if (pub) lines.push(`| 发布 | ${pub} |`);
      lines.push(`| 链接 | ${videoUrl()} |`);
      lines.push(`| 导出时间 | ${nowStamp()} |`);
      lines.push('');

      if (data) {
        if (data.tldr) lines.push('## 一句话', '', data.tldr, '');
        if ((data.points || []).length) {
          lines.push('## 核心论点', '');
          for (const p of data.points) {
            lines.push(`- **${p.claim}**${p.ts ? ` \`[${p.ts}]\`` : ''}`);
            if (p.evidence) lines.push(`  - ${p.evidence}`);
          }
          lines.push('');
        }
        if ((data.conclusions || []).length) {
          lines.push('## 结论', '');
          for (const c of data.conclusions) lines.push(`- ${c}`);
          lines.push('');
        }
        if ((data.data || []).length) {
          lines.push('## 数据', '', '| 指标 | 数值 | 条件 | 时间 |', '| --- | --- | --- | --- |');
          for (const d of data.data) {
            lines.push(`| ${mdEscape(d.item)} | ${mdEscape(d.value)} | ${mdEscape(d.context)} | ${d.ts || ''} |`);
          }
          lines.push('');
        }
        if ((data.caveats || []).length) {
          lines.push('## 前提与局限', '');
          for (const c of data.caveats) lines.push(`- ${c}`);
          lines.push('');
        }
      } else if (plainText) {
        lines.push('## 内容（平台生成的总结原文）', '', plainText, '');
      } else {
        return '';
      }

      lines.push('---', '');
      const sourceLabel = meta.source === 'official' ? 'B站官方 AI 总结' : meta.lang || 'B站字幕';
      lines.push(`- 来源：${sourceLabel}${meta.chars ? ` · ${fmtChars(meta.chars)}` : ''}`);
      if (meta.model) lines.push(`- 由 ${meta.model} 提炼，可能有遗漏，画面信息未纳入`);
      lines.push(`- 导出扩展：B站极简 v${BMM.VERSION || ''}`.replace(/\s+$/, ''));
      return lines.join('\n');
    };

    const safeFileName = (text) =>
      String(text || '')
        .replace(/[\\/:*?"<>|\r\n]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80) || 'bilibili-summary';

    const downloadText = (text, filename) => {
      try {
        const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        (document.body || document.documentElement).appendChild(a);
        a.click();
        setTimeout(() => {
          a.remove();
          URL.revokeObjectURL(url);
        }, 1500);
        return true;
      } catch (e) {
        BMM.log('导出失败', e);
        return false;
      }
    };

    /* ---------- 导出长图：优先用 html2canvas 直接渲染面板本体 ----------
     * 把总结卡片克隆到屏幕外（z-index 负值，藏在拦截遮罩后面，用户看不见），
     * 解除 max-height / overflow 让内容完整展开，再交给 html2canvas 渲染。
     * 卡片里没有跨域图片，CSS 变量也由同文档样式解析，所以失败点很少；
     * 万一失败（库没加载 / 特殊环境）自动退回下面那套 Canvas 自绘。
     */
    const captureCardByHtml2Canvas = async () => {
      const card = body.closest('.bmm-block-card');
      if (!card) return { ok: false, error: '找不到总结卡片' };

      const lib = typeof html2canvas === 'function' ? html2canvas : typeof window !== 'undefined' ? window.html2canvas : null;
      if (typeof lib !== 'function') return { ok: false, error: '渲染库未加载' };

      const clone = card.cloneNode(true);
      /* 交互元素不进图 */
      clone.querySelectorAll('.bmm-block-actions, .bmm-close-x, .bmm-sum-head, .bmm-back-sum').forEach((n) => n.remove());
      clone.removeAttribute('id');
      clone.classList.add('bmm-capture-card');

      const light = document.documentElement.dataset.bmmTheme === 'light';
      clone.style.width = '560px';
      clone.style.maxHeight = 'none';
      clone.style.overflow = 'visible';
      clone.style.borderRadius = '0';
      clone.style.boxShadow = 'none';
      clone.style.backdropFilter = 'none';
      clone.style.background = light ? '#ffffff' : '#14161c';
      clone.querySelectorAll('.bmm-sum-plain').forEach((n) => {
        n.style.maxHeight = 'none';
        n.style.overflow = 'visible';
      });

      const host = document.createElement('div');
      host.className = 'bmm-capture-host';
      host.style.cssText = 'position:fixed;left:0;top:0;width:560px;z-index:-1;pointer-events:none;';
      host.appendChild(clone);
      (document.body || document.documentElement).appendChild(host);

      try {
        await new Promise((r) => requestAnimationFrame(() => r()));
        const canvas = await lib(clone, {
          backgroundColor: light ? '#ffffff' : '#14161c',
          scale: 2,
          logging: false,
          useCORS: true,
          width: clone.scrollWidth,
          height: clone.scrollHeight,
          /* 只画克隆体，跳过 B 站整页 DOM，否则大页面上会明显变慢 */
          ignoreElements: (el) => {
            if (el === host || host.contains(el)) return false;
            if (el === document.documentElement || el === document.body) return false;
            return true;
          }
        });
        const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
        if (!blob) return { ok: false, error: '生成图片失败' };

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeFileName(cur.title)}_${cur.bvid}.png`;
        a.style.display = 'none';
        (document.body || document.documentElement).appendChild(a);
        a.click();
        setTimeout(() => {
          a.remove();
          URL.revokeObjectURL(url);
        }, 1500);
        return { ok: true };
      } catch (err) {
        BMM.log('html2canvas 失败', err);
        return { ok: false, error: String((err && err.message) || err) };
      } finally {
        host.remove();
      }
    };

    /* ---------- 导出长截图：Canvas 自绘（html2canvas 不可用时的兜底） ----------
     * 为什么不用 html2canvas：要打进包里、还受 B 站样式与跨域图片影响。
     * 这里把结构化结果按固定排版画成一张长图，浅色底、适合直接分享/存档。
     */
    const IMG = {
      w: 720,
      pad: 44,
      bg: '#ffffff',
      title: '#10151f',
      text: '#2a3241',
      sub: '#5a6472',
      weak: '#8b93a1',
      line: '#e6e9ef',
      accent: '#e6457a',
      accentBg: '#fdf0f5'
    };

    const imgFont = (size, weight) =>
      `${weight || 400} ${size}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", Arial, sans-serif`;

    const wrapByChar = (ctx, text, maxWidth) => {
      const out = [];
      let line = '';
      for (const ch of String(text == null ? '' : text)) {
        if (ch === '\n') {
          out.push(line);
          line = '';
          continue;
        }
        const next = line + ch;
        if (line && ctx.measureText(next).width > maxWidth) {
          out.push(line);
          line = ch;
        } else {
          line = next;
        }
      }
      if (line) out.push(line);
      return out.length ? out : [''];
    };

    /* paint=false 时只走布局算高度，paint=true 时真正落笔，两遍布局完全一致 */
    const paintSummary = (ctx, paint) => {
      const W = IMG.w;
      const PAD = IMG.pad;
      const INNER = W - PAD * 2;
      let y = PAD;

      const lines = (str, size, weight, width) => {
        ctx.font = imgFont(size, weight);
        return wrapByChar(ctx, str, width);
      };

      const text = (str, opt) => {
        const size = opt.size || 14;
        const lh = opt.lh || Math.round(size * 1.75);
        const ls = lines(str, size, opt.weight, opt.width || INNER);
        for (const ln of ls) {
          if (paint) {
            ctx.fillStyle = opt.color || IMG.text;
            ctx.fillText(ln, PAD + (opt.indent || 0), y);
          }
          y += lh;
        }
        return ls.length * lh;
      };

      const hr = (top) => {
        if (!paint) return;
        ctx.fillStyle = IMG.line;
        ctx.fillRect(PAD, top, INNER, 1);
      };

      const sectionTitle = (name) => {
        text(name, { size: 12, weight: 700, color: IMG.accent, lh: 20 });
        y += 6;
      };

      if (paint) {
        ctx.fillStyle = IMG.accent;
        ctx.fillRect(0, 0, W, 5);
      }

      /* 标题 + 元信息 */
      text(cur.title || '(无标题)', { size: 25, weight: 700, color: IMG.title, lh: 36 });
      y += 8;
      const metaLine = [
        'B站',
        cur.tname || BMM.tnameOfTid(cur.tid) || '未知分区',
        cur.up || '',
        fmtDuration(cur.duration) ? `时长 ${fmtDuration(cur.duration)}` : '',
        fmtDate(cur.pubdate) ? `发布 ${fmtDate(cur.pubdate)}` : ''
      ]
        .filter(Boolean)
        .join('  ·  ');
      text(metaLine, { size: 13, color: IMG.sub, lh: 22 });
      y += 16;
      hr(y);
      y += 22;

      const meta = lastMeta || {};

      if (data) {
        if (data.tldr) {
          const ls = lines(data.tldr, 15, 500, INNER - 38);
          const lh = 26;
          const boxH = ls.length * lh + 24;
          if (paint) {
            ctx.fillStyle = IMG.accentBg;
            ctx.fillRect(PAD, y, INNER, boxH);
            ctx.fillStyle = IMG.accent;
            ctx.fillRect(PAD, y, 3, boxH);
            ctx.font = imgFont(15, 500);
            ctx.fillStyle = IMG.title;
          }
          let ty = y + 12;
          for (const ln of ls) {
            if (paint) ctx.fillText(ln, PAD + 20, ty);
            ty += lh;
          }
          y += boxH + 20;
        }

        if ((data.points || []).length) {
          sectionTitle('核心论点');
          data.points.forEach((p) => {
            text(`· ${p.claim}${p.ts ? `  [${p.ts}]` : ''}`, {
              size: 15,
              weight: 600,
              color: IMG.text,
              lh: 26,
              indent: 2
            });
            if (p.evidence) text(p.evidence, { size: 13, color: IMG.sub, lh: 23, indent: 24 });
            y += 8;
          });
          y += 6;
        }

        if ((data.conclusions || []).length) {
          sectionTitle('结论');
          data.conclusions.forEach((c) => text(`· ${c}`, { size: 14, color: IMG.text, lh: 24, indent: 2 }));
          y += 12;
        }

        if ((data.data || []).length) {
          sectionTitle('数据');
          const leftW = 200;
          data.data.forEach((d) => {
            const itemLines = lines(d.item || '', 13, 500, leftW);
            const rightText = `${d.value || ''}${d.context ? `（${d.context}）` : ''}`;
            const rightLines = lines(rightText, 13, 600, INNER - leftW - 14);
            const tsLines = d.ts ? [d.ts] : [];
            const rows = Math.max(itemLines.length, rightLines.length, tsLines.length, 1);
            for (let i = 0; i < rows; i++) {
              if (paint) {
                ctx.font = imgFont(13, 500);
                if (itemLines[i]) {
                  ctx.fillStyle = IMG.sub;
                  ctx.fillText(itemLines[i], PAD, y);
                }
                ctx.font = imgFont(13, 600);
                if (rightLines[i]) {
                  ctx.fillStyle = IMG.title;
                  ctx.fillText(rightLines[i], PAD + leftW + 14, y);
                }
                ctx.font = imgFont(12, 400);
                if (tsLines[i]) {
                  ctx.fillStyle = IMG.accent;
                  ctx.fillText(tsLines[i], W - PAD - 48, y);
                }
              }
              y += 22;
            }
            y += 8;
          });
          y += 6;
        }

        if ((data.caveats || []).length) {
          sectionTitle('前提与局限');
          data.caveats.forEach((c) => text(`· ${c}`, { size: 13, color: IMG.sub, lh: 22, indent: 2 }));
        }
      } else if (plainText) {
        sectionTitle('平台生成的总结原文');
        text(plainText, { size: 14, color: IMG.text, lh: 25 });
      }

      /* 页脚 */
      y += 10;
      hr(y);
      y += 16;
      const sourceLabel = meta.source === 'official' ? 'B站官方 AI 总结' : meta.lang || 'B站字幕';
      text(`来源：${sourceLabel}${meta.chars ? ` · ${fmtChars(meta.chars)}` : ''}`, {
        size: 12,
        color: IMG.weak,
        lh: 20
      });
      if (meta.model) {
        text(`由 ${meta.model} 提炼，可能有遗漏，画面信息未纳入`, { size: 12, color: IMG.weak, lh: 20 });
      }
      text(`${nowStamp()} 导出 · B站极简 v${BMM.VERSION || ''}`, { size: 12, color: IMG.weak, lh: 20 });
      text(videoUrl(), { size: 12, color: IMG.weak, lh: 20 });

      return Math.ceil(y + PAD);
    };

    const buildSummaryImage = () =>
      new Promise((resolve) => {
        try {
          const W = IMG.w;
          const measureCtx = document.createElement('canvas').getContext('2d');
          measureCtx.textBaseline = 'top';
          const height = paintSummary(measureCtx, false);
          if (!height) return resolve({ ok: false, error: '没有可导出的内容' });
          if (height > 16000) return resolve({ ok: false, error: '内容太长，请改用导出 Markdown' });

          /* 太长的图用 1.5 倍，避免 canvas 内存过大 */
          const dpr = height > 3600 ? 1.5 : 2;
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(W * dpr);
          canvas.height = Math.round(height * dpr);
          const ctx = canvas.getContext('2d');
          ctx.scale(dpr, dpr);
          ctx.textBaseline = 'top';
          ctx.fillStyle = IMG.bg;
          ctx.fillRect(0, 0, W, height);
          paintSummary(ctx, true);

          canvas.toBlob((blob) => {
            if (!blob) return resolve({ ok: false, error: '生成图片失败' });
            try {
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `${safeFileName(cur.title)}_${cur.bvid}.png`;
              a.style.display = 'none';
              (document.body || document.documentElement).appendChild(a);
              a.click();
              setTimeout(() => {
                a.remove();
                URL.revokeObjectURL(url);
              }, 1500);
              resolve({ ok: true });
            } catch (e) {
              resolve({ ok: false, error: String((e && e.message) || e) });
            }
          }, 'image/png');
        } catch (err) {
          resolve({ ok: false, error: String((err && err.message) || err) });
        }
      });

    const buildActions = () => {
      const bar = BMM.el('div', { class: 'bmm-actions' });
      /* 两列布局：主操作（点赞 / 投币 / 收藏 / 分享）一组，导出与关注一组 */
      const buttons = [];
      const extraButtons = [];

      for (const def of ACTION_DEFS) {
        const holder = findAction(def.cls);
        const el = holder ? holder.querySelector('.' + def.cls) || holder : null;
        if (!el) continue;
        const count = countOf(el);
        const btn = BMM.el(
          'button',
          {
            type: 'button',
            class: 'bmm-act' + (isActive(el) ? ' on' : ''),
            title: def.label,
            onclick: () => {
              try {
                el.click();
              } catch (e) {
                return;
              }
              if (def.key !== 'like') setTimeout(() => setBehind(true), 120);
              setTimeout(() => {
                if (!destroyed && open) refreshActions();
              }, 900);
            }
          },
          `${def.label}${count ? ' ' + count : ''}`
        );
        buttons.push(btn);
      }

      /* 分享：复制当前链接（带分 P） */
      const share = BMM.el(
        'button',
        {
          type: 'button',
          class: 'bmm-act',
          title: '复制视频链接',
          onclick: async () => {
            const ok = await copyText(location.href);
            share.textContent = ok ? '已复制' : '复制失败';
            share.classList.toggle('on', ok);
            setTimeout(() => {
              if (share.isConnected) {
                share.textContent = '分享';
                share.classList.remove('on');
              }
            }, 1600);
          }
        },
        '分享'
      );
      buttons.push(share);

      /* 导出 Markdown：总结 + 视频信息，位置在分享右侧 */
      const exportBtn = BMM.el(
        'button',
        {
          type: 'button',
          class: 'bmm-act',
          title: '把总结连同视频信息（标题/分区/作者/时间/链接）导出为 Markdown',
          onclick: () => {
            const md = buildMarkdown();
            if (!md) {
              exportBtn.textContent = '暂无可导出内容';
              setTimeout(() => {
                if (exportBtn.isConnected) exportBtn.textContent = '导出 MD';
              }, 1600);
              return;
            }
            const ok = downloadText(md, `${safeFileName(cur.title)}_${cur.bvid}.md`);
            exportBtn.textContent = ok ? '已导出' : '导出失败';
            exportBtn.classList.toggle('on', ok);
            setTimeout(() => {
              if (exportBtn.isConnected) {
                exportBtn.textContent = '导出 MD';
                exportBtn.classList.remove('on');
              }
            }, 1600);
          }
        },
        '导出 MD'
      );
      extraButtons.push(exportBtn);

      /* 导出长图：Canvas 自绘，浅色底，适合直接分享 */
      const imageBtn = BMM.el(
        'button',
        {
          type: 'button',
          class: 'bmm-act',
          title: '把总结连同视频信息导出为一张长图（PNG）',
          onclick: async () => {
            if (imageBtn.dataset.busy === '1') return;
            imageBtn.dataset.busy = '1';
            imageBtn.textContent = '生成中…';
            /* 优先「所见即所得」地渲染面板；失败再退回自绘 */
            let res = await captureCardByHtml2Canvas();
            if (!res.ok) res = await buildSummaryImage();
            delete imageBtn.dataset.busy;
            if (!imageBtn.isConnected) return;
            imageBtn.textContent = res.ok ? '已导出' : res.error || '导出失败';
            imageBtn.classList.toggle('on', res.ok);
            setTimeout(() => {
              if (imageBtn.isConnected) {
                imageBtn.textContent = '导出长图';
                imageBtn.classList.remove('on');
              }
            }, res.ok ? 1600 : 2600);
          }
        },
        '导出长图'
      );
      extraButtons.push(imageBtn);

      /* 关注：放第二列最右侧 */
      const followEl = findFollow();
      if (followEl) {
        const active = followActive(followEl);
        extraButtons.push(
          BMM.el(
            'button',
            {
              type: 'button',
              class: 'bmm-act bmm-act-follow' + (active ? ' on' : ''),
              title: active ? '取消关注（走页面原生按钮）' : '关注这个 UP 主',
              onclick: () => {
                try {
                  followEl.click();
                } catch (e) {
                  return;
                }
                setTimeout(() => {
                  if (!destroyed && open) refreshActions();
                }, 900);
              }
            },
            active ? '已关注' : '+ 关注'
          )
        );
      }

      const groups = [
        BMM.el('div', { class: 'bmm-act-group' }, ...buttons),
        BMM.el('div', { class: 'bmm-act-group' }, ...extraButtons)
      ].filter((group) => group.childElementCount > 0);
      if (!groups.length) return null;
      bar.append(...groups);
      return bar;
    };

    const refreshActions = () => {
      if (destroyed || !open) return;
      const old = body.querySelector('.bmm-actions');
      const next = buildActions();
      if (old && next) old.replaceWith(next);
      else if (old && !next) old.remove();
      else if (!old && next) body.append(next);
    };

    /* ---------- 结果渲染 ---------- */
    const tsButton = (ts) => {
      const sec = parseTs(ts);
      if (!sec) return null;
      return BMM.el(
        'button',
        {
          type: 'button',
          class: 'bmm-ts',
          title: `跳到 ${ts} 并解除本次拦截`,
          onclick: () => {
            try {
              onJump(sec);
            } catch (e) {
              BMM.log('jump 失败', e);
            }
          }
        },
        ts
      );
    };

    const section = (title, children) => {
      const list = children.filter(Boolean);
      if (!list.length) return null;
      return BMM.el('div', { class: 'bmm-sum-sec' }, BMM.el('h4', { class: 'bmm-sum-h' }, title), ...list);
    };

    const render = (result, meta) => {
      state = 'done';
      data = result;
      lastMeta = meta || null;
      plainText = '';
      body.textContent = '';
      body.hidden = false;

      if (result.tldr) body.append(BMM.el('p', { class: 'bmm-sum-tldr' }, result.tldr));

      add(
        section(
          '核心论点',
          (result.points || []).map((p) =>
            BMM.el(
              'div',
              { class: 'bmm-sum-point' },
              BMM.el('div', { class: 'bmm-sum-point-head' }, BMM.el('span', { class: 'bmm-sum-claim' }, p.claim), tsButton(p.ts)),
              p.evidence ? BMM.el('div', { class: 'bmm-sum-evidence' }, p.evidence) : null
            )
          )
        )
      );

      add(
        section(
          '结论',
          (result.conclusions || []).map((c) => BMM.el('div', { class: 'bmm-sum-line' }, c))
        )
      );

      add(
        section(
          '数据',
          (result.data || []).map((d) =>
            BMM.el(
              'div',
              { class: 'bmm-sum-data-row' },
              BMM.el(
                'div',
                { class: 'bmm-sum-data-head' },
                BMM.el('span', { class: 'bmm-sum-data-item' }, d.item || ''),
                tsButton(d.ts)
              ),
              BMM.el(
                'div',
                { class: 'bmm-sum-data-body' },
                BMM.el('span', { class: 'bmm-sum-data-value' }, d.value || ''),
                d.context ? BMM.el('span', { class: 'bmm-sum-data-ctx' }, d.context) : null
              )
            )
          )
        )
      );

      add(
        section(
          '前提与局限',
          (result.caveats || []).map((c) => BMM.el('div', { class: 'bmm-sum-line bmm-sum-line-dim' }, c))
        )
      );

      const actions = buildActions();
      if (actions) body.append(actions);

      const sourceLabel = meta.source === 'official' ? 'B站官方 AI 总结' : meta.lang || 'B站字幕';
      body.append(
        BMM.el(
          'div',
          { class: 'bmm-sum-foot' },
          `来源：${sourceLabel} · ${fmtChars(meta.chars || 0)} · 由 ${meta.model || 'AI'} 提炼，可能有遗漏，画面信息未纳入`
        )
      );
    };

    /* 没有 AI 可用时，退化为直接展示平台给的文本 */
    const renderPlain = (text, meta, reason) => {
      state = 'done';
      data = null;
      lastMeta = meta || null;
      plainText = String(text || '');
      body.textContent = '';
      body.hidden = false;
      add(
        BMM.el('div', { class: 'bmm-sum-plain' }, text),
        reason ? BMM.el('div', { class: 'bmm-sum-hint' }, reason) : null,
        buildActions(),
        BMM.el(
          'div',
          { class: 'bmm-sum-foot' },
          `来源：${meta.source === 'official' ? 'B站官方 AI 总结' : meta.lang || 'B站字幕'} · ${fmtChars(meta.chars || 0)}`
        )
      );
    };

    /* ---------- 心跳 / 发消息 ---------- */
    /* 长任务期间每 8 秒发一次 ping：Firefox 的 MV3 事件页空闲 30 秒就被卸载，
     * 后台一挂，正在等的那条 sendMessage 就变成「Receiving end does not exist」。 */
    const stopKeepAlive = () => {
      if (kaTimer) clearInterval(kaTimer);
      kaTimer = null;
    };
    const startKeepAlive = () => {
      stopKeepAlive();
      kaTimer = setInterval(() => {
        BMM.send({ type: 'ping' });
      }, 8000);
    };

    const send = (type, payload, tries) => BMM.sendRetry({ type, payload }, tries || 2);

    /* 分块并发 2：多数兼容接口对并发敏感 */
    const runChunks = async (chunks, onProgress) => {
      const results = new Array(chunks.length);
      let idx = 0;
      let done = 0;
      const worker = async () => {
        while (idx < chunks.length && !destroyed) {
          const mine = idx++;
          const payload = { bvid: cur.bvid, cid: cur.cid, index: mine, total: chunks.length, chunk: chunks[mine] };
          let res = await send('ai:summary:chunk', payload);
          const fatal = res && (res.code === 'AI_OFF' || res.code === 'NO_PERM');
          if (!(res && res.ok) && !fatal) {
            await BMM.sleep(600);
            res = await send('ai:summary:chunk', payload);
          }
          results[mine] = res;
          done++;
          if (!destroyed && open) onProgress(done, chunks.length);
        }
      };
      await Promise.all([worker(), worker()]);
      return results;
    };

    /* ---------- 主流程 ---------- */
    const start = async () => {
      if (busy || destroyed) return;
      busy = true;
      state = 'text';
      setStatus('正在取字幕…', true);
      startKeepAlive();

      const sub = await BMM.sub.collect(cur.bvid, cur);
      if (destroyed || !open) {
        stopKeepAlive();
        busy = false;
        return;
      }
      if (!sub || !sub.ok) {
        stopKeepAlive();
        busy = false;
        setError((sub && sub.error) || '取不到字幕', sub && sub.code === 'NEED_LOGIN' ? '登录 B 站后点重试即可' : '');
        return;
      }

      /* AI 没配好：官方总结能直接看，纯字幕没法自己提炼 */
      if (!aiReady) {
        stopKeepAlive();
        busy = false;
        if (sub.kind === 'official') {
          renderPlain(sub.text, sub, '未填 AI 接口地址，以下为 B 站官方总结原文；填好接口后可提炼成论点与数据。');
        } else {
          setError(
            '还没填 AI 接口地址，无法提炼字幕',
            '到设置页「AI 设置」填接口地址、Key 和模型，点「授权该域名」后回来重试（只发字幕文本给这个接口）。'
          );
        }
        return;
      }

      const meta = { bvid: cur.bvid, cid: cur.cid, chars: sub.chars, title: cur.title, source: sub.kind, lang: sub.lang };

      /* 1. 命中缓存直接出 */
      const cached = await send('ai:summary:lookup', { bvid: cur.bvid, cid: cur.cid, chars: sub.chars }, 1);
      if (destroyed || !open) {
        stopKeepAlive();
        busy = false;
        return;
      }
      if (cached && cached.ok && cached.result) {
        stopKeepAlive();
        busy = false;
        render(cached.result, { source: cached.source, lang: cached.lang, chars: cached.chars, model: cached.model });
        return;
      }

      /* 2. 切块（切块放在这边，每次消息只处理一块，往返都是秒级） */
      state = 'ai';
      const all = BMM.chunkText(sub.text, BMM.SUMMARY_CHUNK);
      const { chunks, covered } = BMM.sampleChunks(all, BMM.SUMMARY_MAX_BLOCKS);
      /* 字幕越长越慢：超过 1000 字先打个招呼（只提示一次，进度更新后就换成块进度） */
      const slow = sub.chars > 1000 ? '，字数较多，总结速度可能较慢' : '';
      setStatus(
        chunks.length > 1
          ? `字幕 ${fmtChars(sub.chars)}，分 ${chunks.length} 块分析${slow}…`
          : `字幕 ${fmtChars(sub.chars)}，提炼中${slow}…`,
        true
      );

      let merged = null;
      if (chunks.length <= 1) {
        merged = await send('ai:summary:merge', { ...meta, chunk: chunks[0] || sub.text, total: 1, covered: 1 });
      } else {
        const results = await runChunks(chunks, (done, total) => {
          patchStatus(`字幕 ${fmtChars(sub.chars)}，分块分析 ${done}/${total}…`);
        });
        if (destroyed || !open) {
          stopKeepAlive();
          busy = false;
          return;
        }

        const cfgIssue = results.find((r) => r && (r.code === 'AI_OFF' || r.code === 'NO_PERM'));
        if (cfgIssue) {
          stopKeepAlive();
          busy = false;
          if (cfgIssue.code === 'NO_PERM') setError('还没授权这个 AI 域名', '到设置页「AI 设置」点一次「授权该域名」再回来重试。');
          else setError('还没填 AI 接口地址，无法提炼字幕', '到设置页「AI 设置」填好接口后回来重试。');
          return;
        }

        const points = [];
        const dataList = [];
        let failed = 0;
        let lastError = '';
        for (const r of results) {
          if (r && r.ok && r.data) {
            points.push(...(r.data.points || []));
            dataList.push(...(r.data.data || []));
          } else {
            failed++;
            lastError = (r && r.error) || lastError;
            BMM.log('片段提炼失败', r);
          }
        }

        if (failed >= results.length) {
          stopKeepAlive();
          busy = false;
          if (BMM.isConnError(lastError)) {
            setError('扩展后台没有响应', '刷新本页（F5）再试；仍不行到 about:debugging 里对本扩展点一次「重新载入」。');
          } else {
            setError('AI 调用失败：' + (lastError || '接口没有返回内容'), '可以到设置页点「测试连接」确认接口是否可用。');
          }
          return;
        }

        patchStatus(`汇总 ${results.length} 个片段的要点…`);
        merged = await send('ai:summary:merge', {
          ...meta,
          points,
          data: dataList,
          covered,
          failed,
          total: chunks.length,
          lastError
        });
      }

      stopKeepAlive();
      if (destroyed || !open) {
        busy = false;
        return;
      }
      busy = false;

      if (merged && merged.ok && merged.result) {
        render(merged.result, { source: merged.source, lang: merged.lang, chars: merged.chars, model: merged.model });
        return;
      }
      if (merged && BMM.isConnError(merged.error)) {
        setError(
          '扩展后台没有响应',
          '刷新本页（F5）再试；仍不行到 about:debugging 里对本扩展点一次「重新载入」。'
        );
        return;
      }
      if (merged && merged.code === 'NO_PERM') {
        setError('还没授权这个 AI 域名', '到设置页「AI 设置」点一次「授权该域名」再回来重试。');
        return;
      }
      if (merged && merged.code === 'AI_OFF') {
        setError('还没填 AI 接口地址，无法提炼字幕', '到设置页「AI 设置」填好接口后回来重试。');
        return;
      }
      setError((merged && merged.error) || 'AI 提炼失败');
    };

    const stop = () => {
      open = false;
      busy = false;
      state = 'idle';
      data = null;
      errorText = '';
      stopKeepAlive();
      if (switchEl) {
        switchEl.setAttribute('aria-checked', 'false');
        switchEl.classList.remove('on');
      }
      root.classList.remove('open');
      body.hidden = true;
      body.textContent = '';
    };

    const begin = () => {
      if (destroyed || open) return;
      open = true;
      if (switchEl) {
        switchEl.setAttribute('aria-checked', 'true');
        switchEl.classList.add('on');
      }
      root.classList.add('open');
      start();
    };

    if (switchEl) {
      switchEl.addEventListener('click', () => {
        if (destroyed) return;
        if (open) stop();
        else begin();
      });
    }

    /* 独立总结页：进页面就自动开始 */
    if (autoOpen) begin();

    return {
      el: root,
      destroy() {
        destroyed = true;
        open = false;
        stopKeepAlive();
        try {
          backBtn.remove();
        } catch (e) {
          /* ignore */
        }
      }
    };
  };

  /* "12:30" / "1:02:30" → 秒 */
  function parseTs(ts) {
    const parts = String(ts || '')
      .trim()
      .split(':')
      .map((x) => Number(x));
    if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }
})();
