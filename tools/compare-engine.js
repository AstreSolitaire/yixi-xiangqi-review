'use strict';
/* 弈析 · 内置引擎对比工具（开发用）
 *
 * 用外部强引擎（皮卡鱼）当参照，检查内置引擎给出的着法：
 *   - 首选着法是否与参照一致、前三个候选是否有交集
 *   - 内置引擎认为最好的着法，在参照引擎看来损失多少分
 * 用来定位评估/搜索的具体问题，改完再跑一次看有没有变好。
 *
 * 用法：
 *   node tools/compare-engine.js --engine <pikafish.exe> [--positions 40] [--time 500] [--depth 16]
 */
const path = require('path');
const ROOT = path.join(__dirname, '..');
['util.js', 'board.js', 'notation.js', 'eval.js', 'search.js', 'record.js', 'samples.js'].forEach(f => require(path.join(ROOT, 'app', 'js', f)));
const { EngineClient } = require(path.join(ROOT, 'lib', 'uci-engine.js'));
const XQ = globalThis.XQ;
const B = XQ.board, N = XQ.notation, S = XQ.search;
const U = XQ.util;

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] != null ? args[i + 1] : def;
};
const EXE = opt('engine', '');
const LIMIT = +opt('positions', 40);
const TIME = +opt('time', 500);
const DEPTH = +opt('depth', 16);

function builtin(st, timeMs, multiPv) {
  S.start({ state: st, multiPv: multiPv || 3, timeMs, depth: 64, history: [] });
  let guard = 0;
  while (S.step() !== 'done') if (++guard > 2e6) break;
  const r = S.getResult();
  return { lines: r.lines, depth: r.depth };
}

/* 收集一组测试局面：示例棋谱 + 开局库里的局面，覆盖开局、中局、残局 */
function collectPositions() {
  const out = [];
  for (const sample of XQ.SAMPLES) {
    let game;
    try {
      game = XQ.record.parseGameText(sample.text).game;
    } catch (e) {
      continue;
    }
    const n = game.length;
    if (!n) continue;
    const step = Math.max(1, Math.floor(n / 6));
    for (let ply = 0; ply < n; ply += step) {
      const pos = game.positionAt(ply);
      if (pos.isOver()) continue;
      out.push({ fen: B.toFEN(pos.st), label: sample.name + ' 第' + (ply + 1) + '手前', pos });
    }
  }
  const bookPath = path.join(ROOT, 'app', 'data', 'opening-book.json');
  if (require('fs').existsSync(bookPath)) {
    const book = JSON.parse(require('fs').readFileSync(bookPath, 'utf8'));
    const step = Math.max(1, Math.floor(book.positions.length / 14));
    for (let i = 0; i < book.positions.length; i += step) {
      const e = book.positions[i];
      try {
        out.push({ fen: e.f, label: '开局库：' + (e.n || '') , pos: new B.Position(B.parseFEN(e.f)) });
      } catch (err) { /* 跳过无法解析的局面 */ }
    }
  }
  // 均匀抽样，避免集中在开局
  const step = Math.max(1, Math.floor(out.length / LIMIT));
  return out.filter((p, i) => i % step === 0).slice(0, LIMIT);
}

(async () => {
  const list = collectPositions();
  const client = new EngineClient({ exe: EXE, threads: 8, hashMb: 256 });
  await client.start();
  console.log(`参照引擎：${client.name}（${DEPTH} 层）；测试局面 ${list.length} 个\n`);
  let agree1 = 0, agree3 = 0, sumLoss = 0, worst = [], decided = 0, n = 0, sumDepth = 0;
  for (const [i, item] of list.entries()) {
    const ref = await client.analyze({ fen: item.fen, multiPv: 4, depth: DEPTH, timeMs: 3000 });
    const mine = builtin(item.pos.st, TIME, 3);
    if (!ref.lines.length || !mine.lines.length) continue;
    // 已经是一边倒的局面（差 9 分以上）：怎么走都是输/赢，不纳入统计
    if (Math.abs(ref.lines[0].score) >= 900) { decided++; continue; }
    const bestRef = ref.lines[0].iccs;
    const mineTop = mine.lines[0];
    const mineIccs = N.moveToICCS(mineTop.move);
    const refIccs = ref.lines.map(l => l.iccs);
    // 内置引擎的首选在这个局面参照引擎眼里值多少分（取不到就用最差候选近似）
    const known = ref.lines.find(l => l.iccs === mineIccs);
    const mineScore = known ? known.score : Math.min(...ref.lines.map(l => l.score)) - 60;
    const loss = Math.max(0, ref.lines[0].score - mineScore);
    const hit1 = mineIccs === bestRef;
    const hit3 = refIccs.indexOf(mineIccs) >= 0;
    n++;
    sumDepth += mine.depth;
    agree1 += hit1 ? 1 : 0;
    agree3 += hit3 ? 1 : 0;
    sumLoss += loss;
    if (loss > 80) worst.push({ label: item.label, mine: mineIccs, ref: bestRef, loss });
    if (i < 12 || loss > 150) {
      console.log(`${String(i + 1).padStart(2)} ${item.label.slice(0, 22).padEnd(24)} 我:${mineIccs} 参照:${bestRef} ${hit1 ? '一致' : hit3 ? '在前三' : '不同'} 损失${Math.round(loss)}`);
    }
  }
  console.log(`\n有效局面 ${n} 个（另有 ${decided} 个已分胜负，不统计）`);
  console.log(`首选一致 ${agree1}/${n}（${Math.round((agree1 / n) * 100)}%），前三命中 ${agree3}/${n}（${Math.round((agree3 / n) * 100)}%）`);
  console.log(`首选平均损失 ${Math.round(sumLoss / n)} 厘兵；平均深度 ${(sumDepth / n).toFixed(1)}；损失超过 0.8 分的局面 ${worst.length} 个`);
  worst.sort((a, b) => b.loss - a.loss).slice(0, 8).forEach(w => console.log(`   ${w.label.slice(0, 26)} 我走 ${w.mine}，参照首选 ${w.ref}，差 ${Math.round(w.loss)}`));
  await client.quit();
  process.exit(0);
})().catch(e => {
  console.error('对比失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});
