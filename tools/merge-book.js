'use strict';
/* 弈析 · 合并两份开局库
 *
 * 分批抓棋谱时，先分别构建成开局库，再用这个工具合并：
 * 同一局面下相同着法的次数相加，比例按合并后的次数重算，对局数取两者之和。
 *
 * 用法：node tools/merge-book.js --base <旧.json> --add <新.json> --out <结果.json>
 * 注意：两批棋谱不应包含同一盘对局，否则会被重复统计。
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] != null ? args[i + 1] : def;
};
const BASE = opt('base', '');
const ADD = opt('add', '');
const OUT = opt('out', 'app/data/opening-book.json');
if (!BASE || !ADD) {
  console.error('用法：node tools/merge-book.js --base 旧.json --add 新.json --out 结果.json');
  process.exit(1);
}

const load = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const a = load(BASE), b = load(ADD);
const map = new Map(); // key -> { f, n, w, g, moves: Map<iccs, {weight, games}> }

function absorb(book) {
  for (const p of book.positions || []) {
    let e = map.get(p.k);
    if (!e) {
      e = { f: p.f, names: new Map(), w: 0, g: 0, moves: new Map() };
      map.set(p.k, e);
    }
    e.w += p.w || 0;
    e.g += p.g || 0;
    if (p.n) e.names.set(p.n, (e.names.get(p.n) || 0) + (p.g || 1));
    for (const [iccs, weight, games] of p.m || []) {
      const m = e.moves.get(iccs) || { weight: 0, games: 0 };
      m.weight += weight || 0;
      m.games += games || 0;
      e.moves.set(iccs, m);
    }
  }
}
absorb(a);
absorb(b);

const positions = [];
for (const [k, e] of map) {
  const total = [...e.moves.values()].reduce((s, m) => s + m.weight, 0) || 1;
  const moves = [...e.moves.entries()]
    .sort((x, y) => y[1].weight - x[1].weight || y[1].games - x[1].games)
    .slice(0, 6)
    .map(([iccs, m]) => [iccs, m.weight, m.games, Math.round((m.weight / total) * 100)]);
  const name = [...e.names.entries()].sort((x, y) => y[1] - x[1])[0];
  positions.push({ k, f: e.f, n: name ? name[0] : '', w: e.w, g: e.g, m: moves });
}

const out = {
  version: 1,
  source: [a.source, b.source].filter(Boolean).join('；'),
  generatedAt: new Date().toISOString().slice(0, 10),
  plyLimit: Math.max(a.plyLimit || 0, b.plyLimit || 0),
  games: (a.games || 0) + (b.games || 0),
  positions
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`合并：${a.games} + ${b.games} 盘 → 局面 ${positions.length} 个，${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
console.log(`其中两批都有的局面 ${(a.positions || []).filter(p => b.positions.some(q => q.k === p.k)).length} 个`);
