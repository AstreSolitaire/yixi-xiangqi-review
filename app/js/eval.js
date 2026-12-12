/* 弈析 · 中国象棋复盘助手 — 局面评估
 * 分值单位：传统子力分 ×10（车≈900、马≈400、炮≈450、仕相≈150、未过河兵≈45），正数表示红方优势。
 * 棋子位置表以 10 行 × 9 列书写，第 0 行为黑方底线，采用红方视角；黑方上下镜像。
 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const B = XQ.board;

  const grid = s => s.trim().split(/\s*\n\s*/).map(line => line.trim().split(/\s+/).map(Number));

  // 固定子力值（用于吃子排序与剪枝；将/帅给很大值即可）
  const VAL = [0, 6000, 150, 150, 400, 900, 450, 45];

  const ROOK_PST = grid(`
    -3   9   9  12  12  12   9   9  -3
     6  15  18  21  21  21  18  15   6
     3   9  12  12  12  12  12   9   3
     0   6   9   9   9   9   9   6   0
     0   6   9   9   9   9   9   6   0
     0   3   6   6   6   6   6   3   0
    -3   0   3   3   3   3   3   0  -3
    -6   0   0   0   0   0   0   0  -6
    -9  -3   0   0   0   0   0  -3  -9
   -12  -6   0   0   0   0   0  -6 -12`);

  const HORSE_PST = grid(`
     0  -6   0   0   0   0   0  -6   0
    -3   9  15  21  18  21  15   9  -3
     3  18  24  21  24  21  24  18   3
     6  21  24  27  27  27  24  21   6
     6  21  24  27  30  27  24  21   6
     3  15  21  24  24  24  21  15   3
    -3   9  15  18  18  18  15   9  -3
    -6   3   9   9   6   9   9   3  -6
    -9  -3   0   0   0   0   0  -3  -9
   -12  -6   0   0   0   0   0  -6 -12`);

  const CANNON_PST = grid(`
     9   6   0 -15 -18 -15   0   6   9
     3   3   0  -6  -9  -6   0   3   3
     3   3   0  -6  -9  -6   0   3   3
     3   3   0  -6  -9  -6   0   3   3
     0   3   6   9  12   9   6   3   0
     0   3   6   9  15   9   6   3   0
    -3   0   3   9  18   9   3   0  -3
     0   0   3   9  21   9   3   0   0
     0   0   3   6   9   6   3   0   0
     0   0   3  -9 -12  -9   3   0   0`);

  // 兵的位置表直接给出总价值（含未过河的基础值）
  const PAWN_TOTAL = grid(`
    40  50  60  40  60  40  60  50  40
   100 140 170 200 240 200 170 140 100
    80 120 150 180 210 180 150 120  80
    60 100 130 150 170 150 130 100  60
    50  70  90 110 130 110  90  70  50
    45  60  80 100 120 100  80  60  45
    45  45  45  45  45  45  45  45  45
    45  45  45  45  45  45  45  45  45
    45  45  45  45  45  45  45  45  45
    45  45  45  45  45  45  45  45  45`);

  const zero = () => grid(new Array(10).fill('0 0 0 0 0 0 0 0 0').join('\n'));

  const ADVISOR_PST = zero();
  ADVISOR_PST[8][4] = 3;
  const ELEPHANT_PST = zero();
  ELEPHANT_PST[7][4] = 6;
  ELEPHANT_PST[5][2] = ELEPHANT_PST[5][6] = 3;
  const KING_OP = zero();
  KING_OP[9][3] = KING_OP[9][5] = -4;
  KING_OP[8][3] = KING_OP[8][5] = -6;
  KING_OP[8][4] = -10;
  KING_OP[7][3] = KING_OP[7][4] = KING_OP[7][5] = -12;
  const KING_EG = zero();
  KING_EG[9][4] = -6;
  KING_EG[8][4] = 6;
  KING_EG[8][3] = KING_EG[8][5] = 10;
  KING_EG[7][3] = KING_EG[7][5] = 14;
  KING_EG[7][4] = 16;

  const withBase = (t, base) => t.map(row => row.map(v => v + base));

  // 开局 / 残局两套表，各按 [红方视角, 黑方视角（上下镜像）] 存放
  function build(pairs) {
    const op = [[], []], eg = [[], []];
    for (const [type, opening, endgame] of pairs) {
      for (let si = 0; si < 2; si++) {
        const o = new Int16Array(90), e = new Int16Array(90);
        for (let r = 0; r < 10; r++) {
          for (let c = 0; c < 9; c++) {
            const rr = si === 0 ? r : 9 - r;
            o[rr * 9 + c] = opening[r][c];
            e[rr * 9 + c] = endgame[r][c];
          }
        }
        op[si][type] = o;
        eg[si][type] = e;
      }
    }
    return { op, eg };
  }

  const TABLES = build([
    [B.KING, KING_OP, KING_EG],
    [B.ADVISOR, withBase(ADVISOR_PST, 150), withBase(ADVISOR_PST, 130)],
    [B.ELEPHANT, withBase(ELEPHANT_PST, 150), withBase(ELEPHANT_PST, 130)],
    [B.HORSE, withBase(HORSE_PST, 400), withBase(HORSE_PST, 430)],
    [B.ROOK, withBase(ROOK_PST, 900), withBase(ROOK_PST, 950)],
    [B.CANNON, withBase(CANNON_PST, 450), withBase(CANNON_PST, 400)],
    [B.PAWN, PAWN_TOTAL, PAWN_TOTAL]
  ]);
  const OP = TABLES.op, EG = TABLES.eg;

  const PHASE_UNIT = { [B.ROOK]: 1800, [B.CANNON]: 900, [B.HORSE]: 800 };
  const HEAVY_UNIT = { [B.ROOK]: 100, [B.CANNON]: 50, [B.HORSE]: 30 };

  // 上一次评估得到的双方大子数量，供搜索的空着裁剪使用
  const last = { heavy: [0, 0] };

  /* 返回红方视角的分值 */
  function evaluate(st) {
    const b = st.sq;
    let opR = 0, opB = 0, egR = 0, egB = 0, phase = 0, mob = 0;
    const advisors = [0, 0], elephants = [0, 0], heavy = [0, 0], heavyCount = [0, 0];

    for (let sq = 0; sq < 90; sq++) {
      const pc = b[sq];
      if (pc === 0) continue;
      const red = pc > 0, si = red ? 0 : 1, t = red ? pc : -pc;
      if (red) {
        opR += OP[0][t][sq];
        egR += EG[0][t][sq];
      } else {
        opB += OP[1][t][sq];
        egB += EG[1][t][sq];
      }
      switch (t) {
        case B.HORSE:
          phase += PHASE_UNIT[t];
          heavy[si] += HEAVY_UNIT[t];
          heavyCount[si]++;
          mob += B.horseMobility(st, sq) * pc;
          break;
        case B.ROOK:
        case B.CANNON:
          phase += PHASE_UNIT[t];
          heavy[si] += HEAVY_UNIT[t];
          heavyCount[si]++;
          break;
        case B.ADVISOR:
          advisors[si]++;
          break;
        case B.ELEPHANT:
          elephants[si]++;
          break;
      }
    }
    last.heavy[0] = heavyCount[0];
    last.heavy[1] = heavyCount[1];

    // 缺仕相的代价取决于对方还有多少进攻子力；帅门前无兵保护（空头）同样危险
    const safety = si => {
      const foe = 1 - si;
      let s = ((2 - advisors[si]) + (2 - elephants[si])) * heavy[foe] / 10;
      const ksq = st.ks[si];
      if (B.colOf(ksq) === 4) {
        const own = si === 0 ? B.PAWN : -B.PAWN;
        let guarded = false;
        if (si === 0) for (let r = B.rowOf(ksq) - 1; r >= 5 && !guarded; r--) guarded = b[r * 9 + 4] === own;
        else for (let r = B.rowOf(ksq) + 1; r <= 4 && !guarded; r++) guarded = b[r * 9 + 4] === own;
        if (!guarded) s += heavy[foe] / 12;
      }
      return s;
    };

    const opening = Math.min(1, phase / 14000), endgame = 1 - opening;
    let score = (opR - opB) * opening + (egR - egB) * endgame + 3 * mob;
    score -= (safety(0) - safety(1)) * opening;
    score += st.side === B.RED ? 8 : -8; // 先手价值
    return Math.round(score);
  }

  XQ.eval = { VAL, evaluate, last };
})(typeof window !== 'undefined' ? window : globalThis);
