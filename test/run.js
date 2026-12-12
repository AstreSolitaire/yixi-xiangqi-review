'use strict';
/* 弈析 · 核心逻辑测试：规则、记谱、引擎。运行：npm test
 * 可选参数：--only=rules|notation|engine 只跑某一组；--perft5 额外跑 perft(5)；--verbose 打印堆栈 */
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'app', 'js', f));
['util.js', 'board.js', 'notation.js', 'eval.js', 'search.js'].forEach(load);

const XQ = globalThis.XQ;
const B = XQ.board, N = XQ.notation, U = XQ.util, E = XQ.eval, S = XQ.search;
const sq = (r, c) => B.sqOf(r, c);
const mv = (r1, c1, r2, c2) => B.mkMove(sq(r1, c1), sq(r2, c2));

let passed = 0, failed = 0;
function test(name, fn) {
  const t0 = Date.now();
  try {
    fn();
    passed++;
    console.log(`  ok   ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}: ${e && e.message ? e.message : e}`);
    if (e && e.stack && process.argv.includes('--verbose')) console.log(e.stack);
  }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what || '值'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}
function ok(cond, what) {
  if (!cond) throw new Error(what || '断言失败');
}

const section = name => console.log(`\n[${name}]`);

/* 用坐标摆局：layout('w', [0,4,'k'], [9,4,'K'], [5,0,'R'])。小写为黑子，大写为红子。 */
function layout(turn, ...pieces) {
  const g = Array.from({ length: 10 }, () => new Array(9).fill(''));
  for (const [r, c, ch] of pieces) {
    if (g[r][c]) throw new Error('同一格放了两个子 ' + r + ',' + c);
    g[r][c] = ch;
  }
  const fen = g.map(row => {
    let out = '', empty = 0;
    for (const ch of row) {
      if (!ch) { empty++; continue; }
      if (empty) { out += empty; empty = 0; }
      out += ch;
    }
    return out + (empty || '');
  }).join('/');
  return B.Position.fromFEN(fen + ' ' + turn + ' - - 0 1');
}

/* ------------------------------------------------------------------ 规则 */
function perft(st, depth) {
  if (depth === 0) return 1;
  const list = new Int16Array(256); // 每层独立缓冲区，避免递归时覆盖
  const n = B.generateMoves(st, false, list);
  let nodes = 0;
  for (let i = 0; i < n; i++) {
    const m = list[i];
    const cap = B.makeMove(st, m);
    if (!B.moverInCheck(st)) nodes += depth === 1 ? 1 : perft(st, depth - 1);
    B.unmakeMove(st, m, cap);
  }
  return nodes;
}

// 独立于引擎的全宽杀棋证明：行棋方能否在 limit 步（半回合）内强制将杀
function canMate(st, limit) {
  if (limit < 1) return false;
  const moves = B.legalMoves(st);
  for (const m of moves) {
    const cap = B.makeMove(st, m);
    const replies = B.legalMoves(st);
    let mated = replies.length === 0;
    if (!mated && limit >= 3) {
      mated = true;
      for (const d of replies) {
        const c2 = B.makeMove(st, d);
        const win = canMate(st, limit - 2);
        B.unmakeMove(st, d, c2);
        if (!win) {
          mated = false;
          break;
        }
      }
    }
    B.unmakeMove(st, m, cap);
    if (mated) return true;
  }
  return false;
}
function mateDistance(st, maxPlies) {
  for (let l = 1; l <= maxPlies; l += 2) if (canMate(st, l)) return l;
  return 0;
}

function runSearch(state, opts) {
  S.start(Object.assign({ state, multiPv: 1, timeMs: 5000, depth: 12 }, opts));
  let guard = 0;
  while (S.step() !== 'done') ok(++guard < 5e6, '搜索未在合理步数内结束');
  return S.getResult();
}
const searchPos = (pos, opts) => runSearch(pos.st, opts);

function hasMove(pos, m) {
  return pos.legalMoves().indexOf(m) >= 0;
}
const from = (pos, r, c) => pos.legalMoves().filter(m => B.moveFrom(m) === sq(r, c));

const only = process.argv.find(a => a.startsWith('--only='));
const want = name => !only || name.includes(only.slice(7));

