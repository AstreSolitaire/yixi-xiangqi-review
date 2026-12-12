/* 弈析 · 中国象棋复盘助手 — 整局分析与着法分类 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const B = XQ.board;
  const N = XQ.notation;
  const U = XQ.util;
  const Engine = XQ.Engine;

  const CANCELLED = { cancelled: true };
  const VERSION = 1;

  const TYPES = {
    only: '唯一着法', mate: '绝杀', stalemate: '困毙', brilliant: '妙手', best: '最佳', good: '好棋',
    ok: '一般', inaccuracy: '欠妥', mistake: '失误', blunder: '大失误', losing: '败着'
  };
  // 与实际走出着法相比损失了多少分（车≈900）：依次判定
  const LEVELS = [[10, 'best'], [45, 'good'], [100, 'ok'], [190, 'inaccuracy'], [360, 'mistake'], [620, 'blunder'], [Infinity, 'losing']];
  const BAD_TYPES = ['inaccuracy', 'mistake', 'blunder', 'losing'];

  const cache = new Map();
  const keyOf = (pos, side, opts) => `${pos.key}:${pos.lock}:${side}:${opts.multiPv}:${opts.timeMs}`;

  function classify(loss, ctx) {
    if (ctx.terminal) return ctx.reason === 'stalemate' ? 'stalemate' : 'mate';
    // 局面已经分出胜负（差 10 分以上）：这时每一着损失都很大，但已经没有选择余地，
    // 再逐指标成“败着”只会淹没真正的问题手
    if (ctx.decided) return ctx.isBest ? 'best' : 'ok';
    if (ctx.onlyMove) return 'only';
    let type = 'losing';
    for (const [limit, name] of LEVELS) {
      if (loss <= limit) {
        type = name;
        break;
      }
    }
    // 妙手：局面并不落后，这一着本身没有白捡便宜（对手刚送子时“只能吃”不算妙手），
    // 却只有它好走，其余着法都明显吃亏（第二候选至少差 1.8 分，约半个马）
    if (type === 'best' && ctx.gap >= 180 && ctx.gain <= 120 && ctx.evalBefore >= -30 && ctx.depth >= 8) type = 'brilliant';
    return type;
  }

  /* 单着吻合度（0~100）：由走子前后胜率的变化换算 */
  function moveAccuracy(before, after) {
    const wp = s => U.winProb(s) * 100;
    return U.clamp(103.1668 * Math.exp(-0.04354 * (wp(before) - wp(after))) - 3.1669, 0, 100);
  }

  const evalOf = (game, point, ply) => {
    if (!point) return null;
    if (point.lines.length) return point.lines[0].score;
    return game.positionAt(ply).side > 0 ? -U.MATE : U.MATE; // 无子可走：行棋方已负
  };

  /* 由逐局面的引擎结果生成每着评语与双方统计 */
  function summarize(game, points, opts) {
    const n = game.moves.length;
    const evals = points.map((p, i) => evalOf(game, p, i));
    const moves = [];
    const stats = {
      red: { accuracy: 0, count: 0, counts: {} },
      black: { accuracy: 0, count: 0, counts: {} }
    };
    for (const side of ['red', 'black']) for (const t of Object.keys(TYPES)) stats[side].counts[t] = 0;

    for (let i = 0; i < n; i++) {
      const point = points[i];
      if (!point || !points[i + 1]) {
        moves.push(null);
        continue;
      }
      const mover = game.positions[i].side;
      const who = mover > 0 ? 'red' : 'black';
      const before = mover * evals[i];
      const after = mover * evals[i + 1];
      const loss = Math.max(0, before - after);
      const status = game.statusAt(i + 1);
      const best = point.lines[0] || null;
      const second = point.lines[1] || null;
      const isBest = !!best && best.move === game.moves[i].move;
      const type = classify(loss, {
        terminal: status.over,
        reason: status.reason,
        onlyMove: game.positions[i].legalMoves().length === 1,
        gap: best && second ? best.score - second.score : 0,
        gain: U.isMateScore(after) && !U.isMateScore(before) ? 0 : after - before, // 走出连杀不算“白捡便宜”
        evalBefore: before,
        decided: Math.abs(before) >= 1000, // 走这步之前已经不是胜负未定的局面
        isBest,
        depth: point.depth || 0
      });
      const acc = moveAccuracy(before, after);
      moves.push({
        loss, type, label: TYPES[type], acc,
        before: evals[i], after: evals[i + 1],
        best: best ? best.move : -1,
        isBest
      });
      stats[who].accuracy += acc;
      stats[who].count++;
      stats[who].counts[type]++;
    }
    for (const side of ['red', 'black']) stats[side].accuracy = stats[side].count ? Math.round(stats[side].accuracy / stats[side].count) : 0;

    return { version: VERSION, multiPv: opts.multiPv, timeMs: opts.timeMs, createdAt: Date.now(), points, evals, moves, stats };
  }

  /* 把变例（着法编码序列）转换成中文记谱。
   * base 是变化的起点局面（默认取棋谱第 ply 着之后的局面），预演时传入预演局面；
   * side 用于“假设轮到另一方走”的变化，只在没有给 base 时生效。 */
  function describePv(game, ply, pv, limit, side, base) {
    const out = [];
    let pos = base || game.positionAt(ply);
    if (!base && side && side !== pos.side) pos = pos.withSide(side);
    for (const m of pv.slice(0, limit || 99)) {
      if (!pos.isLegal(m)) break;
      out.push(N.moveToChinese(pos.st.sq, pos.side, m));
      pos = pos.apply(m);
    }
    return out;
  }

  /* 逐局面调用引擎分析整局。每分析完一个局面调用一次 onProgress(done, total)，局势图随之逐步显现；
   * token.cancelled 置真即中止。 */
  async function run(game, opts, onProgress, token) {
    opts = Object.assign({ multiPv: 3, timeMs: 400 }, opts);
    const n = game.moves.length;
    const points = new Array(n + 1).fill(null);
    const history = [];
    const cancelled = () => !!(token && token.cancelled);
    for (let i = 0; i <= n; i++) {
      if (cancelled()) throw CANCELLED;
      const pos = game.positions[i];
      const key = keyOf(pos, pos.side, opts);
      let point = cache.get(key);
      if (!point) {
        const res = await Engine.analyze({ position: pos, multiPv: opts.multiPv, timeMs: opts.timeMs, history });
        point = { depth: res.depth, nodes: res.nodes, mate: !!res.mate, lines: res.lines.map(l => ({ move: l.move, score: l.score, depth: l.depth, pv: l.pv.slice(0, 32) })) };
        if (cache.size > 600) cache.clear();
        cache.set(key, point);
      }
      points[i] = point;
      history.push([pos.key, pos.lock]);
      game.analysis = summarize(game, points, opts);
      if (onProgress) onProgress(i, n, null);
    }
    return game.analysis;
  }

  /* 复盘要点：准确率、关键着法（给界面和 AI 教练用） */
  function report(game) {
    const a = game.analysis;
    if (!a || !a.moves.some(Boolean)) return null;
    const moments = [];
    a.moves.forEach((m, i) => {
      if (!m) return;
      if (m.type === 'brilliant' || BAD_TYPES.indexOf(m.type) >= 0) {
        const bestLine = a.points[i] && a.points[i].lines[0];
        moments.push({
          ply: i,
          round: Math.floor(i / 2) + 1,
          side: game.positions[i].side,
          type: m.type,
          label: m.label,
          loss: m.loss,
          notation: game.moves[i].notation,
          best: bestLine ? N.moveToChinese(game.positions[i].st.sq, game.positions[i].side, bestLine.move) : '',
          bestPv: bestLine ? describePv(game, i, bestLine.pv, 8) : [],
          before: m.before,
          after: m.after
        });
      }
    });
    const weight = t => (t === 'losing' ? 6 : t === 'blunder' ? 5 : t === 'mistake' ? 4 : t === 'brilliant' ? 3 : t === 'inaccuracy' ? 2 : 1);
    moments.sort((x, y) => weight(y.type) - weight(x.type) || y.loss - x.loss || x.ply - y.ply);
    return {
      opening: game.openingName(),
      accuracy: { red: a.stats.red.accuracy, black: a.stats.black.accuracy },
      played: { red: a.stats.red.count, black: a.stats.black.count }, // 各方实际走过的着数（没走过的一方吻合度没有意义）
      counts: { red: a.stats.red.counts, black: a.stats.black.counts },
      moments: moments.slice(0, 8),
      final: a.evals[a.evals.length - 1],
      status: game.statusAt(game.length)
    };
  }

  XQ.Analysis = { run, summarize, describePv, report, classify, moveAccuracy, TYPES, BAD_TYPES, CANCELLED };
})(typeof window !== 'undefined' ? window : globalThis);
