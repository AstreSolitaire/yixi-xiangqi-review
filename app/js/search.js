/* 弈析 · 中国象棋复盘助手 — 引擎搜索
 * 迭代加深 + PVS + 置换表 + 静态搜索 + 空着裁剪 + 后手裁剪（LMR），支持多候选着法（MultiPV）。
 * 搜索按“根着法”分步执行（step），以便在工作线程中持续汇报进度，或在主线程上分片运行而不卡界面。
 */
(function (root) {
  'use strict';
  const XQ = root.XQ;
  const B = XQ.board;
  const E = XQ.eval;
  const U = XQ.util;

  const INF = 32000, MATE = 30000, MATE_BOUND = 29000;
  const MAX_PLY = 100;
  // 静态搜索从进入处起最多再走多少层。双方子力互相悬空的混乱局面里，“将军—应将—吃子”的链路会呈指数膨胀，
  // 不设上限时深度 2 都算不完；超过上限直接按静态分值处理。
  const QS_MAX = 16;
  const TT_BITS = 20, TT_SIZE = 1 << TT_BITS, TT_MASK = TT_SIZE - 1;
  const TT_EXACT = 1, TT_LOWER = 2, TT_UPPER = 3;
  const ABORT = { abort: true };

  const ttKey = new Int32Array(TT_SIZE), ttLock = new Int32Array(TT_SIZE), ttDepth = new Int8Array(TT_SIZE);
  const ttFlag = new Int8Array(TT_SIZE), ttScore = new Int16Array(TT_SIZE), ttBest = new Int16Array(TT_SIZE);

  const S = {
    st: null, nodes: 0, startMs: 0, limitMs: 0, depthLimit: 64, aborted: false, stopped: false,
    multiPv: 1, rootSide: B.RED, rootMoves: [], iter: 1, line: 0, ci: 0, cands: [], alpha: 0, best: null,
    cur: [], last: [], final: [], phase: 'idle', dirty: false, mate: false,
    killers: new Int16Array(MAX_PLY * 2), history: new Int32Array(8100),
    pvTable: new Int16Array(MAX_PLY * MAX_PLY), pvLen: new Int8Array(MAX_PLY),
    moveBuf: Array.from({ length: MAX_PLY + 2 }, () => new Int16Array(256)),
    scoreBuf: Array.from({ length: MAX_PLY + 2 }, () => new Int32Array(256)),
    pathKey: new Int32Array(MAX_PLY + 2), pathLock: new Int32Array(MAX_PLY + 2), nullPly: new Uint8Array(MAX_PLY + 2),
    histKey: null, histLock: null, qRoot: 0, histFilter: new Uint8Array(65536),
    aspLow: -INF, aspHigh: INF, aspFails: 0
  };

  const sideIndex = side => (side > 0 ? 0 : 1);

  /* ---------------------------------------------------------------- 对外接口 */
  // opts: { state, multiPv, timeMs, depth, history: [[key, lock], ...] 根局面之前的局面序列 }
  function start(opts) {
    const st = (S.st = B.copyState(opts.state));
    S.rootSide = st.side;
    S.multiPv = Math.max(1, opts.multiPv || 1);
    S.limitMs = opts.timeMs > 0 ? opts.timeMs : 1000;
    S.depthLimit = opts.depth > 0 ? opts.depth : 64;
    S.nodes = 0;
    S.aborted = false;
    S.stopped = false;
    S.startMs = Date.now();
    ttKey.fill(0); // 清空置换表，保证同一局面、同一参数的结果可复现
    S.killers.fill(0);
    S.history.fill(0);
    S.histFilter.fill(0);
    const hist = opts.history || [];
    S.histKey = new Int32Array(hist.length);
    S.histLock = new Int32Array(hist.length);
    for (let i = 0; i < hist.length; i++) {
      S.histKey[i] = hist[i][0];
      S.histLock[i] = hist[i][1];
      S.histFilter[hist[i][0] & 0xffff] = 1;
    }
    S.pathKey[0] = st.key;
    S.pathLock[0] = st.lock;
    S.nullPly[0] = 0;

    const legal = B.legalMoves(st);
    S.rootMoves = legal.map(m => {
      const cap = st.sq[B.moveTo(m)];
      return { move: m, order: cap ? 100000 + E.VAL[Math.abs(cap)] : 0 };
    });
    S.iter = 1;
    S.line = 0;
    S.ci = 0;
    S.cands = [];
    S.cur = [];
    S.last = [];
    S.final = [];
    S.aspLow = -INF;
    S.aspHigh = INF;
    S.aspFails = 0;
    S.mate = legal.length === 0;
    S.phase = legal.length ? 'search' : 'done';
    S.dirty = true;
  }

  // 执行一个根着法的搜索；返回 'search'（继续）或 'done'
  function step() {
    if (S.phase !== 'search') return S.phase;
    if (S.stopped || timeUp()) return finish();
    const st = S.st;
    if (S.ci === 0) setupLine();
    const cand = S.cands[S.ci];
    const depth = S.iter - 1;
    S.pathKey[1] = 0;

    const cap = B.makeMove(st, cand.move);
    S.pathKey[1] = st.key;
    S.pathLock[1] = st.lock;
    S.nullPly[1] = 0;
    let score;
    try {
      if (S.ci === 0) {
        score = -search(depth, -S.aspHigh, -S.alpha, 1, true);
      } else {
        score = -search(depth, -S.alpha - 1, -S.alpha, 1, false);
        if (score > S.alpha) score = -search(depth, -S.aspHigh, -S.alpha, 1, true);
      }
    } catch (e) {
      B.unmakeMove(st, cand.move, cap);
      if (e === ABORT) return finish();
      throw e;
    }
    B.unmakeMove(st, cand.move, cap);

    cand.order = score;
    // 渴望窗口收窄后，有的候选可能整体低于窗口下界：仍要记下这一行的最好结果，否则这一行就空了
    if (!S.lineBest || score > S.lineBest.score) S.lineBest = { move: cand.move, score, depth: S.iter, pv: extractPv(cand.move) };
    if (score > S.alpha) {
      S.alpha = score;
      S.best = { move: cand.move, score, depth: S.iter, pv: extractPv(cand.move) };
    }
    S.ci++;
    if (S.ci >= S.cands.length) endLine();
    return S.phase;
  }

  function setupLine() {
    const excluded = new Set(S.cur.map(r => r.move));
    S.cands = S.rootMoves.filter(r => !excluded.has(r.move)).sort((a, b) => b.order - a.order);
    S.alpha = S.aspLow;
    S.best = null;
    S.lineBest = null;
  }

  /* 新一层开始前，围绕上一层的最优分设一个很窄的窗口（渴望窗口）：
   * 绝大多数时候分数不会跳出这个范围，需要判断的着法少得多，同样的时间能多算一两层。 */
  function startIteration() {
    const prev = S.last[0];
    const narrow = prev && S.iter > 2 && !U.isMateScore(prev.score) && S.aspFails < 2;
    if (narrow) {
      S.aspLow = prev.score - 50;
      S.aspHigh = prev.score + 50;
    } else {
      S.aspLow = -INF;
      S.aspHigh = INF;
    }
    S.cur = [];
    S.line = 0;
  }

  function endLine() {
    const row = S.best || S.lineBest;
    if (!row) { // 理论上不会发生；兜底避免把空结果写进候选列表
      S.ci = 0;
      S.line = 0;
      S.cur = [];
      return;
    }
    S.cur.push(row);
    S.line++;
    S.ci = 0;
    S.dirty = true;
    if (S.line >= S.multiPv || S.cur.length >= S.rootMoves.length) {
      // 渴望窗口失败：本层结果不可信，放宽窗口把同一层重算一遍
      const top = S.cur[0];
      const failed = top && S.aspHigh < INF && (top.score <= S.aspLow || top.score >= S.aspHigh);
      if (failed && !S.stopped) {
        S.aspFails++;
        S.aspLow = Math.max(-INF, S.aspLow - 400);
        S.aspHigh = Math.min(INF, S.aspHigh + 400);
        S.cur = [];
        S.line = 0;
        return;
      }
      S.aspFails = 0;
      S.last = S.cur;
      S.cur = [];
      S.line = 0;
      S.iter++;
      // 已找到不长于当前深度的连杀，再加深也不会更短
      const bestNow = S.last[0];
      if (bestNow && U.isMateScore(bestNow.score) && MATE - Math.abs(bestNow.score) <= bestNow.depth) S.stopped = true;
      if (S.iter > S.depthLimit) S.stopped = true;
      startIteration();
    }
  }

  function finish() {
    if (S.phase === 'done') return 'done';
    S.phase = 'done';
    S.final = merge();
    S.dirty = true;
    return 'done';
  }

  // 本轮已算完的候选优先，其余沿用上一轮结果；保证着法不重复
  function merge() {
    const out = S.cur.slice();
    const seen = new Set(out.map(r => r.move));
    for (const r of S.last) {
      if (out.length >= S.multiPv) break;
      if (!seen.has(r.move)) {
        out.push(r);
        seen.add(r.move);
      }
    }
    return out;
  }

  /* 输出前排序：按“对走棋方的好坏”从好到差（第一名就是该方最好的着法），
   * 输出里的 score 仍统一换算成红方视角，供记谱、局势图和整局分析使用。 */
  function pack(list) {
    const side = S.rootSide;
    return list
      .map((r, i) => ({ move: r.move, score: r.score * side, depth: r.depth, pv: r.pv.slice(), order: i, own: r.score }))
      .sort((a, b) => b.own - a.own || a.order - b.order)
      .map((l, i) => { delete l.order; delete l.own; l.rank = i; return l; });
  }

  // 自上次调用以来是否有新结果
  function takeUpdate() {
    if (!S.dirty) return null;
    S.dirty = false;
    return getInfo();
  }

  function getInfo() {
    return {
      depth: S.iter,
      nodes: S.nodes,
      elapsed: Date.now() - S.startMs,
      lines: pack(S.cur.length ? merge() : S.last)
    };
  }

  function getResult() {
    const info = getInfo();
    info.lines = pack(S.final);
    info.mate = S.mate;
    info.inCheck = S.st ? B.inCheck(S.st, S.rootSide) : false;
    return info;
  }

  function extractPv(rootMove) {
    const pv = [rootMove];
    const base = MAX_PLY;
    for (let k = 1; k < S.pvLen[1]; k++) pv.push(S.pvTable[base + k]);
    return pv;
  }

  /* ---------------------------------------------------------------- 内部搜索 */
  function timeUp() {
    // 至少完整算完第一层
    return S.last.length > 0 && Date.now() - S.startMs >= S.limitMs;
  }

  function isRepetition(ply) {
    const key = S.st.key, lock = S.st.lock;
    for (let i = 0; i < ply; i++) if (S.pathKey[i] === key && S.pathLock[i] === lock) return true;
    if (S.histKey.length && S.histFilter[key & 0xffff]) {
      for (let i = S.histKey.length - 1; i >= 0; i--) if (S.histKey[i] === key && S.histLock[i] === lock) return true;
    }
    return false;
  }

  function scoreMoves(st, list, n, ttMove, ply) {
    const b = st.sq, sc = S.scoreBuf[ply], hist = S.history;
    const k0 = S.killers[ply * 2], k1 = S.killers[ply * 2 + 1];
    for (let i = 0; i < n; i++) {
      const m = list[i];
      let s;
      if (m === ttMove) s = 1 << 30;
      else {
        const victim = b[(m >> 7) & 127];
        if (victim !== 0) s = 1000000 + E.VAL[victim > 0 ? victim : -victim] * 8 - E.VAL[Math.abs(b[m & 127])] / 10;
        else if (m === k0) s = 900000;
        else if (m === k1) s = 800000;
        else s = hist[(m & 127) * 90 + ((m >> 7) & 127)];
      }
      sc[i] = s;
    }
  }

  // 把 [i, n) 中评分最高的着法换到位置 i
  function pickBest(list, sc, i, n) {
    let bi = i;
    for (let j = i + 1; j < n; j++) if (sc[j] > sc[bi]) bi = j;
    if (bi !== i) {
      const tm = list[i], ts = sc[i];
      list[i] = list[bi];
      sc[i] = sc[bi];
      list[bi] = tm;
      sc[bi] = ts;
    }
  }

  function search(depth, alpha, beta, ply, pvNode) {
    const st = S.st;
    if ((++S.nodes & 2047) === 0 && timeUp()) {
      S.aborted = true;
      throw ABORT;
    }
    S.pvLen[ply] = ply; // 先清空，后续任何提前返回都不会留下上一分支的残影
    if (isRepetition(ply)) return 0; // 重复局面按和棋处理
    if (ply >= MAX_PLY - 1) return E.evaluate(st) * st.side;

    const checked = B.inCheck(st, st.side);
    if (checked) depth++; // 应将着法延伸
    if (depth <= 0) {
      S.qRoot = ply; // 记录进入静态搜索的位置；静态搜索只会递归调用自身，子树内这个值保持不变
      return qsearch(alpha, beta, ply);
    }

    // 杀棋距离剪枝
    if (alpha < -MATE + ply) alpha = -MATE + ply;
    if (beta > MATE - ply - 1) beta = MATE - ply - 1;
    if (alpha >= beta) return alpha;

    let ttMove = 0;
    const idx = st.key & TT_MASK;
    if (ttKey[idx] === st.key && ttLock[idx] === st.lock) {
      ttMove = ttBest[idx];
      if (!pvNode && ttDepth[idx] >= depth) {
        let s = ttScore[idx];
        if (s > MATE_BOUND) s -= ply;
        else if (s < -MATE_BOUND) s += ply;
        const f = ttFlag[idx];
        if (f === TT_EXACT || (f === TT_LOWER && s >= beta) || (f === TT_UPPER && s <= alpha)) return s;
      }
    }

    const staticEval = E.evaluate(st) * st.side;

    // 空着裁剪：即使跳过一步仍然不亏，说明这个局面太好了，直接剪掉
    if (!pvNode && !checked && depth >= 3 && staticEval >= beta && !S.nullPly[ply] && E.last.heavy[sideIndex(st.side)] > 0) {
      const R = depth > 6 ? 3 : 2;
      B.makeNull(st);
      S.pathKey[ply + 1] = st.key;
      S.pathLock[ply + 1] = st.lock;
      S.nullPly[ply + 1] = 1;
      const score = -search(depth - 1 - R, -beta, -beta + 1, ply + 1, false);
      B.makeNull(st);
      if (score >= beta) return score > MATE_BOUND ? beta : score;
    }

    const list = S.moveBuf[ply];
    const n = B.generateMoves(st, false, list);
    scoreMoves(st, list, n, ttMove, ply);
    const pvHere = beta - alpha > 1;
    const futility = !pvHere && !checked && depth <= 2 && staticEval + 120 * depth <= alpha;
    // 后期着法裁剪：安静着法在浅层基本不会翻转局面，排在很后面时直接不再搜索
    const lateLimit = !pvHere && !checked ? 4 + depth * 3 : Infinity;
    let best = -INF, bestMove = 0, legal = 0, raised = false;

    for (let i = 0; i < n; i++) {
      pickBest(list, S.scoreBuf[ply], i, n);
      const m = list[i];
      const isCap = st.sq[(m >> 7) & 127] !== 0;
      if (futility && !isCap && legal > 0) continue;
      if (!isCap && legal >= lateLimit) continue;

      const cap = B.makeMove(st, m);
      if (B.moverInCheck(st)) {
        B.unmakeMove(st, m, cap);
        continue;
      }
      legal++;
      const givesCheck = B.inCheck(st, st.side);
      const newDepth = depth - 1;
      S.pathKey[ply + 1] = st.key;
      S.pathLock[ply + 1] = st.lock;
      S.nullPly[ply + 1] = 0;
      let score;
      if (legal === 1) {
        score = -search(newDepth, -beta, -alpha, ply + 1, pvHere);
      } else {
        let reduction = 0;
        if (depth >= 3 && legal > 3 && !isCap && !givesCheck && !checked) reduction = legal > 8 ? 2 : 1;
        score = -search(newDepth - reduction, -alpha - 1, -alpha, ply + 1, false);
        if (reduction > 0 && score > alpha) score = -search(newDepth, -alpha - 1, -alpha, ply + 1, false);
        if (score > alpha && score < beta) score = -search(newDepth, -beta, -alpha, ply + 1, true);
      }
      B.unmakeMove(st, m, cap);

      if (score > best) {
        best = score;
        bestMove = m;
        if (score > alpha) {
          raised = true;
          alpha = score;
          S.pvTable[ply * MAX_PLY + ply] = m;
          for (let k = ply + 1; k < S.pvLen[ply + 1]; k++) S.pvTable[ply * MAX_PLY + k] = S.pvTable[(ply + 1) * MAX_PLY + k];
          S.pvLen[ply] = S.pvLen[ply + 1];
          if (score >= beta) {
            if (!isCap) {
              if (S.killers[ply * 2] !== m) {
                S.killers[ply * 2 + 1] = S.killers[ply * 2];
                S.killers[ply * 2] = m;
              }
              const h = (m & 127) * 90 + ((m >> 7) & 127);
              S.history[h] += depth * depth;
              if (S.history[h] > 600000) for (let k = 0; k < 8100; k++) S.history[k] >>= 1;
            }
            break;
          }
        }
      }
    }

    if (legal === 0) return -MATE + ply; // 绝杀或困毙，均判负

    let stored = best;
    if (stored > MATE_BOUND) stored += ply;
    else if (stored < -MATE_BOUND) stored -= ply;
    ttKey[idx] = st.key;
    ttLock[idx] = st.lock;
    ttDepth[idx] = depth;
    ttScore[idx] = stored;
    ttBest[idx] = bestMove;
    ttFlag[idx] = best >= beta ? TT_LOWER : raised ? TT_EXACT : TT_UPPER;
    return best;
  }

  function qsearch(alpha, beta, ply) {
    const st = S.st;
    if ((++S.nodes & 2047) === 0 && timeUp()) {
      S.aborted = true;
      throw ABORT;
    }
    if (ply - S.qRoot >= QS_MAX) return E.evaluate(st) * st.side;
    if (ply >= MAX_PLY - 1) return E.evaluate(st) * st.side; // 兜底：任何情况下都不能越过各缓冲区的末尾
    const checked = B.inCheck(st, st.side);
    S.pvLen[ply] = ply;
    let best = -INF, stand = 0;
    if (!checked) {
      stand = E.evaluate(st) * st.side;
      if (stand >= beta) return stand;
      if (stand > alpha) alpha = stand;
      best = stand;
    }
    const list = S.moveBuf[ply];
    const n = B.generateMoves(st, !checked, list);
    scoreMoves(st, list, n, 0, ply);
    let legal = 0;
    for (let i = 0; i < n; i++) {
      pickBest(list, S.scoreBuf[ply], i, n);
      const m = list[i];
      const from = m & 127, to = (m >> 7) & 127;
      const victim = st.sq[to];
      if (!checked && stand + E.VAL[Math.abs(victim)] + 80 <= alpha) continue;
      const attackerVal = E.VAL[Math.abs(st.sq[from])];
      const cap = B.makeMove(st, m);
      if (B.moverInCheck(st)) {
        B.unmakeMove(st, m, cap);
        continue;
      }
      // 明显吃亏的兑子（用小子吃有保护的大子）不再展开：这正是静态搜索里最容易爆炸的地方
      if (!checked && victim !== 0 && E.VAL[Math.abs(victim)] + 60 < attackerVal && B.isAttacked(st, to, st.side)) {
        B.unmakeMove(st, m, cap);
        continue;
      }
      legal++;
      const score = -qsearch(-beta, -alpha, ply + 1);
      B.unmakeMove(st, m, cap);
      if (score > best) {
        best = score;
        if (score > alpha) {
          alpha = score;
          if (score >= beta) break;
        }
      }
    }
    if (checked && legal === 0) return -MATE + ply;
    return best;
  }

  XQ.search = { start, step, takeUpdate, getInfo, getResult };
})(typeof window !== 'undefined' ? window : globalThis);