if (want('rules')) {
  section('规则：走法生成与 perft');
  const init = B.Position.initial();
  test('初始局面 FEN 往返', () => eq(init.toFEN(), B.INITIAL_FEN));
  test('初始局面红方 44 种着法', () => eq(init.legalMoves().length, 44));
  test('perft(1..4) 与公认值一致', () => {
    const st = B.parseFEN(B.INITIAL_FEN);
    eq(perft(st, 1), 44, 'perft 1');
    eq(perft(st, 2), 1920, 'perft 2');
    eq(perft(st, 3), 79666, 'perft 3');
    eq(perft(st, 4), 3290240, 'perft 4');
  });
  if (process.argv.includes('--perft5')) {
    test('perft(5)', () => eq(perft(B.parseFEN(B.INITIAL_FEN), 5), 133312995));
  }

  section('规则：特殊限制');
  test('蹩马腿：马被蹩则不能跳', () => {
    const p = layout('w', [0, 4, 'k'], [9, 3, 'K'], [9, 5, 'H']); // 马腿 (9,4) (8,5) 均为空
    eq(from(p, 9, 5).length, 4, '应有 4 个落点');
    ok([mv(9, 5, 8, 3), mv(9, 5, 8, 7), mv(9, 5, 7, 4), mv(9, 5, 7, 6)].every(m => hasMove(p, m)));
    const q = layout('w', [0, 4, 'k'], [9, 3, 'K'], [9, 5, 'H'], [8, 5, 'A']); // (8,5) 有仕，蹩住上跳的两条腿
    eq(from(q, 9, 5).length, 2, '蹩腿后只剩 2 个落点');
    ok(!hasMove(q, mv(9, 5, 7, 4)) && !hasMove(q, mv(9, 5, 7, 6)) && hasMove(q, mv(9, 5, 8, 3)));
  });
  test('塞象眼：相不能飞过被塞的象眼', () => {
    const p = layout('w', [0, 4, 'k'], [9, 3, 'K'], [9, 5, 'B']); // 象眼 (8,4) (8,6) 为空
    ok(hasMove(p, mv(9, 5, 7, 3)) && hasMove(p, mv(9, 5, 7, 7)), '象眼空则可飞');
    const q = layout('w', [0, 4, 'k'], [9, 3, 'K'], [9, 5, 'B'], [8, 4, 'A']); // (8,4) 有仕
    ok(!hasMove(q, mv(9, 5, 7, 3)) && hasMove(q, mv(9, 5, 7, 7)), '被塞的一侧不可飞，另一侧仍可飞');
  });
  test('相不过河、仕不出宫、帅不出宫', () => {
    const p = layout('w', [0, 4, 'k'], [9, 3, 'K'], [6, 4, 'B']); // 河口相：(4,2) (4,6) 已过河
    const targets = from(p, 6, 4).map(B.moveTo).map(B.rowOf);
    eq(targets.length, 2, '相的落点数');
    ok(targets.every(r => r >= 5), '相只能走己方半区');
    const a = layout('w', [0, 4, 'k'], [9, 3, 'K'], [8, 4, 'A']); // 花心仕，(9,3) 被帅占据
    const at = from(a, 8, 4).map(B.moveTo);
    eq(at.length, 3, '仕的落点数');
    ok(at.every(t => B.inPalace(B.RED, B.rowOf(t), B.colOf(t))), '仕只能走九宫');
    // 黑将也在四路，中间有兵相隔才不照面；帅有 平六、平四、进一 三个落点
    const k = layout('w', [0, 4, 'k'], [5, 4, 'P'], [9, 4, 'K']);
    const kt = from(k, 9, 4).map(B.moveTo);
    eq(kt.length, 3, '帅的落点数');
    ok(kt.every(t => B.inPalace(B.RED, B.rowOf(t), B.colOf(t))), '帅只能走九宫');
  });
  test('兵未过河只能前进，过河后可横走，不能后退', () => {
    const a = layout('w', [0, 3, 'k'], [9, 4, 'K'], [6, 4, 'P']); // 未过河
    const at = from(a, 6, 4).map(B.moveTo);
    eq(at.length, 1, '未过河兵着法数');
    eq(at[0], sq(5, 4));
    const b = layout('w', [0, 3, 'k'], [9, 4, 'K'], [4, 4, 'P']); // 已过河
    const bt = from(b, 4, 4).map(B.moveTo);
    eq(bt.length, 3, '过河兵着法数');
    ok([sq(3, 4), sq(4, 3), sq(4, 5)].every(t => bt.includes(t)) && !bt.includes(sq(5, 4)), '可进可平不可退');
    const c = layout('b', [0, 3, 'k'], [9, 4, 'K'], [3, 4, 'p']); // 黑卒未过河
    const ct = from(c, 3, 4).map(B.moveTo);
    eq(ct.length, 1, '未过河卒着法数');
    eq(ct[0], sq(4, 4), '黑卒向下');
    const d = layout('b', [0, 3, 'k'], [9, 4, 'K'], [5, 4, 'p']); // 黑卒已过河
    const dt = from(d, 5, 4).map(B.moveTo);
    eq(dt.length, 3, '过河卒着法数');
    ok([sq(6, 4), sq(5, 3), sq(5, 5)].every(t => dt.includes(t)));
    const bottom = layout('w', [0, 3, 'k'], [9, 4, 'K'], [0, 4, 'P']); // 底兵只能横走
    eq(from(bottom, 0, 4).length, 2, '底兵着法数');
  });
  test('炮吃子必须隔一个炮架，平移不吃子', () => {
    const p = layout('w', [0, 4, 'k'], [9, 3, 'K'], [8, 4, 'C']); // 炮与将同线，中间无炮架
    const pt = from(p, 8, 4).map(B.moveTo).map(B.rowOf);
    ok([7, 6, 5, 4, 3, 2, 1].every(r => pt.includes(r)), '沿纵线可走 7 格');
    ok(!pt.includes(0), '无炮架时不能吃将');
    eq(from(p, 8, 4).length, 16, '炮共 7 + 4 + 4 + 1 个落点');
    // 炮若离开中路，红帅将与黑将照面，因此只能沿中路移动
    const x = layout('w', [0, 4, 'k'], [9, 4, 'K'], [8, 4, 'C']);
    eq(from(x, 8, 4).length, 7, '只能沿中路移动');
    const q = layout('b', [0, 4, 'k'], [9, 4, 'K'], [8, 4, 'C']);
    ok(!q.inCheck(), '无炮架不构成将军');
    const r = layout('b', [0, 4, 'k'], [9, 4, 'K'], [8, 4, 'C'], [4, 4, 'p']); // 黑卒作炮架
    ok(r.inCheck(), '隔一个炮架构成将军');
    const s = layout('b', [0, 4, 'k'], [9, 4, 'K'], [8, 4, 'C'], [4, 4, 'p'], [3, 4, 'p']); // 两个炮架
    ok(!s.inCheck(), '隔两个子不构成将军');
    ok(!layout('b', [0, 4, 'k'], [9, 4, 'K'], [8, 4, 'R'], [4, 4, 'p']).inCheck(), '车被中间的子挡住');
  });
  test('将帅不能照面', () => {
    const p = layout('w', [0, 4, 'k'], [9, 3, 'K']); // 帅平到中路即照面
    ok(!hasMove(p, mv(9, 3, 9, 4)), '照面的着法不合法');
    const q = layout('b', [0, 3, 'k'], [9, 4, 'K']);
    ok(!hasMove(q, mv(0, 3, 0, 4)), '黑方同理');
    const r = layout('w', [0, 4, 'k'], [9, 3, 'K'], [5, 4, 'P']); // 中间有兵则不照面
    ok(hasMove(r, mv(9, 3, 9, 4)), '有子相隔时可以走到同一路');
  });
  test('被将军时必须应将，不能送将', () => {
    // 黑将 (0,4) 被红车 (4,4) 沿中路将军，双士在角：只能撑士垫将
    const p = layout('b', [0, 4, 'k'], [0, 3, 'a'], [0, 5, 'a'], [4, 4, 'R'], [9, 4, 'K']);
    ok(p.inCheck(), '黑方被将军');
    ok(!hasMove(p, mv(0, 4, 1, 4)), '沿车线躲避无效');
    ok(hasMove(p, mv(0, 3, 1, 4)) && hasMove(p, mv(0, 5, 1, 4)), '可以撑士');
    eq(p.legalMoves().length, 2, '只有两个应将着法');
  });
  test('绝杀与困毙都判负', () => {
    // 黑将 (0,4) 被红车 (0,0) 沿底线将军：中士被炮牵住不能垫将，两翼被车控制
    const m1 = layout('b', [0, 0, 'R'], [0, 4, 'k'], [1, 4, 'a'], [3, 4, 'p'], [5, 4, 'C'], [9, 4, 'K']);
    eq(m1.legalMoves().length, 0, '绝杀');
    ok(m1.inCheck() && m1.isOver(), '处于被将军且无子可走');
    // 困毙：黑将 (0,3)，(0,4) 与帅照面，(1,3) 被马控制，本身未被将军
    const m2 = layout('b', [0, 3, 'k'], [2, 1, 'H'], [9, 4, 'K']);
    eq(m2.legalMoves().length, 0, '困毙');
    ok(!m2.inCheck() && m2.isOver(), '未被将军但无子可走');
  });
  test('FEN 容错：e/h 字母、行棋方标记、非法局面', () => {
    const a = B.parseFEN('rheakaehr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RHEAKAEHR w').sq;
    const b = B.parseFEN(B.INITIAL_FEN).sq;
    ok(a.every((v, i) => v === b[i]), 'e/h 写法应等价');
    eq(B.parseFEN('3k5/9/9/9/9/9/9/9/9/4K4 b').side, B.BLACK, 'b 表示黑方行棋');
    eq(B.parseFEN('3k5/9/9/9/9/9/9/9/9/4K4 r').side, B.RED, 'r 表示红方行棋');
    const bad = f => { try { B.parseFEN(f); return false; } catch (e) { return true; } };
    ok(bad('4k4/9/9/9/9/9/9/9/9'), '行数不足');
    ok(bad('4k4/9/9/9/9/9/9/9/9/4K4/9'), '行数过多');
    ok(bad('4k4/9/9/9/9/9/9/9/9/43K'), '列数错误');
    ok(bad('4k4/9/9/9/9/9/9/9/9/9'), '缺少帅');
    ok(bad('4k4/9/9/9/9/9/9/9/9/K8'), '帅不在九宫');
    ok(bad('4k4/9/9/9/9/9/9/9/9/4K4'), '将帅照面');
    ok(!bad('4k4/9/9/9/9/9/4P4/9/9/4K4'), '中间有子则不算照面');
    ok(bad('4k4/9/9/9/9/9/9/9/9/4Kx'), '非法字符');
    ok(bad('4k4/9/9/9/9/9/9/9/9/3AAK4'), '仕过多');
    ok(!bad(layout('w', [0, 3, 'k'], [9, 4, 'K']).toFEN()), '坐标摆局生成的 FEN 可用');
    ok(!bad('3k5/9/9/9/9/9/9/9/9/4K4 w'), '省略后半段也可以');
  });
  test('着法往返后哈希与棋盘一致', () => {
    const st = B.parseFEN(B.INITIAL_FEN);
    const key0 = st.key, lock0 = st.lock, copy = Int8Array.from(st.sq);
    const seq = [mv(7, 7, 7, 4), mv(7, 1, 7, 4), mv(9, 7, 7, 6), mv(0, 1, 2, 2), mv(9, 0, 7, 2), mv(0, 7, 2, 6), mv(7, 6, 7, 0), mv(0, 0, 1, 0)];
    const undo = [];
    for (const m of seq) undo.push([m, B.makeMove(st, m)]);
    for (let i = undo.length - 1; i >= 0; i--) B.unmakeMove(st, undo[i][0], undo[i][1]);
    eq(st.key, key0, 'key');
    eq(st.lock, lock0, 'lock');
    ok(st.sq.every((v, i) => v === copy[i]), '棋盘还原');
    B.hashAll(st);
    eq(st.key, key0, 'hashAll 一致');
  });
}

