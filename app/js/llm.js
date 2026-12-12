/* 弈析 · 中国象棋复盘助手 — AI 教练
 * 调用 OpenAI 兼容的对话接口（/chat/completions）。有本地服务时经它转发（不受浏览器跨域限制），否则由页面直连。 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const U = XQ.util;
  const B = XQ.board;
  const N = XQ.notation;
  const R = XQ.record;
  const A = XQ.Analysis;

  const PRESETS = [
    { id: 'zhipu', name: '智谱 GLM（bigmodel.cn）', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', hint: '模型名以智谱控制台为准，例如 glm-4-flash / glm-4-plus' },
    { id: 'zhipu-coding', name: '智谱 GLM Coding Plan', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', model: 'glm-4.6', hint: '使用编程套餐（Coding Plan）的 Key 时选这一项' },
    { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: '' },
    { id: 'qwen', name: '阿里云百炼（通义千问）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-turbo', hint: '' },
    { id: 'moonshot', name: 'Moonshot Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', hint: '' },
    { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hint: '' },
    { id: 'custom', name: '自定义（OpenAI 兼容接口）', baseUrl: '', model: '', hint: '填写接口地址（通常以 /v1 结尾）和模型名' }
  ];

  const SYSTEM_PROMPT =
    '你是一位经验丰富、善于因材施教的中国象棋教练。你熟悉中国象棋的规则、布局体系（中炮、屏风马、顺手炮、列手炮、飞相局、仙人指路等）、' +
    '中局战术与残局定式。你讲解时语言平实、条理清楚，善于用业余棋手听得懂的话说明“为什么”。' +
    '你会参考内置引擎给出的分值与候选着法，分值单位是传统子力分（马≈4、炮≈4.5、车≈9），正数表示红方占优、负数表示黑方占优。' +
    '如果引擎数据与你的判断不同，可以指出，但不要编造棋谱里没有的着法，不确定之处要如实说明。请始终使用简体中文和 Markdown 格式回答。';

  const SCORE_NOTE = '分值为红方视角，正数红优、负数黑优；+4 约等于多一个马，+9 约等于多一个车。';

  /* ---------------------------------------------------------------- Markdown 渲染（先转义再生成有限几种标签） */
  function inline(text) {
    return text
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
  }

  function renderMarkdown(src) {
    const lines = U.escapeHtml(String(src || '')).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let list = null, para = [], table = null, quote = [];

    const flushPara = () => {
      if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
      para = [];
    };
    const flushList = () => {
      if (list) out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`);
      list = null;
    };
    const flushTable = () => {
      if (table) out.push(`<table>${table.join('')}</tbody></table>`);
      table = null;
    };
    const flushQuote = () => {
      if (quote.length) out.push(`<blockquote>${quote.map(t => (t ? `<p>${inline(t)}</p>` : '')).join('')}</blockquote>`);
      quote = [];
    };
    const flushAll = () => {
      flushPara();
      flushList();
      flushTable();
      flushQuote();
    };

    for (const raw of lines) {
      const line = raw.replace(/\s+$/, '');
      if (/^\s*&gt;/.test(line)) { // 引用块（“>”此时已被转义成 &gt;）
        flushPara();
        flushList();
        flushTable();
        quote.push(line.replace(/^\s*&gt;\s?/, ''));
        continue;
      }
      flushQuote();
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushPara();
        flushList();
        const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
        if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue;
        if (!table) table = [];
        if (table.length === 0) table.push('<thead><tr>' + cells.map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>');
        else table.push('<tr>' + cells.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>');
        continue;
      }
      flushTable();
      const heading = /^(#{1,4})\s+(.*)$/.exec(line);
      if (heading) {
        flushAll();
        out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
        continue;
      }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
        flushAll();
        out.push('<hr>');
        continue;
      }
      const ul = /^\s*[-*•·]\s+(.*)$/.exec(line);
      const ol = /^\s*\d+[.、)]\s+(.*)$/.exec(line);
      if (ul || ol) {
        flushPara();
        const tag = ul ? 'ul' : 'ol';
        if (!list || list.tag !== tag) {
          flushList();
          list = { tag, items: [] };
        }
        list.items.push(`<li>${inline((ul || ol)[1])}</li>`);
        continue;
      }
      if (!line.trim()) {
        flushAll();
        continue;
      }
      flushList();
      para.push(line.trim());
    }
    flushAll();
    return out.join('');
  }

  /* ---------------------------------------------------------------- 提示词 */
  function boardDiagram(pos) {
    const chars = { 1: '帅', 2: '仕', 3: '相', 4: '马', 5: '车', 6: '炮', 7: '兵', '-1': '将', '-2': '士', '-3': '象', '-4': '马', '-5': '车', '-6': '炮', '-7': '卒' };
    const rows = [];
    for (let r = 0; r < 10; r++) {
      const cells = [];
      for (let c = 0; c < 9; c++) {
        const pc = pos.piece(r * 9 + c);
        cells.push(pc ? chars[pc] : '·');
      }
      rows.push((9 - r) + ' │' + cells.join(' '));
    }
    rows.push('  └─────────────────', '   九 八 七 六 五 四 三 二 一  （纵线，红方视角；帅/仕/相/马车炮兵为红，将/士/象/马车炮卒为黑）');
    return rows.join('\n');
  }

  function gameLines(game) {
    const out = [];
    for (let i = 0; i < game.moves.length; i += 2) {
      let line = `${i / 2 + 1}. ${game.notationAt(i)}`;
      if (game.moves[i + 1]) line += ` ${game.notationAt(i + 1)}`;
      out.push(line);
    }
    return out.join('\n');
  }

  function lineText(game, ply, line) {
    const pv = A.describePv(game, ply, line.pv, 8).join(' ');
    return `${pv}（${U.fmtScore(line.score)}）`;
  }

  /* 整局复盘的请求内容 */
  function buildGameMessages(game) {
    const h = game.headers;
    const report = A.report(game);
    const parts = ['请复盘下面这盘中国象棋对局，并给出有针对性的进步建议。\n',
      '【对局信息】',
      `红方：${h.red || '红方'}　黑方：${h.black || '黑方'}　结果：${R.RESULT_TEXT[h.result] || '未定'}` +
      (h.event ? `　赛事：${h.event}` : '') + (h.date ? `　日期：${h.date}` : ''),
      `开局识别：${game.openingName() || '未能识别（请你判断）'}` + (game.startFen ? '\n说明：这盘棋是从摆好的局面开始的，FEN：' + game.startFen : ''),
      '', '【棋谱】（标准中文纵线记谱，每行一个回合，红方在前）', gameLines(game) || '（还没有着法）'];
    if (report) {
      parts.push('', '【内置引擎的分析数据】', SCORE_NOTE,
        `- 吻合度：红方 ${report.accuracy.red}%，黑方 ${report.accuracy.black}%`,
        `- 终局：${report.status.over ? (report.status.winner === 'red' ? '红方' : '黑方') + (report.status.reason === 'checkmate' ? '绝杀获胜' : '困毙获胜') : '对局尚未结束'}，终局分值 ${U.fmtScore(report.final)}`);
      if (report.moments.length) {
        parts.push('- 值得注意的着法：');
        for (const m of report.moments) {
          const side = m.side > 0 ? '红方' : '黑方';
          parts.push(`  * 第 ${m.round} 回合 ${side}「${m.notation}」：${m.label}，局势由 ${U.fmtScore(m.before)} 变为 ${U.fmtScore(m.after)}` +
            (m.type === 'brilliant' ? '' : `。引擎推荐「${m.best}」，变化：${m.bestPv.join(' ')}`));
        }
      }
    }
    parts.push('',
      '请用 Markdown 输出以下几部分：',
      '## 总体评价（谁下得更好、胜负手在哪里，2~4 句）',
      '## 开局点评（属于什么布局、双方是否符合布局原理、有无疑问手）',
      '## 关键转折点（挑 3~5 个，逐个说明：走的是什么、问题在哪里、更好的选择及其理由）',
      '## 双方表现（分别指出红方、黑方的优点与不足）',
      '## 进步建议（3~5 条，具体、可执行的训练或思路建议）');
    return [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: parts.join('\n') }];
  }

  /* 点评当前局面的请求内容 */
  function buildPositionMessages(game, ply, lines) {
    const pos = game.positionAt(ply);
    const parts = ['请分析下面的中国象棋局面，并给行棋方一些指点。\n',
      '【棋盘示意】', boardDiagram(pos), '', `FEN：${pos.toFEN()}`, `轮到：${U.sideName(pos.side)}行棋${pos.inCheck() ? '（正被将军）' : ''}`];
    if (ply > 0) parts.push('', '【到此刻为止的棋谱】', gameLines({ moves: game.moves.slice(0, ply), notationAt: i => game.notationAt(i) }));
    if (lines && lines.length) {
      parts.push('', `【内置引擎给出的前 ${lines.length} 个候选着法】`, SCORE_NOTE);
      lines.forEach((l, i) => parts.push(`${i + 1}. ${lineText(game, ply, l)}`));
    } else {
      parts.push('', '（内置引擎暂时没有给出候选着法）');
    }
    parts.push('',
      '请用 Markdown 输出以下几部分：',
      '## 局面判断（谁占优、优势或劣势来自哪里）',
      '## 推荐着法及理由（结合引擎候选，指出最值得考虑的 1~2 个）',
      '## 双方的计划与需要防范的威胁',
      '## 给行棋方的建议');
    return [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: parts.join('\n') }];
  }

  /* ---------------------------------------------------------------- 接口调用 */
  function cleanBaseUrl(url) {
    let s = String(url || '').trim().replace(/\/+$/, '');
    if (s.endsWith('/chat/completions')) s = s.slice(0, -'/chat/completions'.length);
    return s;
  }

  function parseExtra(text) {
    if (!text || !text.trim()) return null;
    try {
      const obj = JSON.parse(text);
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
    } catch (e) {
      throw new Error('“附加请求参数”不是合法的 JSON');
    }
  }

  /**
   * 发送对话并流式返回。opts: { settings, messages, onToken(fullText), signal }
   * 有本地服务（桌面版 / 启动脚本）时走 api/chat 转发，否则页面直连接口。
   */
  async function chat(opts) {
    const s = opts.settings;
    const baseUrl = cleanBaseUrl(s.apiBaseUrl);
    const model = String(s.apiModel || '').trim();
    const apiKey = String(s.apiKey || '').trim();
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) throw new Error('请先在设置里填写 AI 接口地址（以 http:// 或 https:// 开头）');
    if (!model) throw new Error('请先在设置里填写模型名称');
    const viaProxy = XQ.Store && XQ.Store.mode === 'server';
    if (!viaProxy && !apiKey) throw new Error('请先在设置里填写 API Key');

    const payload = { model, messages: opts.messages, stream: true, temperature: typeof s.temperature === 'number' ? s.temperature : 0.6 };
    const extra = parseExtra(s.apiExtra);
    if (extra) Object.assign(payload, extra);

    let response;
    try {
      response = viaProxy
        ? await fetch('api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ baseUrl, apiKey }, payload)), signal: opts.signal })
        : await fetch(baseUrl + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey }, body: JSON.stringify(payload), signal: opts.signal });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new Error(viaProxy ? '本地服务没有响应，请重新打开弈析。' : '无法直连接口（可能是浏览器的跨域限制）。请用安装版或“启动弈析.bat”打开，由本地服务代为转发。');
    }

    if (!response.ok) {
      const text = (await response.text()).slice(0, 300);
      throw new Error(viaProxy ? `本地服务出错（HTTP ${response.status}）` : `接口返回 HTTP ${response.status}：${text}`);
    }

    const type = response.headers.get('content-type') || '';
    if (type.indexOf('application/json') >= 0) {
      const data = await response.json();
      if (data.error) throw new Error(data.error.message || '接口返回错误');
      const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!content) throw new Error('AI 没有返回内容，请稍后重试或换一个模型');
      opts.onToken(content);
      return content;
    }

    // 流式（SSE）：逐段拼接 delta.content
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', full = '', thinking = false, interrupted = null;
    const emit = () => opts.onToken(full, thinking);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n');
        buffer = events.pop();
        for (const raw of events) {
          const line = raw.trim();
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let json;
          try {
            json = JSON.parse(data);
          } catch (e) {
            continue;
          }
          if (json.error) throw Object.assign(new Error(json.error.message || '接口返回错误'), { fromStream: true });
          const delta = json.choices && json.choices[0] && json.choices[0].delta;
          const piece = delta && typeof delta.content === 'string' ? delta.content : '';
          if (piece) {
            full += piece;
            thinking = false;
            emit();
          } else if (delta && delta.reasoning_content) {
            thinking = true;
            emit();
          }
        }
      }
    } catch (e) {
      if (e.fromStream || e.name === 'AbortError') throw e;
      interrupted = e; // 网络中途断开：已经收到的内容仍然展示
    }
    if (!full.trim()) {
      if (interrupted) throw new Error('连接中断，没有收到回复。请检查网络后重试');
      throw new Error(thinking ? 'AI 只输出了思考过程，没有给出正文。可以换一个模型，或在“附加请求参数”里关闭思考' : 'AI 没有返回内容，请稍后重试或换一个模型');
    }
    return interrupted ? full + '\n\n> （连接中断，以上内容可能不完整）' : full;
  }

  XQ.LLM = { PRESETS, renderMarkdown, buildGameMessages, buildPositionMessages, boardDiagram, chat, cleanBaseUrl, parseExtra };
})(typeof window !== 'undefined' ? window : globalThis);
