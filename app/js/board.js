/* 弈析 · 中国象棋复盘助手 — 棋盘表示、走法生成、规则判定、FEN */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});

  const RED = 1, BLACK = -1;
  const KING = 1, ADVISOR = 2, ELEPHANT = 3, HORSE = 4, ROOK = 5, CANNON = 6, PAWN = 7;
  const INITIAL_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

  // 格点编号 sq = row*9 + col。row 0 是黑方底线（屏幕上方），row 9 是红方底线（屏幕下方）。
  // 棋子用带符号整数：红方 1~7（帅仕相马车炮兵），黑方 -1~-7（将士象马车炮卒），0 为空。
  const rowOf = sq => (sq / 9) | 0;
  const colOf = sq => sq % 9;
  const sqOf = (r, c) => r * 9 + c;
  const inBoard = (r, c) => r >= 0 && r < 10 && c >= 0 && c < 9;
  const inPalace = (side, r, c) => c >= 3 && c <= 5 && (side === RED ? r >= 7 && r <= 9 : r >= 0 && r <= 2);
  const sideIdx = side => (side === RED ? 0 : 1);

  // 着法编码：低 7 位起点，高 7 位终点
  const moveFrom = m => m & 127;
  const moveTo = m => (m >> 7) & 127;
  const mkMove = (from, to) => from | (to << 7);

  const ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

  // ---------------------------------------------------------------- 预计算走法表
  const KING_MOVES = [], KING_N = new Int8Array(90);
  const ADVISOR_MOVES = [[], []], ADVISOR_N = [new Int8Array(90), new Int8Array(90)];
  const ELEPHANT_MOVES = [[], []], ELEPHANT_N = [new Int8Array(90), new Int8Array(90)]; // 成对存放：终点, 象眼
  const HORSE_MOVES = [], HORSE_N = new Int8Array(90);                                  // 成对存放：终点, 马腿
  const PAWN_MOVES = [[], []], PAWN_N = [new Int8Array(90), new Int8Array(90)];
  const HORSE_ATTACKERS = [], HORSE_ATT_N = new Int8Array(90);                          // 成对存放：马的位置, 马腿
  const PAWN_ATTACKERS = [[], []], PAWN_ATT_N = [new Int8Array(90), new Int8Array(90)];
  const RAYS = []; // RAYS[sq] = [上, 下, 左, 右]，由近到远

  for (let sq = 0; sq < 90; sq++) {
    const r = rowOf(sq), c = colOf(sq);
    const owner = inPalace(RED, r, c) ? RED : inPalace(BLACK, r, c) ? BLACK : 0;

    const km = [];
    if (owner) for (const [dr, dc] of ORTHO) if (inPalace(owner, r + dr, c + dc)) km.push(sqOf(r + dr, c + dc));
    KING_MOVES[sq] = Int8Array.from(km);
    KING_N[sq] = km.length;

    for (const side of [RED, BLACK]) {
      const si = sideIdx(side);
      const ownHalf = side === RED ? r >= 5 : r <= 4;

      const am = [];
      if (owner === side) for (const [dr, dc] of DIAG) if (inPalace(side, r + dr, c + dc)) am.push(sqOf(r + dr, c + dc));
      ADVISOR_MOVES[si][sq] = Int8Array.from(am);
      ADVISOR_N[si][sq] = am.length;

      const em = [];
      if (ownHalf) {
        for (const [dr, dc] of DIAG) {
          const rr = r + dr * 2, cc = c + dc * 2;
          if (inBoard(rr, cc) && (side === RED ? rr >= 5 : rr <= 4)) em.push(sqOf(rr, cc), sqOf(r + dr, c + dc));
        }
      }
      ELEPHANT_MOVES[si][sq] = Int8Array.from(em);
      ELEPHANT_N[si][sq] = em.length / 2;

      const pm = [];
      const fwd = side === RED ? r - 1 : r + 1;
      if (inBoard(fwd, c)) pm.push(sqOf(fwd, c));
      if (!ownHalf) {
        if (c > 0) pm.push(sq - 1);
        if (c < 8) pm.push(sq + 1);
      }
      PAWN_MOVES[si][sq] = Int8Array.from(pm);
      PAWN_N[si][sq] = pm.length;
    }

    const hm = [];
    for (const [dr, dc, lr, lc] of [[-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0], [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1]]) {
      if (inBoard(r + dr, c + dc)) hm.push(sqOf(r + dr, c + dc), sqOf(r + lr, c + lc));
    }
    HORSE_MOVES[sq] = Int8Array.from(hm);
    HORSE_N[sq] = hm.length / 2;
  }

  for (const side of [RED, BLACK]) {
    const si = sideIdx(side), foe = sideIdx(-side);
    for (let p = 0; p < 90; p++) {
      const moves = PAWN_MOVES[si][p];
      for (let i = 0; i < moves.length; i++) (PAWN_ATTACKERS[foe][moves[i]] = PAWN_ATTACKERS[foe][moves[i]] || []).push(p);
    }
  }
  for (let s = 0; s < 90; s++) {
    const hm = HORSE_MOVES[s];
    for (let i = 0; i < hm.length; i += 2) (HORSE_ATTACKERS[hm[i]] = HORSE_ATTACKERS[hm[i]] || []).push(s, hm[i + 1]);
  }
  for (let sq = 0; sq < 90; sq++) {
    HORSE_ATTACKERS[sq] = Int8Array.from(HORSE_ATTACKERS[sq] || []);
    HORSE_ATT_N[sq] = HORSE_ATTACKERS[sq].length / 2;
    for (let si = 0; si < 2; si++) {
      PAWN_ATTACKERS[si][sq] = Int8Array.from(PAWN_ATTACKERS[si][sq] || []);
      PAWN_ATT_N[si][sq] = PAWN_ATTACKERS[si][sq].length;
    }

    const r = rowOf(sq), c = colOf(sq), rays = [[], [], [], []];
    for (let rr = r - 1; rr >= 0; rr--) rays[0].push(sqOf(rr, c));
    for (let rr = r + 1; rr < 10; rr++) rays[1].push(sqOf(rr, c));
    for (let cc = c - 1; cc >= 0; cc--) rays[2].push(sqOf(r, cc));
    for (let cc = c + 1; cc < 9; cc++) rays[3].push(sqOf(r, cc));
    RAYS[sq] = rays.map(a => Int8Array.from(a));
  }

  // ---------------------------------------------------------------- Zobrist 哈希
  function mulberry32(seed) {
    return function () {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const seeded = mulberry32(0x5A17C9E3);
  const rand32 = () => (seeded() * 4294967296) | 0;

  const ZKEY = [], ZLOCK = [];
  for (let p = 0; p < 14; p++) {
    const k = new Int32Array(90), l = new Int32Array(90);
    for (let s = 0; s < 90; s++) {
      k[s] = rand32();
      l[s] = rand32();
    }
    ZKEY.push(k);
    ZLOCK.push(l);
  }
  const ZSIDE_KEY = rand32(), ZSIDE_LOCK = rand32();
  const zobIdx = pc => (pc > 0 ? pc - 1 : 6 - pc);

  // ---------------------------------------------------------------- 局面状态
  function createState() {
    return { sq: new Int8Array(90), side: RED, key: 0, lock: 0, ks: new Int8Array(2), moves: new Int16Array(256), n: 0 };
  }

  function copyState(st) {
    const s = createState();
    s.sq.set(st.sq);
    s.side = st.side;
    s.key = st.key;
    s.lock = st.lock;
    s.ks.set(st.ks);
    return s;
  }

  function refreshKings(st) {
    for (let i = 0; i < 90; i++) {
      if (st.sq[i] === KING) st.ks[0] = i;
      else if (st.sq[i] === -KING) st.ks[1] = i;
    }
  }

  function hashAll(st) {
    let k = 0, l = 0;
    for (let i = 0; i < 90; i++) {
      const pc = st.sq[i];
      if (pc) {
        const z = zobIdx(pc);
        k ^= ZKEY[z][i];
        l ^= ZLOCK[z][i];
      }
    }
    if (st.side === BLACK) {
      k ^= ZSIDE_KEY;
      l ^= ZSIDE_LOCK;
    }
    st.key = k | 0;
    st.lock = l | 0;
  }

  function makeMove(st, m) {
    const from = m & 127, to = (m >> 7) & 127;
    const b = st.sq, pc = b[from], cap = b[to], zi = zobIdx(pc);
    let k = st.key ^ ZKEY[zi][from] ^ ZKEY[zi][to] ^ ZSIDE_KEY;
    let l = st.lock ^ ZLOCK[zi][from] ^ ZLOCK[zi][to] ^ ZSIDE_LOCK;
    if (cap) {
      const zc = zobIdx(cap);
      k ^= ZKEY[zc][to];
      l ^= ZLOCK[zc][to];
    }
    b[from] = 0;
    b[to] = pc;
    if (pc === KING) st.ks[0] = to;
    else if (pc === -KING) st.ks[1] = to;
    st.side = -st.side;
    st.key = k | 0;
    st.lock = l | 0;
    return cap;
  }

  function unmakeMove(st, m, cap) {
    const from = m & 127, to = (m >> 7) & 127;
    const b = st.sq, pc = b[to], zi = zobIdx(pc);
    let k = st.key ^ ZKEY[zi][from] ^ ZKEY[zi][to] ^ ZSIDE_KEY;
    let l = st.lock ^ ZLOCK[zi][from] ^ ZLOCK[zi][to] ^ ZSIDE_LOCK;
    b[from] = pc;
    b[to] = cap;
    if (cap) {
      const zc = zobIdx(cap);
      k ^= ZKEY[zc][to];
      l ^= ZLOCK[zc][to];
    }
    if (pc === KING) st.ks[0] = from;
    else if (pc === -KING) st.ks[1] = from;
    st.side = -st.side;
    st.key = k | 0;
    st.lock = l | 0;
  }

  function makeNull(st) {
    st.side = -st.side;
    st.key = (st.key ^ ZSIDE_KEY) | 0;
    st.lock = (st.lock ^ ZSIDE_LOCK) | 0;
  }

  // ---------------------------------------------------------------- 走法生成
  // 生成伪合法着法写入 out（默认 st.moves），返回数量；capsOnly 为真时只生成吃子着法。
  // 递归搜索时每一层必须传入各自的缓冲区，否则子节点的生成结果会覆盖父节点尚未搜索的着法。
  function generateMoves(st, capsOnly, out) {
    const b = st.sq, side = st.side;
    out = out || st.moves;
    const positive = side > 0;
    const si = positive ? 0 : 1;
    let n = 0;
    for (let sq = 0; sq < 90; sq++) {
      const pc = b[sq];
      if (pc === 0 || (pc > 0) !== positive) continue;
      switch (positive ? pc : -pc) {
        case ROOK: {
          const rays = RAYS[sq];
          for (let d = 0; d < 4; d++) {
            const ray = rays[d];
            for (let i = 0; i < ray.length; i++) {
              const to = ray[i], q = b[to];
              if (q === 0) {
                if (!capsOnly) out[n++] = sq | (to << 7);
              } else {
                if ((q > 0) !== positive) out[n++] = sq | (to << 7);
                break;
              }
            }
          }
          break;
        }
        case CANNON: {
          const rays = RAYS[sq];
          for (let d = 0; d < 4; d++) {
            const ray = rays[d];
            let screened = false;
            for (let i = 0; i < ray.length; i++) {
              const to = ray[i], q = b[to];
              if (!screened) {
                if (q === 0) {
                  if (!capsOnly) out[n++] = sq | (to << 7);
                } else screened = true;
              } else if (q !== 0) {
                if ((q > 0) !== positive) out[n++] = sq | (to << 7);
                break;
              }
            }
          }
          break;
        }
        case HORSE: {
          const mv = HORSE_MOVES[sq];
          for (let i = 0; i < mv.length; i += 2) {
            if (b[mv[i + 1]] !== 0) continue; // 蹩马腿
            const q = b[mv[i]];
            if (q === 0) {
              if (!capsOnly) out[n++] = sq | (mv[i] << 7);
            } else if ((q > 0) !== positive) out[n++] = sq | (mv[i] << 7);
          }
          break;
        }
        case ELEPHANT: {
          const mv = ELEPHANT_MOVES[si][sq];
          for (let i = 0; i < mv.length; i += 2) {
            if (b[mv[i + 1]] !== 0) continue; // 塞象眼
            const q = b[mv[i]];
            if (q === 0) {
              if (!capsOnly) out[n++] = sq | (mv[i] << 7);
            } else if ((q > 0) !== positive) out[n++] = sq | (mv[i] << 7);
          }
          break;
        }
        case ADVISOR: {
          const mv = ADVISOR_MOVES[si][sq];
          for (let i = 0; i < mv.length; i++) {
            const q = b[mv[i]];
            if (q === 0) {
              if (!capsOnly) out[n++] = sq | (mv[i] << 7);
            } else if ((q > 0) !== positive) out[n++] = sq | (mv[i] << 7);
          }
          break;
        }
        case KING: {
          const mv = KING_MOVES[sq];
          for (let i = 0; i < mv.length; i++) {
            const q = b[mv[i]];
            if (q === 0) {
              if (!capsOnly) out[n++] = sq | (mv[i] << 7);
            } else if ((q > 0) !== positive) out[n++] = sq | (mv[i] << 7);
          }
          break;
        }
        default: {
          // PAWN
          const mv = PAWN_MOVES[si][sq];
          for (let i = 0; i < mv.length; i++) {
            const q = b[mv[i]];
            if (q === 0) {
              if (!capsOnly) out[n++] = sq | (mv[i] << 7);
            } else if ((q > 0) !== positive) out[n++] = sq | (mv[i] << 7);
          }
        }
      }
    }
    if (out === st.moves) st.n = n;
    return n;
  }

  // ---------------------------------------------------------------- 攻击判定
  // sq 是否被 by 方攻击。facing 为真时额外考虑“将帅照面”（仅用于将/帅所在的格点）
  function isAttacked(st, sq, by, facing) {
    const b = st.sq, si = sideIdx(by);
    const tp = by * PAWN, th = by * HORSE, tk = by * KING, ta = by * ADVISOR, te = by * ELEPHANT;
    const tr = by * ROOK, tc = by * CANNON;
    let list = PAWN_ATTACKERS[si][sq];
    for (let i = list.length - 1; i >= 0; i--) if (b[list[i]] === tp) return true;
    list = HORSE_ATTACKERS[sq];
    for (let i = list.length - 2; i >= 0; i -= 2) if (b[list[i]] === th && b[list[i + 1]] === 0) return true;
    const r = rowOf(sq), c = colOf(sq);
    if (c > 0 && b[sq - 1] === tk && inPalace(by, r, c - 1)) return true;
    if (c < 8 && b[sq + 1] === tk && inPalace(by, r, c + 1)) return true;
    if (r > 0 && b[sq - 9] === tk && inPalace(by, r - 1, c)) return true;
    if (r < 9 && b[sq + 9] === tk && inPalace(by, r + 1, c)) return true;
    list = ADVISOR_MOVES[si][sq];
    for (let i = list.length - 1; i >= 0; i--) if (b[list[i]] === ta) return true;
    list = ELEPHANT_MOVES[si][sq];
    for (let i = list.length - 2; i >= 0; i -= 2) if (b[list[i]] === te && b[list[i + 1]] === 0) return true;
    const rays = RAYS[sq];
    for (let d = 0; d < 4; d++) {
      const ray = rays[d];
      let screen = false;
      for (let i = 0; i < ray.length; i++) {
        const q = b[ray[i]];
        if (q === 0) continue;
        if (!screen) {
          screen = true;
          if (q === tr || (facing && d < 2 && q === tk)) return true;
        } else {
          if (q === tc) return true;
          break;
        }
      }
    }
    return false;
  }

  function inCheck(st, side) {
    return isAttacked(st, st.ks[sideIdx(side)], -side, true);
  }

  // 马的不被蹩腿、且落点非己方棋子的可走点数（用于评估灵活度）
  function horseMobility(st, sq) {
    const b = st.sq, positive = b[sq] > 0, mv = HORSE_MOVES[sq];
    let n = 0;
    for (let i = 0; i < mv.length; i += 2) {
      if (b[mv[i + 1]] !== 0) continue;
      const q = b[mv[i]];
      if (q === 0 || (q > 0) !== positive) n++;
    }
    return n;
  }

  // 走完着法后（st.side 已切换为对方）行棋方的将/帅是否被攻击
  function moverInCheck(st) {
    return isAttacked(st, st.ks[sideIdx(-st.side)], st.side, true);
  }

  function legalMoves(st) {
    const n = generateMoves(st, false), res = [];
    for (let i = 0; i < n; i++) {
      const m = st.moves[i];
      const cap = makeMove(st, m);
      if (!moverInCheck(st)) res.push(m);
      unmakeMove(st, m, cap);
    }
    return res;
  }

  function validateState(st) {
    const b = st.sq, count = [new Int8Array(8), new Int8Array(8)];
    for (let i = 0; i < 90; i++) {
      const pc = b[i];
      if (!pc) continue;
      const t = pc > 0 ? pc : -pc;
      count[pc > 0 ? 0 : 1][t]++;
      if (t === KING && !inPalace(pc, rowOf(i), colOf(i))) return '将（帅）必须位于九宫之内';
    }
    if (count[0][KING] !== 1 || count[1][KING] !== 1) return '双方必须各有一个将（帅）';
    if (count[0][ADVISOR] > 2 || count[1][ADVISOR] > 2) return '每方仕（士）最多 2 个';
    if (count[0][ELEPHANT] > 2 || count[1][ELEPHANT] > 2) return '每方相（象）最多 2 个';
    if (count[0][PAWN] > 5 || count[1][PAWN] > 5) return '每方兵（卒）最多 5 个';
    const col = colOf(st.ks[0]);
    if (col === colOf(st.ks[1])) {
      let facing = true;
      for (let r = rowOf(st.ks[1]) + 1; r < rowOf(st.ks[0]); r++) {
        if (b[r * 9 + col]) {
          facing = false;
          break;
        }
      }
      if (facing) return '局面不合理：将帅不能照面';
    }
    if (inCheck(st, -st.side)) return '局面不合理：尚未行棋的一方正处于被将军状态';
    return null;
  }

  // ---------------------------------------------------------------- FEN
  const FEN_TYPES = { k: KING, a: ADVISOR, b: ELEPHANT, e: ELEPHANT, n: HORSE, h: HORSE, r: ROOK, c: CANNON, p: PAWN };

  function parseFEN(fen) {
    const parts = String(fen == null ? '' : fen).trim().split(/\s+/);
    const ranks = (parts[0] || '').split('/');
    if (ranks.length !== 10) throw new Error('FEN 局面部分应为 10 行（用“/”分隔）');
    const st = createState();
    for (let r = 0; r < 10; r++) {
      let c = 0;
      for (const ch of ranks[r]) {
        if (ch >= '1' && ch <= '9') {
          c += +ch;
        } else {
          const t = FEN_TYPES[ch.toLowerCase()];
          if (!t) throw new Error('FEN 含有无法识别的字符：“' + ch + '”');
          if (c > 8) throw new Error('FEN 第 ' + (r + 1) + ' 行超过 9 列');
          st.sq[r * 9 + c] = ch === ch.toLowerCase() ? -t : t;
          c++;
        }
      }
      if (c !== 9) throw new Error('FEN 第 ' + (r + 1) + ' 行不是 9 列');
    }
    const turn = (parts[1] || 'w').toLowerCase();
    st.side = turn === 'b' ? BLACK : RED;
    refreshKings(st);
    const err = validateState(st);
    if (err) throw new Error(err);
    hashAll(st);
    return st;
  }

  function toFEN(st) {
    let out = '';
    for (let r = 0; r < 10; r++) {
      let empty = 0;
      for (let c = 0; c < 9; c++) {
        const pc = st.sq[r * 9 + c];
        if (!pc) {
          empty++;
          continue;
        }
        if (empty) {
          out += empty;
          empty = 0;
        }
        const t = pc > 0 ? pc : -pc;
        const ch = 'kabnrcp' [t - 1];
        out += pc > 0 ? ch.toUpperCase() : ch;
      }
      if (empty) out += empty;
      if (r < 9) out += '/';
    }
    return out + (st.side === RED ? ' w - - 0 1' : ' b - - 0 1');
  }

  // ---------------------------------------------------------------- 面向界面的 Position
  class Position {
    constructor(st) {
      this.st = st;
      this._legal = null;
    }

    static initial() {
      return new Position(parseFEN(INITIAL_FEN));
    }

    static fromFEN(fen) {
      return new Position(parseFEN(fen));
    }

    get side() {
      return this.st.side;
    }

    get key() {
      return this.st.key;
    }

    get lock() {
      return this.st.lock;
    }

    piece(sq) {
      return this.st.sq[sq];
    }

    legalMoves() {
      if (!this._legal) this._legal = legalMoves(this.st);
      return this._legal;
    }

    isLegal(m) {
      return this.legalMoves().indexOf(m) >= 0;
    }

    inCheck() {
      return inCheck(this.st, this.st.side);
    }

    /* 无子可走即负：被将军为“绝杀”，否则为“困毙” */
    isOver() {
      return this.legalMoves().length === 0;
    }

    apply(m) {
      const st = copyState(this.st);
      makeMove(st, m);
      return new Position(st);
    }

    /* 同一盘面，改由另一方行棋（用于“假设轮到对方”） */
    withSide(side) {
      if (side === this.st.side) return this;
      const st = copyState(this.st);
      st.side = side;
      hashAll(st);
      return new Position(st);
    }

    toFEN() {
      return toFEN(this.st);
    }
  }

  XQ.board = {
    RED, BLACK, KING, ADVISOR, ELEPHANT, HORSE, ROOK, CANNON, PAWN, INITIAL_FEN,
    rowOf, colOf, sqOf, inBoard, inPalace, sideIdx, moveFrom, moveTo, mkMove,
    createState, copyState, refreshKings, hashAll, makeMove, unmakeMove, makeNull,
    generateMoves, isAttacked, inCheck, moverInCheck, horseMobility, legalMoves, validateState,
    parseFEN, toFEN, Position
  };
})(typeof window !== 'undefined' ? window : globalThis);