/* ------------------------------------------------------------------ 记谱 */
if (want('notation')) {
  section('记谱：中文纵线记谱');
  test('初始局面常见着法（生成与解析互逆）', () => {
    const p = B.Position.initial(), s = p.st.sq;
    const cases = [
      [mv(7, 7, 7, 4), '炮二平五'], [mv(7, 1, 7, 4), '炮八平五'],
      [mv(9, 7, 7, 6), '马二进三'], [mv(9, 1, 7, 2), '马八进七'], [mv(9, 7, 7, 8), '马二进一'], [mv(9, 1, 7, 0), '马八进九'],
      [mv(6, 0, 5, 0), '兵九进一'], [mv(6, 4, 5, 4), '兵五进一'],
      [mv(9, 0, 8, 0), '车九进一'], [mv(9, 0, 7, 0), '车九进二'], [mv(9, 8, 7, 8), '车一进二'],
      [mv(9, 2, 7, 0), '相七进九'], [mv(9, 2, 7, 4), '相七进五'], [mv(9, 6, 7, 4), '相三进五'],
      [mv(9, 3, 8, 4), '仕六进五'], [mv(9, 5, 8, 4), '仕四进五'], [mv(9, 4, 8, 4), '帅五进一'],
      [mv(7, 7, 7, 2), '炮二平七'], [mv(7, 7, 4, 7), '炮二进三'], [mv(7, 1, 3, 1), '炮八进四']
    ];
    for (const [m, text] of cases) {
      ok(p.isLegal(m), '着法应合法 ' + text);
      eq(N.moveToChinese(s, B.RED, m), text);
      eq(N.parseMove(p, text), m, '解析 ' + text);
    }
    // 双帅同在四路、中间有兵相隔时，帅可以平六、平四（初始局面这两个位置被仕占住）
    const king = layout('w', [0, 4, 'k'], [5, 4, 'P'], [9, 4, 'K']);
    ok(hasMove(king, mv(9, 4, 9, 3)) && hasMove(king, mv(9, 4, 9, 5)), '帅可以平六、平四');
    eq(N.moveToChinese(king.st.sq, B.RED, mv(9, 4, 9, 3)), '帅五平六');
    eq(N.parseMove(king, '帅五平六'), mv(9, 4, 9, 3));
    eq(N.moveToChinese(king.st.sq, B.RED, mv(9, 4, 9, 5)), '帅五平四');
    eq(N.parseMove(king, '帅五平四'), mv(9, 4, 9, 5));
    // 初始局面全部 44 种着法的记谱互不相同，且都能解析回来
    const all = p.legalMoves();
    const texts = all.map(m => N.moveToChinese(s, B.RED, m));
    eq(new Set(texts).size, all.length, '记谱应无歧义');
    for (let i = 0; i < all.length; i++) eq(N.parseMove(p, texts[i]), all[i], '解析 ' + texts[i]);
  });
  test('黑方用阿拉伯数字、从黑方视角编号', () => {
    const king = layout('b', [0, 4, 'k'], [9, 3, 'K']);
    const advisors = layout('b', [0, 4, 'k'], [0, 3, 'a'], [0, 5, 'a'], [9, 3, 'K']);
    const elephant = layout('b', [0, 4, 'k'], [2, 4, 'b'], [9, 3, 'K']);
    const horse = layout('b', [0, 4, 'k'], [3, 4, 'h'], [9, 3, 'K']);
    const rook = layout('b', [0, 4, 'k'], [0, 0, 'r'], [9, 3, 'K']);
    const cases = [
      [king, mv(0, 4, 1, 4), '将5进1'], [king, mv(0, 4, 0, 5), '将5平6'],
      [advisors, mv(0, 3, 1, 4), '士4进5'], [advisors, mv(0, 5, 1, 4), '士6进5'],
      [elephant, mv(2, 4, 4, 2), '象5进3'], [elephant, mv(2, 4, 0, 2), '象5退3'], [elephant, mv(2, 4, 4, 6), '象5进7'],
      [horse, mv(3, 4, 5, 5), '马5进6'], [horse, mv(3, 4, 5, 3), '马5进4'], [horse, mv(3, 4, 1, 3), '马5退4'],
      [rook, mv(0, 0, 2, 0), '车1进2']
    ];
    for (const [pos, m, text] of cases) {
      ok(pos.isLegal(m), '着法应合法 ' + text);
      eq(N.moveToChinese(pos.st.sq, B.BLACK, m), text);
      eq(N.parseMove(pos, text), m, '解析 ' + text);
    }
  });
  test('同一纵线两个同类子用前/后区分', () => {
    const red = layout('w', [0, 3, 'k'], [0, 4, 'a'], [1, 4, 'R'], [5, 4, 'R'], [9, 4, 'K']); // 红车 (1,4) 在前
    const rs = red.st.sq;
    eq(N.moveToChinese(rs, B.RED, mv(1, 4, 1, 3)), '前车平六');
    eq(N.moveToChinese(rs, B.RED, mv(5, 4, 5, 5)), '后车平四');
    eq(N.moveToChinese(rs, B.RED, mv(1, 4, 4, 4)), '前车退三');
    eq(N.parseMove(red, '前车平六'), mv(1, 4, 1, 3));
    eq(N.parseMove(red, '后车平四'), mv(5, 4, 5, 5));
    const black = layout('b', [0, 4, 'k'], [5, 4, 'r'], [7, 4, 'r'], [9, 3, 'K']); // 黑车 (7,4) 在前（黑方“前”是行号大）
    eq(N.moveToChinese(black.st.sq, B.BLACK, mv(7, 4, 7, 3)), '前车平4');
    eq(N.moveToChinese(black.st.sq, B.BLACK, mv(5, 4, 5, 5)), '后车平6');
    eq(N.parseMove(black, '前车平4'), mv(7, 4, 7, 3));
    eq(N.parseMove(black, '后车平6'), mv(5, 4, 5, 5));
  });
  test('三个及以上兵同线', () => {
    const red = layout('w', [0, 3, 'k'], [2, 4, 'P'], [3, 4, 'P'], [4, 4, 'P'], [9, 4, 'K']);
    const rs = red.st.sq;
    eq(N.moveToChinese(rs, B.RED, mv(2, 4, 1, 4)), '前兵进一');
    eq(N.moveToChinese(rs, B.RED, mv(3, 4, 3, 3)), '中兵平六');
    eq(N.moveToChinese(rs, B.RED, mv(4, 4, 4, 5)), '后兵平四');
    eq(N.parseMove(red, '前兵进一'), mv(2, 4, 1, 4));
    eq(N.parseMove(red, '中兵平六'), mv(3, 4, 3, 3));
    eq(N.parseMove(red, '二兵平六'), mv(3, 4, 3, 3), '二兵 写法');
    eq(N.parseMove(red, '后兵平四'), mv(4, 4, 4, 5));
    const black = layout('b', [0, 4, 'k'], [5, 4, 'p'], [6, 4, 'p'], [7, 4, 'p'], [9, 3, 'K']); // (7,4) 在前、(6,4) 居中
    eq(N.moveToChinese(black.st.sq, B.BLACK, mv(6, 4, 6, 3)), '中卒平4');
    eq(N.parseMove(black, '2卒平4'), mv(6, 4, 6, 3), '2卒 写法');
    eq(N.parseMove(black, '前卒进1'), mv(7, 4, 8, 4));
    // 五个兵同在七路，均已过河
    const five = layout('w', [0, 4, 'k'], [0, 2, 'P'], [1, 2, 'P'], [2, 2, 'P'], [3, 2, 'P'], [4, 2, 'P'], [9, 3, 'K']);
    const fs = five.st.sq;
    eq(N.moveToChinese(fs, B.RED, mv(0, 2, 0, 3)), '前兵平六');
    eq(N.moveToChinese(fs, B.RED, mv(0, 2, 0, 1)), '前兵平八');
    eq(N.moveToChinese(fs, B.RED, mv(1, 2, 1, 3)), '二兵平六');
    eq(N.moveToChinese(fs, B.RED, mv(2, 2, 2, 3)), '三兵平六');
    eq(N.moveToChinese(fs, B.RED, mv(3, 2, 3, 3)), '四兵平六');
    eq(N.moveToChinese(fs, B.RED, mv(4, 2, 4, 3)), '后兵平六');
    eq(N.moveToChinese(fs, B.RED, mv(4, 2, 4, 1)), '后兵平八');
    for (const t of ['前兵平六', '前兵平八', '二兵平六', '三兵平六', '四兵平六', '后兵平六', '后兵平八']) ok(N.parseMove(five, t) >= 0, t);
  });
  test('同线两个仕/相同样用前/后', () => {
    const a = layout('w', [0, 4, 'k'], [7, 5, 'A'], [9, 5, 'A'], [9, 3, 'K']); // (7,5) 前、(9,5) 后
    eq(N.moveToChinese(a.st.sq, B.RED, mv(7, 5, 8, 4)), '前仕退五');
    eq(N.moveToChinese(a.st.sq, B.RED, mv(9, 5, 8, 4)), '后仕进五');
    const e = layout('w', [0, 4, 'k'], [5, 6, 'B'], [9, 6, 'B'], [9, 3, 'K']); // (5,6) 前、(9,6) 后
    eq(N.moveToChinese(e.st.sq, B.RED, mv(5, 6, 7, 4)), '前相退五');
    eq(N.moveToChinese(e.st.sq, B.RED, mv(9, 6, 7, 4)), '后相进五');
  });
  test('兼容繁体、全角、红方阿拉伯数字、黑方汉字数字、ICCS', () => {
    const p = B.Position.initial();
    for (const t of ['炮二平五', '砲二平五', '炮２平５', '炮2平5', 'h2e2', 'H2-E2', 'h2-e2']) eq(N.parseMove(p, t), mv(7, 7, 7, 4), t);
    const q = p.apply(mv(7, 7, 7, 4));
    for (const t of ['马8进7', '馬8進7', '馬八進七', 'h9g7', 'H9-G7']) eq(N.parseMove(q, t), mv(0, 7, 2, 6), t);
    eq(N.parseMove(q, '马2进3'), mv(0, 1, 2, 2));
    eq(N.parseMove(q, 'b9c7'), mv(0, 1, 2, 2), 'ICCS b9c7 即 马2进3');
    eq(N.parseMove(q, '炮2平5'), mv(2, 1, 2, 4));
    eq(N.parseMove(q, '炮２平５'), mv(2, 1, 2, 4));
    eq(N.parseMove(q, '炮8平5'), mv(2, 7, 2, 4));
    eq(N.parseMove(q, '走炮二平五'), -1, '夹带多余文字');
    eq(N.parseMove(q, '马8进9'), mv(0, 7, 2, 8));
  });
  test('ICCS 与中文互相转换', () => {
    eq(N.moveToICCS(mv(7, 7, 7, 4)), 'h2e2');
    eq(N.moveToICCS(mv(0, 1, 2, 2)), 'b9c7');
    eq(N.moveToICCS(mv(0, 0, 0, 1)), 'a9b9');
    eq(N.moveToICCS(mv(9, 4, 8, 4)), 'e0e1');
    eq(N.iccsToMove('h2e2'), mv(7, 7, 7, 4));
  });
}

