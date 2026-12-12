/* 弈析 · 中国象棋复盘助手 — 棋谱：对局模型、文本解析、导出、开局识别 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const B = XQ.board;
  const N = XQ.notation;
  const U = XQ.util;

  const HEADER_ALIASES = {
    game: 'game', event: 'event', site: 'site', date: 'date', round: 'round', red: 'red', black: 'black', result: 'result',
    opening: 'opening', variation: 'variation', fen: 'fen', formatter: 'formatter', remark: 'remark', title: 'title', name: 'title',
    '赛事': 'event', '比赛': 'event', '地点': 'site', '日期': 'date', '时间': 'date', '轮次': 'round', '红方': 'red', '红': 'red',
    '先手': 'red', '红方姓名': 'red', '黑方': 'black', '黑': 'black', '后手': 'black', '黑方姓名': 'black', '结果': 'result',
    '开局': 'opening', '布局': 'opening', '变例': 'variation', '备注': 'remark', '评注': 'remark', '标题': 'title', '名称': 'title',
    '局面': 'fen', '棋局': 'title', '录制': 'formatter', '录入': 'formatter',
    // 繁体
    '紅方': 'red', '紅': 'red', '先手': 'red', '後手': 'black', '結果': 'result', '日期': 'date', '時間': 'date', '地點': 'site',
    '賽事': 'event', '比賽': 'event', '標題': 'title', '名稱': 'title', '備註': 'remark', '評注': 'remark', '開局': 'opening',
    '佈局': 'opening', '變例': 'variation', '輪次': 'round', '錄製': 'formatter', '錄入': 'formatter'
  };

  const RESULTS = [['红胜', '1-0'], ['黑胜', '0-1'], ['和棋', '1/2-1/2'], ['红先胜', '1-0'], ['黑先胜', '0-1'], ['红先和', '1/2-1/2'],
    ['红先负', '0-1'], ['黑先负', '1-0'], ['红先', '*'], ['黑先', '*'],
    ['1-0', '1-0'], ['0-1', '0-1'], ['1/2-1/2', '1/2-1/2'], ['½-½', '1/2-1/2'], ['*', '*']];
  const RESULT_TEXT = { '1-0': '红胜', '0-1': '黑胜', '1/2-1/2': '和棋', '*': '未定' };

  const TAG_NAMES = { '!': '好棋', '!!': '妙手', '!?': '巧着', '?!': '欠妥', '?': '失误', '??': '败着' };
  const NAG_TAGS = { 1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!' };

  // 开局识别：前几着的 ICCS 序列 → 名称。左右镜像各写一条，只覆盖最常见的体系。
  const OPENINGS = [
    // 反宫马：先上马再平炮（马8进7之后炮8平6会被马挡住，走不出来）
    ['h2e2 b9c7 h0g2 h7f7', '中炮对反宫马'],
    ['b2e2 h9g7 b0c2 b7f7', '中炮对反宫马'],
    ['h2e2 h9g7 b2d2', '中炮五六炮'],
    ['b2e2 b9c7 h2f2', '中炮五六炮'],
    ['h2e2 h9g7 b2b4', '中炮巡河炮'],
    ['b2e2 b9c7 h2h4', '中炮巡河炮'],
    ['h2e2 h9g7 b2b6', '中炮过河炮'],
    ['b2e2 b9c7 h2h6', '中炮过河炮'],
    ['h2e2 h9g7', '中炮对屏风马'],
    ['h2e2 b9c7', '中炮对屏风马'],
    ['b2e2 h9g7', '中炮对屏风马'],
    ['b2e2 b9c7', '中炮对屏风马'],
    ['h2e2 g6g5', '中炮对屏风马（先挺卒）'],
    ['h2e2 c6c5', '中炮对屏风马（先挺卒）'],
    ['b2e2 g6g5', '中炮对屏风马（先挺卒）'],
    ['b2e2 c6c5', '中炮对屏风马（先挺卒）'],
    ['h2e2 h7e7', '顺手炮'],
    ['b2e2 b7e7', '顺手炮'],
    ['h2e2 b7e7', '列手炮'],
    ['b2e2 h7e7', '列手炮'],
    ['h2e2 h7f7', '中炮对士角炮'],
    ['h2e2 b7d7', '中炮对士角炮'],
    ['b2e2 b7f7', '中炮对士角炮'],
    ['b2e2 h7d7', '中炮对士角炮'],
    ['h2e2 b7f7', '中炮对过宫炮'],
    ['h2e2 h7d7', '中炮对过宫炮'],
    ['b2e2 h7f7', '中炮对过宫炮'],
    ['b2e2 b7d7', '中炮对过宫炮'],
    ['h2e2 c9e7', '中炮对飞象'],
    ['h2e2 g9e7', '中炮对飞象'],
    ['b2e2 c9e7', '中炮对飞象'],
    ['b2e2 g9e7', '中炮对飞象'],
    ['c3c4 c6c5', '对兵局'],
    ['g3g4 g6g5', '对兵局'],
    ['c3c4 b7c7', '仙人指路对卒底炮'],
    ['g3g4 h7g7', '仙人指路对卒底炮'],
    ['g3g4 b7c7', '仙人指路对卒底炮'],
    ['c3c4 h7g7', '仙人指路对卒底炮'],
    ['c3c4 h7e7', '仙人指路对中炮'],
    ['g3g4 b7e7', '仙人指路对中炮'],
    ['c3c4 b7e7', '仙人指路对中炮'],
    ['g3g4 h7e7', '仙人指路对中炮'],
    ['h2e2', '中炮（当头炮）'],
    ['b2e2', '中炮（当头炮）'],
    ['h0g2', '起马局'],
    ['b0c2', '起马局'],
    ['g0e2', '飞相局'],
    ['c0e2', '飞相局'],
    ['c3c4', '仙人指路'],
    ['g3g4', '仙人指路'],
    ['h2d2', '过宫炮'],
    ['b2f2', '过宫炮'],
    ['h2f2', '士角炮'],
    ['b2d2', '士角炮'],
    ['d0e1', '上仕局'],
    ['f0e1', '上仕局'],
    ['h2h4', '巡河炮'],
    ['b2b4', '巡河炮'],
    ['h2h6', '过河炮'],
    ['b2b6', '过河炮']
  ];

  function today() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
  }

  /* ---------------------------------------------------------------- 对局 */
  class Game {
    constructor(fields) {
      fields = fields || {};
      this.headers = Object.assign({ title: '', event: '', site: '', date: today(), round: '', red: '红方', black: '黑方', result: '*', opening: '', remark: '' }, fields.headers || {});
      this.startFen = fields.startFen || null;
      this.moves = [];
      this.positions = [this.startFen ? B.Position.fromFEN(this.startFen) : B.Position.initial()];
      this.analysis = fields.analysis || null;
      this.createdAt = fields.createdAt || Date.now();
      this.modifiedAt = fields.modifiedAt || Date.now();
    }

    get position() {
      return this.positions[this.positions.length - 1];
    }

    positionAt(ply) {
      return this.positions[Math.max(0, Math.min(ply, this.moves.length))];
    }

    get length() {
      return this.moves.length;
    }

    /* 局面是否已结束：无子可走即负（绝杀或困毙） */
    statusAt(ply) {
      const pos = this.positionAt(ply);
      if (!pos.isOver()) return { over: false, winner: null, reason: '' };
      return { over: true, winner: pos.side > 0 ? 'black' : 'red', reason: pos.inCheck() ? 'checkmate' : 'stalemate' };
    }

    /* 同一局面第三次出现：用于提示“长将/长捉/重复” */
    repetitionAt(ply) {
      const seen = new Map();
      for (let i = 0; i <= ply && i < this.positions.length; i++) {
        const p = this.positions[i];
        const k = p.key + ':' + p.lock;
        seen.set(k, (seen.get(k) || 0) + 1);
        if (seen.get(k) >= 3 && i === ply) return true;
      }
      return false;
    }

    play(m, extra) {
      const pos = this.position;
      if (!pos.isLegal(m)) throw new Error('不合法的着法');
      const rec = {
        move: m,
        from: m & 127,
        to: (m >> 7) & 127,
        captured: pos.piece((m >> 7) & 127),
        notation: N.moveToChinese(pos.st.sq, pos.side, m),
        iccs: N.moveToICCS(m),
        comment: (extra && extra.comment) || '',
        tag: (extra && extra.tag) || ''
      };
      this.positions.push(pos.apply(m));
      this.moves.push(rec);
      this.analysis = null;
      this.modifiedAt = Date.now();
      return rec;
    }

    /* 只保留前 n 着 */
    truncate(n) {
      n = Math.max(0, Math.min(n, this.moves.length));
      this.moves.length = n;
      this.positions.length = n + 1;
      this.analysis = null;
      this.modifiedAt = Date.now();
    }

    /* 第 ply 着（从 0 数）的中文记谱，style: cn | arabic | iccs */
    notationAt(ply, style) {
      const rec = this.moves[ply];
      if (!rec) return '';
      if (style === 'iccs') return rec.iccs;
      const pos = this.positions[ply];
      return style === 'arabic' ? N.moveToChinese(pos.st.sq, pos.side, rec.move, { arabicForRed: true }) : rec.notation;
    }

    openingName() {
        for (let len = Math.min(4, this.moves.length); len >= 1; len--) {
        const key = this.moves.slice(0, len).map(m => m.iccs).join(' ');
        const hit = OPENINGS.find(o => o[0] === key);
        if (hit) return hit[1];
      }
      return '';
    }

    /* ICCS 序列，供识别开局 */
    iccsString() {
      return this.moves.map(m => m.iccs).join(' ');
    }
  }

  /* ---------------------------------------------------------------- 文本解析 */
  function tokenize(body) {
    const out = [];
    const n = body.length;
    let i = 0;
    const skipLine = () => {
      const j = body.indexOf('\n', i);
      i = j < 0 ? n : j + 1;
    };
    while (i < n) {
      const ch = body[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '{') {
        const j = body.indexOf('}', i + 1);
        out.push({ type: 'comment', text: body.slice(i + 1, j < 0 ? n : j) });
        i = j < 0 ? n : j + 1;
        continue;
      }
      if (ch === ';' || (ch === '/' && body[i + 1] === '/') || ch === '#') { skipLine(); continue; }
      if (ch === '(') {
        let depth = 0;
        while (i < n) {
          if (body[i] === '(') depth++;
          else if (body[i] === ')' && --depth === 0) { i++; break; }
          i++;
        }
        continue;
      }
      if (ch === '[') { // 未被识别成头信息的方括号内容，整行跳过
        skipLine();
        continue;
      }
      if (ch === '$') {
        let j = i + 1;
        while (j < n && body[j] >= '0' && body[j] <= '9') j++;
        out.push({ type: 'nag', value: +body.slice(i + 1, j) });
        i = j;
        continue;
      }
      // 对局结果（先于回合数判断，避免把 1-0 当成回合号）
      const hit = RESULTS.find(r => body.startsWith(r[0], i));
      if (hit) {
        out.push({ type: 'result', text: hit[0], value: hit[1] });
        i += hit[0].length;
        continue;
      }
      if (ch >= '0' && ch <= '9' || ch >= '０' && ch <= '９') {
        let j = i;
        while (j < n && (body[j] >= '0' && body[j] <= '9' || body[j] >= '０' && body[j] <= '９')) j++;
        // “2卒平4”这类序号写法：一位数字 + 兵/卒 + 进/退/平
        if (j - i === 1 && ch !== '1' && ch !== '０' && /[兵卒]/.test(body[j] || '') && /[进退平進退]/.test(body[j + 1] || '')) {
          out.push({ type: 'move', text: body.slice(i, i + 4) });
          i += 4;
          continue;
        }
        i = j;
        while (i < n && '.．、,，:：'.includes(body[i])) i++;
        continue;
      }
      if (/[a-iA-I]/.test(ch)) {
        const m = N.ICCS_INLINE.exec(body.slice(i, i + 6));
        if (m && m.index === 0) {
          out.push({ type: 'move', text: m[0] });
          i += m[0].length;
        } else i++;
        continue;
      }
      const norm = N.normalize(ch);
      const piece = N.isPieceChar(norm);
      const ordinal = /[一二]/.test(ch) && N.isPieceChar(N.normalize(body[i + 1] || ''));
      if (piece || '前中后'.includes(ch) || ordinal) {
        const rec = { type: 'move', text: body.slice(i, i + 4) };
        i += 4;
        const ann = /^(!!|\?\?|!\?|\?!|!|\?)/.exec(body.slice(i, i + 2).replace(/[！？]/g, c => (c === '！' ? '!' : '?')));
        if (ann) {
          rec.tag = ann[1];
          i += ann[1].length;
        }
        out.push(rec);
        continue;
      }
      i++;
    }
    return out;
  }

  const normalizeResult = value => {
    const v = String(value).trim();
    const hit = RESULTS.find(r => r[0] === v);
    return hit ? hit[1] : v;
  };

  const readHeader = (headers, name, value) => {
    const key = HEADER_ALIASES[name.trim().toLowerCase()];
    if (key) headers[key] = key === 'result' ? normalizeResult(value) : value.trim();
    else (headers.extra = headers.extra || {})[name.trim()] = value.trim();
  };

  /**
   * 解析文本棋谱。兼容 PGN 风格的头信息、中文纵线记谱（简繁/全角/红方阿拉伯数字）、ICCS 坐标、
   * 花括号评注、$N 与 !? 评注符号、括号内的变例（忽略）。
   * 遇到无法识别的着法会跳过并记录警告，继续尝试后面的内容。
   */
  function parseGameText(text) {
    const headers = {};
    let body = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    // [红方 "xxx"] 与 [红方: xxx] 两种头信息写法都接受
    body = body.replace(/^\s*\[\s*([^\]\n]+?)\s*"([^"]*)"\s*\][ \t]*$/gm, (line, name, value) => (readHeader(headers, name.replace(/[:：]\s*$/, ''), value), ''));
    body = body.replace(/^\s*\[\s*([^\]\n:：]+?)\s*[:：]\s*([^\]\n]*?)\s*\][ \t]*$/gm, (line, name, value) => (readHeader(headers, name, value), ''));

    const warnings = [];
    let startFen = null;
    if (headers.fen) {
      try {
        B.Position.fromFEN(headers.fen);
        startFen = headers.fen;
      } catch (e) {
        warnings.push('起始局面 FEN 无效，已改用标准开局：' + e.message);
      }
    }
    const game = new Game({ headers, startFen });
    const tokens = tokenize(body);
    let pending = '';
    let result = null;
    let skipped = 0;

    for (const t of tokens) {
      if (t.type === 'comment') {
        const last = game.moves[game.moves.length - 1];
        if (last) last.comment = (last.comment ? last.comment + ' ' : '') + t.text.trim();
        else pending = (pending ? pending + ' ' : '') + t.text.trim();
        continue;
      }
      if (t.type === 'nag') {
        const last = game.moves[game.moves.length - 1];
        if (last && NAG_TAGS[t.value]) last.tag = NAG_TAGS[t.value];
        continue;
      }
      if (t.type === 'result') {
        if (t.value !== '*') result = t.value;
        continue;
      }
      if (t.type !== 'move') continue;
      const pos = game.position;
      const m = N.parseMove(pos, t.text);
      if (m < 0) {
        skipped++;
        if (skipped <= 5) warnings.push(`第 ${game.moves.length + 1} 着「${t.text}」无法识别（此时轮到${U.sideName(pos.side)}行棋），已跳过`);
        if (skipped >= 20) {
          warnings.push('无法识别的内容过多，后面的内容未再读取');
          break;
        }
        continue;
      }
      const rec = game.play(m, { comment: pending, tag: t.tag });
      pending = '';
      if (rec.tag && TAG_NAMES[rec.tag]) rec.tagName = TAG_NAMES[rec.tag];
    }
    if (result) game.headers.result = result;
    return { game, warnings, empty: game.moves.length === 0 };
  }

  /* ---------------------------------------------------------------- 导出 */
  function escapeTag(v) {
    return String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  function moveLines(game, style) {
    const lines = [];
    for (let i = 0; i < game.moves.length; i += 2) {
      const no = i / 2 + 1;
      const tail = rec => (rec.tag ? rec.tag : '') + (rec.comment ? ' {' + rec.comment + '}' : '');
      let line = ` ${no}. ${game.notationAt(i, style)}${tail(game.moves[i])}`;
      if (game.moves[i + 1]) line += `  ${game.notationAt(i + 1, style)}${tail(game.moves[i + 1])}`;
      lines.push(line);
    }
    return lines;
  }

  /* 导出为文本棋谱。style: cn（标准中文）| arabic（红方也用阿拉伯数字）| iccs（坐标） */
  function gameToText(game, style) {
    const h = game.headers;
    const out = ['[Game "Chinese Chess"]'];
    if (h.title) out.push(`[Title "${escapeTag(h.title)}"]`);
    out.push(`[Event "${escapeTag(h.event)}"]`, `[Site "${escapeTag(h.site)}"]`, `[Date "${escapeTag(h.date)}"]`, `[Round "${escapeTag(h.round)}"]`);
    out.push(`[Red "${escapeTag(h.red)}"]`, `[Black "${escapeTag(h.black)}"]`, `[Result "${escapeTag(h.result || '*')}"]`);
    if (game.startFen) out.push(`[FEN "${escapeTag(game.startFen)}"]`, '[SetUp "1"]');
    if (h.opening) out.push(`[Opening "${escapeTag(h.opening)}"]`);
    out.push(`[Formatter "弈析象棋复盘助手"]`, '');
    if (h.remark) out.push('{' + h.remark + '}', '');
    out.push(...moveLines(game, style || 'cn'));
    const resultText = RESULT_TEXT[h.result];
    if (h.result && h.result !== '*' && resultText) out[out.length - 1] += '  ' + resultText;
    return out.join('\n') + '\n';
  }

  function gameToJSON(game) {
    return {
      format: 'yixi-game/1',
      app: '弈析象棋复盘助手',
      savedAt: new Date().toISOString(),
      headers: game.headers,
      startFen: game.startFen,
      moves: game.moves.map(m => ({ from: m.from, to: m.to, comment: m.comment || undefined, tag: m.tag || undefined })),
      analysis: game.analysis || undefined
    };
  }

  function gameFromJSON(obj) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.moves)) throw new Error('不是弈析导出的 JSON 棋谱');
    const game = new Game({ headers: obj.headers, startFen: obj.startFen || null });
    obj.moves.forEach((m, i) => {
      const move = B.mkMove(m.from, m.to);
      if (!game.position.isLegal(move)) throw new Error(`第 ${i + 1} 着不合法，棋谱文件可能已损坏`);
      game.play(move, { comment: m.comment, tag: m.tag });
    });
    if (obj.analysis && Array.isArray(obj.analysis.points) && obj.analysis.points.length >= game.moves.length) {
      game.analysis = obj.analysis;
      game.analysis.points = obj.analysis.points.slice(0, game.moves.length + 1);
    }
    return game;
  }

  XQ.record = { Game, parseGameText, gameToText, gameToJSON, gameFromJSON, RESULT_TEXT, TAG_NAMES, today, OPENINGS };
})(typeof window !== 'undefined' ? window : globalThis);
