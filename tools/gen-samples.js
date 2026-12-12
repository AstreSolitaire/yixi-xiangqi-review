'use strict';
/* 生成 app/js/samples.js（示例棋谱）。运行：npm run samples
 *
 * 嵌入示例里的每一步都经过程序校验：
 *  - 布局示例按规则解析，并核对着数与开局识别结果；
 *  - 杀法局面同时用引擎和穷举证明确认“红先 N 步杀”，正解是否唯一由穷举给出；
 *  - 演示对局由引擎自己走出来（按设定概率改走第二、三候选着法，以便制造失误），导出后再解析一遍核对。
 */
const fs = require('fs');
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'app', 'js', f));
['util.js', 'board.js', 'notation.js', 'eval.js', 'search.js', 'record.js', 'analysis.js'].forEach(load);

const XQ = globalThis.XQ;
const B = XQ.board, N = XQ.notation, U = XQ.util, S = XQ.search, R = XQ.record, A = XQ.Analysis;

let failed = 0;
function fail(msg) {
  failed++;
  console.error('  ✗ ' + msg);
}
function check(cond, msg) {
  if (cond) console.log('  ✓ ' + msg);
  else fail(msg);
}

/* 用坐标摆局：layout('w', [0,4,'k'], [9,4,'K'], [8,0,'R'])。小写黑子，大写红子。 */
function layout(turn, ...pieces) {
  const g = Array.from({ length: 10 }, () => new Array(9).fill(''));
  for (const [r, c, ch] of pieces) {
    if (g[r][c]) throw new Error('同一格放了两个子 ' + r + ',' + c);
    g[r][c] = ch;
  }
  return B.Position.fromFEN(g.map(row => row.map(ch => ch || '1').join('')).join('/') + ' ' + turn + ' - - 0 1');
}

function search(state, opts) {
  S.start(Object.assign({ state, multiPv: 1, timeMs: 800, depth: 64 }, opts));
  let guard = 0;
  while (S.step() !== 'done') if (++guard > 5e6) throw new Error('搜索未能在合理步数内结束');
  return S.getResult();
}