/* ------------------------------------------------------------------ 引擎 */
if (want('engine')) {
  section('引擎：评估与搜索');
  test('评估函数对称且初始局面接近均势', () => {
    const e0 = E.evaluate(B.parseFEN(B.INITIAL_FEN));
    ok(Math.abs(e0) < 60, '初始局面分值 ' + e0);
    ok(E.evaluate(layout('w', [0, 3, 'k'], [9, 4, 'K'], [9, 0, 'R']).st) > 800, '多车应大优');
    // 双方子力完全对称的局面
    const redToMove = E.evaluate(layout('w', [0, 4, 'k'], [3, 4, 'p'], [6, 4, 'P'], [9, 4, 'K']).st);
    const blackToMove = E.evaluate(layout('b', [0, 4, 'k'], [3, 4, 'p'], [6, 4, 'P'], [9, 4, 'K']).st);
    ok(redToMove > 0 && blackToMove < 0 && redToMove === -blackToMove, '同一局面分值只随行棋方取反');
  });
  test('一步杀：铁门栓', () => {
    const p = layout('w', [0, 4, 'k'], [0, 5, 'a'], [1, 3, 'R'], [1, 4, 'a'], [2, 0, 'R'], [3, 4, 'p'], [5, 4, 'C'], [9, 4, 'K']);
    const res = searchPos(p, { multiPv: 3, depth: 4, timeMs: 3000 });
    eq(res.lines[0].move, mv(2, 0, 0, 0), '车九进二');
    eq(res.lines[0].score, U.MATE - 1);
    eq(res.lines[0].pv.length, 1, '杀棋变例长度');
    ok(res.lines.slice(1).every(l => !U.isMateScore(l.score)), '其余着法不能立刻入局');
  });
  test('一步杀：重炮', () => {
    const p = layout('w', [0, 3, 'a'], [0, 4, 'k'], [0, 5, 'a'], [2, 4, 'C'], [5, 1, 'C'], [9, 4, 'K']);
    const res = searchPos(p, { depth: 4, timeMs: 3000 });
    eq(res.lines[0].move, mv(5, 1, 5, 4), '炮八平五');
    eq(res.lines[0].score, U.MATE - 1);
  });
  test('一步杀：马后炮', () => {
    const p = layout('w', [0, 3, 'a'], [0, 4, 'k'], [0, 8, 'C'], [2, 7, 'H'], [9, 3, 'K']);
    const res = searchPos(p, { depth: 4, timeMs: 3000 });
    eq(res.lines[0].move, mv(2, 7, 0, 6), '马二进三');
    eq(res.lines[0].score, U.MATE - 1);
  });
  test('一步杀：白脸将（对面笑）', () => {
    // 黑将 (0,3)：(0,4) 与红帅照面不可去，(1,3) 被车控制
    const p = layout('w', [0, 3, 'k'], [5, 0, 'R'], [9, 4, 'K']);
    const res = searchPos(p, { depth: 4, timeMs: 3000 });
    eq(res.lines[0].move, mv(5, 0, 5, 3), '车九平六');
    eq(res.lines[0].score, U.MATE - 1);
  });
  test('被绝杀/困毙的局面没有候选着法', () => {
    const res = searchPos(layout('b', [0, 0, 'R'], [0, 4, 'k'], [1, 4, 'a'], [3, 4, 'p'], [5, 4, 'C'], [9, 4, 'K']), {});
    eq(res.lines.length, 0);
    ok(res.mate && res.inCheck, '应报告绝杀');
    const stale = searchPos(layout('b', [0, 3, 'k'], [2, 1, 'H'], [9, 4, 'K']), {});
    eq(stale.lines.length, 0);
    ok(stale.mate && !stale.inCheck, '应报告困毙');
  });
  test('MultiPV 返回互不重复、按分数降序的候选，变例全程合法', () => {
    for (const n of [1, 2, 3, 5]) {
      const res = searchPos(B.Position.initial(), { multiPv: n, timeMs: 600 });
      eq(res.lines.length, n, '候选数 ' + n);
      eq(new Set(res.lines.map(l => l.move)).size, n, '着法不重复');
      for (let i = 1; i < res.lines.length; i++) ok(res.lines[i - 1].score >= res.lines[i].score, '应降序');
      for (const l of res.lines) {
        eq(l.pv[0], l.move, 'PV 首着');
        let p = B.Position.initial();
        for (const m of l.pv) {
          ok(p.isLegal(m), `PV 着法应合法 ${U.fmtScore(l.score)}`);
          p = p.apply(m);
        }
      }
    }
    // 多种局面，反复检查变例合法性
    const positions = [
      layout('w', [0, 3, 'a'], [0, 4, 'k'], [0, 5, 'a'], [2, 4, 'C'], [5, 1, 'C'], [9, 4, 'K']),
      layout('w', [0, 4, 'k'], [0, 5, 'a'], [1, 3, 'R'], [1, 4, 'a'], [2, 0, 'R'], [3, 4, 'p'], [5, 4, 'C'], [9, 4, 'K']),
      layout('w', [0, 3, 'a'], [0, 4, 'k'], [0, 7, 'h'], [2, 4, 'b'], [3, 2, 'r'], [9, 3, 'K'], [9, 5, 'B']),
      layout('w', [0, 3, 'k'], [9, 4, 'K']),
      layout('b', [0, 3, 'k'], [0, 4, 'a'], [5, 4, 'r'], [6, 4, 'p'], [7, 4, 'P'], [9, 0, 'R'], [9, 1, 'C'], [9, 4, 'K'])
    ];
    for (const pos of positions) {
      const res = searchPos(pos, { multiPv: 4, depth: 6, timeMs: 3000 });
      for (const l of res.lines) {
        let p = pos;
        for (const m of l.pv) {
          ok(p.isLegal(m), '变例着法应合法 ' + pos.toFEN());
          p = p.apply(m);
        }
      }
    }
  });
  test('候选着法按“对走棋方有利”排序：黑方走棋时也是最好的排第一', () => {
    const pos = layout('b', [0, 3, 'k'], [0, 4, 'a'], [5, 4, 'r'], [6, 4, 'p'], [7, 4, 'P'], [9, 0, 'R'], [9, 4, 'K']);
    const res = searchPos(pos, { multiPv: 3, timeMs: 800 });
    eq(res.lines.length, 3, '候选数');
    // 输出分值是红方视角：对黑方越有利越靠前，所以分值应当是递增的
    for (let i = 1; i < res.lines.length; i++) {
      ok(res.lines[i - 1].score <= res.lines[i].score, `第 ${i} 与第 ${i + 1} 条：黑方视角应递减（红方视角递增）`);
    }
    // 首选着法也应当是黑方真正最好的那一着（用更长时间复核）
    const slow = searchPos(pos, { multiPv: 1, timeMs: 2500 });
    eq(res.lines[0].move, slow.lines[0].move, '首选着法应与单线深入搜索一致');
  });
  test('初始局面首选着法合理', () => {
    const res = searchPos(B.Position.initial(), { multiPv: 5, timeMs: 1500 });
    const s = B.parseFEN(B.INITIAL_FEN).sq;
    console.log('       ' + res.lines.map(l => `${N.moveToChinese(s, B.RED, l.move)} ${U.fmtScore(l.score)}(d${l.depth})`).join('  '));
    console.log(`       深度 ${res.depth}  节点 ${U.fmtNum(res.nodes)}  用时 ${res.elapsed}ms  ${U.fmtNum(Math.round(res.nodes / res.elapsed * 1000))} 节点/秒`);
    ok(Math.abs(res.lines[0].score) < 120, '初始局面应接近均势');
    ok(res.depth >= 7, '1.5 秒内应至少算到第 7 层，实际 ' + res.depth);
    const names = res.lines.map(l => N.moveToChinese(s, B.RED, l.move));
    ok(names.some(n => /炮[二八]平五|马[二八]进[三七]|兵[七三]进一|炮[二八]进[四七]|马[二八]进[一九]/.test(n)), '应出现常见开局着法：' + names.join(' '));
  });
  test('多子残局的杀棋距离与全宽证明一致', () => {
    // 期望值由 test/matefind.js 的全宽搜索给出
    const cases = [
      ['铁门栓', layout('w', [0, 4, 'k'], [0, 5, 'a'], [1, 3, 'R'], [1, 4, 'a'], [2, 0, 'R'], [3, 4, 'p'], [5, 4, 'C'], [9, 4, 'K']), 1],
      ['白脸将', layout('w', [0, 3, 'k'], [5, 0, 'R'], [9, 4, 'K']), 1],
      ['双车', layout('w', [0, 3, 'k'], [0, 4, 'a'], [3, 0, 'R'], [3, 6, 'R'], [9, 4, 'K']), 3],
      ['单车', layout('w', [0, 3, 'a'], [0, 4, 'k'], [9, 3, 'K'], [9, 5, 'R']), 5]
    ];
    for (const [name, pos, plies] of cases) {
      eq(mateDistance(pos.st, 5), plies, '证明器 ' + name);
      const res = searchPos(pos, { depth: 8, timeMs: 8000 });
      ok(U.isMateScore(res.lines[0].score), '引擎应报杀 ' + name);
      eq(U.MATE - Math.abs(res.lines[0].score), plies, '引擎杀棋距离 ' + name);
      eq(U.mateSteps(res.lines[0].score), (plies + 1) / 2, '折算回合数');
      eq(res.lines[0].pv.length, plies, '杀棋变例长度 ' + name);
    }
  });
  test('混乱局面下静态搜索不越界（回归）', () => {
    // 静态搜索在被将军时会搜全部应将着法；曾因没有层数上限，递归越过缓冲区末尾而崩溃
    const pos = B.Position.fromFEN('2b1kabr1/r3P4/7c1/p1pn1c2p/6p2/2P6/P1N3P1P/4C4/9/R1BAKABNR b - - 0 1');
    const res = searchPos(pos, { multiPv: 4, depth: 4, timeMs: 20000 });
    ok(res.lines.length > 0, '应正常返回候选着法');
    for (const l of res.lines) ok(pos.isLegal(l.pv[0]), '候选首着应合法');
  });
  test('固定深度搜索结果可复现', () => {
    const opts = { multiPv: 3, depth: 7, timeMs: 20000 };
    const snap = () => searchPos(B.Position.initial(), opts).lines.map(l => l.move + ':' + l.score).join('|');
    eq(snap(), snap());
  });
  test('重复局面按和棋处理', () => {
    // 红车可以在底线与二路之间来回将军，但黑将始终有 (1,4) 或两翼可逃
    const pos = layout('w', [0, 4, 'k'], [6, 4, 'P'], [9, 0, 'R'], [9, 4, 'K']);
    const truth = mateDistance(pos.st, 5);
    const res = searchPos(pos, { multiPv: 3, depth: 8, timeMs: 4000 });
    const got = U.isMateScore(res.lines[0].score) ? U.MATE - Math.abs(res.lines[0].score) : 0;
    console.log(`       引擎 ${got || '未报杀'} 步  暴力证明 ${truth || '>5'} 步`);
    eq(got, truth, '与全宽证明一致');
    if (!truth) ok(res.lines.every(l => !U.isMateScore(l.score)), '长将不应被算成杀棋');
  });
}

console.log(`\n通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