/* ---------------------------------------------------------------- 穷举证明（只用于很短的杀棋，作为引擎之外的第二重确认） */
// 行棋方能否在 limit 步内强制绝杀或困毙（limit 为奇数，指行棋方的步数×2−1 个半着）
function canMate(st, limit) {
  if (limit < 1) return false;
  for (const m of B.legalMoves(st)) {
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
function mateDistance(st, maxSteps) {
  for (let n = 1; n <= maxSteps; n++) if (canMate(st, 2 * n - 1)) return n;
  return 0;
}
// 恰好在 steps 步内成杀的首着
function matingMoves(st, steps) {
  const out = [];
  for (const m of B.legalMoves(st)) {
    const cap = B.makeMove(st, m);
    const replies = B.legalMoves(st);
    let ok = replies.length === 0 ? steps === 1 : false;
    if (!ok && steps > 1) {
      ok = true;
      for (const d of replies) {
        const c2 = B.makeMove(st, d);
        const win = canMate(st, 2 * (steps - 1) - 1);
        B.unmakeMove(st, d, c2);
        if (!win) {
          ok = false;
          break;
        }
      }
    }
    B.unmakeMove(st, m, cap);
    if (ok) out.push(m);
  }
  return out;
}

const pvText = (pos, pv) => {
  const out = [];
  let p = pos;
  for (const m of pv) {
    if (!p.isLegal(m)) break;
    out.push(N.moveToChinese(p.st.sq, p.side, m));
    p = p.apply(m);
  }
  return out.join(' ');
};

function mulberry32(seed) {
  return function () {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------------------------------------------------------- 杀法局面 */
function verifyMate(name, pos, steps) {
  console.log(`\n[${name}] ${pos.toFEN()}`);
  const res = search(pos.st, { multiPv: 4, timeMs: 2500, depth: 14 });
  const top = res.lines[0];
  if (!top || !U.isMateScore(top.score) || top.score <= 0) return fail(`引擎没有找到红方的连杀（最佳：${top ? U.fmtScore(top.score) : '无'}）`);
  const found = U.mateSteps(top.score);
  check(found === steps, `引擎：${found} 步杀（期望 ${steps}）　${pvText(pos, top.pv)}`);
  const exact = mateDistance(pos.st, steps) === steps;
  check(exact, exact ? `穷举确认：恰好 ${steps} 步杀` : `穷举结果：${mateDistance(pos.st, steps) || steps + ' 步以内'} 步杀，与期望不符`);
  const solutions = exact ? matingMoves(pos.st, steps).map(m => N.moveToChinese(pos.st.sq, 1, m)) : [];
  console.log(`    ${steps} 步杀的首着共 ${solutions.length} 种：${solutions.join('、')}`);
  return { ok: exact && found === steps, solutions };
}

/* ---------------------------------------------------------------- 演示对局 */
/* 走一盘演示对局：双方都从引擎的候选里挑着走，但按概率“走差一点”，模拟业余棋手。
 *  - 开局 openingPlies 着双方都走最佳，保证布局正常；
 *  - slackRate：改走第 2~4 候选（损失不超过 maxLoss），制造小起伏；
 *  - weakRate：改走第 5~8 候选（看着正常、但明显偏差），制造真正的失误。
 *  任何一方都不会走出被对方连杀的着法。 */
function playOut(seed, opts) {
  const rnd = mulberry32(seed);
  const game = new R.Game({ headers: opts.headers || {} });
  const history = [];
  let pos = game.position;
  if (opts.prefix) {
    // 先按给定的开局走一段，保证布局正常
    const opening = R.parseGameText(opts.prefix);
    if (opening.warnings.length || !opening.game.length) throw new Error('演示对局的开局前缀无法解析：' + (opening.warnings[0] || '空'));
    for (const rec of opening.game.moves) {
      history.push([pos.key, pos.lock]);
      game.play(rec.move);
    }
    pos = game.position;
  }
  for (let ply = 0; ply < opts.maxPly && !pos.isOver(); ply++) {
    const res = search(pos.st, { multiPv: 8, timeMs: opts.timeMs, history });
    if (!res.lines.length) break;
    const side = pos.side, tier = side > 0 ? 'Red' : 'Black';
    const top = res.lines[0];
    const losing = l => U.isMateScore(l.score) && l.score * side < 0;
    const loss = l => (top.score - l.score) * side;
    let pick = top;
    const r = rnd();
    if (ply >= opts.openingPlies && !(U.isMateScore(top.score) && top.score > 0)) {
      const weak = res.lines.slice(4, 8).filter(l => !losing(l) && loss(l) < opts.maxWeak);
      const mid = res.lines.slice(1, 4).filter(l => !losing(l) && loss(l) < opts.maxLoss);
      if (r < opts['weak' + tier] && weak.length) pick = weak[Math.floor(rnd() * weak.length)];
      else if (r < opts['weak' + tier] + opts['slack' + tier] && mid.length) pick = mid[Math.floor(rnd() * mid.length)];
    }
    game.play(pick.move);
    history.push([pos.key, pos.lock]);
    pos = game.position;
  }
  return game;
}

function analyzeGame(game, timeMs) {
  const points = [];
  const history = [];
  for (let i = 0; i <= game.length; i++) {
    const pos = game.positions[i];
    const res = search(pos.st, { multiPv: 3, timeMs, history });
    points.push({ depth: res.depth, nodes: res.nodes, mate: res.mate, lines: res.lines });
    history.push([pos.key, pos.lock]);
  }
  return A.summarize(game, points, { multiPv: 3, timeMs });
}

function gameSummary(game) {
  const status = game.statusAt(game.length);
  const a = analyzeGame(game, 300);
  const list = side => Object.entries(a.stats[side].counts).filter(([t, n]) => n && A.BAD_TYPES.indexOf(t) >= 0 || n && t === 'brilliant');
  const text = side => list(side).map(([t, n]) => A.TYPES[t] + n).join(' ');
  const has = (side, types) => types.some(t => a.stats[side].counts[t] > 0);
  const loser = status.winner === 'red' ? 'black' : status.winner === 'black' ? 'red' : null;
  return {
    plies: game.length,
    winner: status.winner,
    mate: status.over && status.reason === 'checkmate',
    opening: game.openingName() || '—',
    acc: { red: a.stats.red.accuracy, black: a.stats.black.accuracy },
    red: text('red'),
    black: text('black'),
    has: (side, types) => has(side, types),
    loses: loser ? ['mistake', 'blunder', 'losing'].reduce((n, t) => n + a.stats[loser].counts[t], 0) : 0, // 负方的明显失误数
    final: U.fmtScore(a.evals[a.evals.length - 1])
  };
}

/* ---------------------------------------------------------------- 主流程 */
const samples = [];

// 1. 布局示例
console.log('[布局示例]');
const OPENING_TEXT = '[Game "Chinese Chess"]\n[Event "布局示例"]\n[Red "红方"]\n[Black "黑方"]\n[Result "*"]\n\n' +
  ' 1. 炮二平五  马8进7\n 2. 马二进三  车9平8\n 3. 车一平二  马2进3\n 4. 兵七进一  卒7进1\n' +
  ' 5. 马八进七  象3进5\n 6. 车二进六  炮8平9\n 7. 车二平三  炮9退1\n 8. 马七进六  炮9平7\n 9. 车三平四  士4进5\n';
{
  const parsed = R.parseGameText(OPENING_TEXT);
  check(parsed.warnings.length === 0, '布局示例全部着法可识别：' + (parsed.warnings[0] || '无警告'));
  check(parsed.game.length === 18, `布局示例共 ${parsed.game.length} 着（期望 18）`);
  check(parsed.game.openingName() === '中炮对屏风马', '开局识别：' + parsed.game.openingName());
  if (!parsed.warnings.length && parsed.game.length === 18) {
    samples.push({
      name: '中炮对屏风马（布局演示）', desc: '常见的布局套路，18 着。看看引擎如何评价每一步、双方各自有哪些好棋。', mark: '炮', color: '#c0392b',
      text: OPENING_TEXT
    });
  }
}

// 2. 杀法局面（均为红先）
console.log('\n[杀法局面]');
const puzzles = [
  { name: '白脸将（一步杀）', desc: '最基础的杀法：将帅不能照面，红帅封住中路，车占肋线。', mark: '帥', color: '#c0392b', steps: 1,
    pos: layout('w', [0, 3, 'k'], [0, 2, 'b'], [9, 4, 'K'], [8, 0, 'R']) },
  { name: '闷宫（一步杀）', desc: '炮借黑方的士作炮架，黑将被自家棋子堵得无路可走。', mark: '炮', color: '#c0392b', steps: 1,
    pos: layout('w', [0, 3, 'k'], [2, 3, 'a'], [1, 4, 'h'], [2, 4, 'b'], [9, 4, 'K'], [2, 5, 'H'], [5, 7, 'C']) },
  { name: '重炮（一步杀）', desc: '两门炮叠在同一路：前炮作炮架，后炮将军。', mark: '炮', color: '#c0392b', steps: 1,
    pos: layout('w', [0, 4, 'k'], [0, 3, 'a'], [0, 5, 'a'], [9, 4, 'K'], [4, 4, 'C'], [5, 7, 'C']) },
  { name: '马后炮（一步杀）', desc: '马将军，炮借马作炮架封住将门。', mark: '馬', color: '#c0392b', steps: 1,
    pos: layout('w', [0, 3, 'k'], [0, 5, 'a'], [9, 4, 'K'], [3, 2, 'H'], [1, 0, 'C']) },
  { name: '双车错（一步杀）', desc: '两车交错占据横线与底线，将门尽封。', mark: '俥', color: '#c0392b', steps: 1,
    pos: layout('w', [0, 3, 'k'], [0, 5, 'a'], [9, 5, 'K'], [8, 0, 'R'], [1, 8, 'R']) },
  { name: '铁门栓（两步杀）', desc: '车控肋线、炮封将门的经典杀法。', mark: '炮', color: '#c0392b', steps: 2,
    pos: layout('w', [0, 3, 'k'], [1, 4, 'a'], [0, 5, 'a'], [9, 4, 'K'], [6, 7, 'C'], [8, 0, 'R']) }
];
for (const p of puzzles) {
  if (!verifyMate(p.name, p.pos, p.steps).ok) continue;
  const text = ['[Game "Chinese Chess"]', `[Title "${p.name}"]`, '[Event "杀法练习"]', '[Red "红方"]', '[Black "黑方"]', '[Result "*"]',
    `[FEN "${p.pos.toFEN()}"]`, '[SetUp "1"]', '', `{红先，${p.steps === 1 ? '一步' : p.steps + ' 步'}杀。右侧引擎分析会给出正解。}`].join('\n') + '\n';
  const back = R.parseGameText(text);
  check(!back.warnings.length && back.game.startFen === p.pos.toFEN() && back.game.length === 0, `“${p.name}”棋谱文本往返一致`);
  samples.push({ name: p.name, desc: p.desc, mark: p.mark, color: p.color, text });
}

// 3. 演示对局：多试几个种子，挑一盘以绝杀结束、长度和失误分布合适的
console.log('\n[演示对局]');
const HARD = ['mistake', 'blunder', 'losing'];
const configs = [
  { title: '示例对局：双方各有失误', min: 36, max: 66, openingPlies: 2,
    prefix: '1. 炮二平五 马8进7 2. 马二进三 车9平8 3. 车一平二 马2进3 4. 兵七进一 卒7进1 5. 马八进七 象3进5 6. 车二进六 炮8平9 ' +
      '7. 车二平三 炮9退1 8. 马七进六 炮9平7 9. 车三平四 士4进5',
    weakRed: 0.12, slackRed: 0.3, weakBlack: 0.12, slackBlack: 0.3, maxLoss: 450, maxWeak: 900, maxPly: 150,
    fits: s => s.mate && s.has('red', HARD) && s.has('black', HARD) && s.acc.red <= 98 && s.acc.black <= 97,
    desc: (s, winner) => `${s.plies} 着，中炮对屏风马开局，${winner}绝杀获胜。双方都有几步疑问手，适合看局势图和“复盘要点”。` },
  { title: '示例对局：中局速胜', min: 24, max: 44, openingPlies: 2,
    prefix: '1. 炮二平五 炮8平5 2. 马二进三 马8进7 3. 车一平二 车9进1 4. 马八进七 车9平4 5. 兵七进一 卒3进1 6. 车二进四',
    weakRed: 0.02, slackRed: 0.08, weakBlack: 0.3, slackBlack: 0.3, maxLoss: 600, maxWeak: 1600, maxPly: 100,
    fits: s => s.mate && s.acc[s.winner] >= 95 && s.loses >= 2,
    desc: (s, winner) => `${s.plies} 着，顺炮开局，${winner}抓住对方中局的失误很快取胜。看看局势图上的“胜负手”出现在哪里。` }
];
for (const [ci, cfg] of configs.entries()) {
  let best = null;
  for (let seed = 1; seed <= 14 && !best; seed++) {
    const game = playOut(seed * 7919 + ci * 104729, Object.assign({ timeMs: 200 }, cfg));
    if (game.length < cfg.min || game.length > cfg.max) continue;
    const s = gameSummary(game);
    const fits = cfg.fits(s);
    console.log(`  ${fits ? '✔' : ' '} seed ${seed}: ${s.plies} 着，${s.winner || '无人'}${s.mate ? ' 绝杀' : ''}，${s.opening}，吻合度 红 ${s.acc.red}% / 黑 ${s.acc.black}%，红[${s.red}] 黑[${s.black}]，终局 ${s.final}`);
    if (process.argv.includes('--show')) console.log(R.gameToText(game, 'cn').split('\n').filter(l => /^\s*\d+\./.test(l)).join('\n'));
    if (fits) best = { game, s, seed };
  }
  if (!best) {
    fail(`没有生成符合条件的演示对局（${cfg.title}）`);
    continue;
  }
  const g = best.game;
  const winner = best.s.winner === 'red' ? '红方' : '黑方';
  Object.assign(g.headers, { title: cfg.title, event: '演示用对局', red: '红方', black: '黑方', result: best.s.winner === 'red' ? '1-0' : '0-1' });
  const text = R.gameToText(g, 'cn');
  const back = R.parseGameText(text);
  check(!back.warnings.length && back.game.iccsString() === g.iccsString(), `演示对局（${best.seed} 号，${g.length} 着）导出后重新解析，着法完全一致`);
  check(g.statusAt(g.length).reason === 'checkmate', '演示对局以绝杀结束');
  samples.push({
    name: cfg.title,
    desc: cfg.desc(best.s, winner),
    mark: best.s.winner === 'red' ? '帥' : '將', color: best.s.winner === 'red' ? '#c0392b' : '#22252b',
    text
  });
}


// 写出
if (failed) {
  console.error(`\n有 ${failed} 项校验未通过，未写入 samples.js。`);
  process.exit(1);
}
const banner = '/* 弈析 · 示例棋谱 — 由 tools/gen-samples.js 生成，请勿手改；所有着法均经程序校验。 */\n';
const body = '(function (root) {\n  const XQ = (root.XQ = root.XQ || {});\n  XQ.SAMPLES = ' + JSON.stringify(samples, null, 2).replace(/\n/g, '\n  ') + ';\n})(typeof window !== \'undefined\' ? window : globalThis);\n';
fs.writeFileSync(path.join(__dirname, '..', 'app', 'js', 'samples.js'), banner + body, 'utf8');
console.log(`\n已写入 app/js/samples.js，共 ${samples.length} 个示例。`);
