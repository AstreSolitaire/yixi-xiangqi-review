'use strict';
/* 弈析 · 开局库构建工具
 *
 * 从 xqipu.com 的棋谱页面（HTML）提取着法，重放成局面，再按局面汇总“大家都怎么走”：
 * 每个局面记下出现过的谱着、次数（大师赛事权重更高）和开局名称。
 *
 * 用法：
 *   node tools/build-book.js --src <棋谱 HTML 目录> --out app/data/opening-book.json
 *   可选：--plies 28（统计到第几着）、--min-weight 2（低于这个权重的局面不收录）
 *   可选：--engine <pikafish.exe> --depth 14 --drop 120（用引擎剔除明显吃亏的谱着）
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
['util.js', 'board.js', 'notation.js', 'record.js'].forEach(f => require(path.join(ROOT, 'app', 'js', f)));
const XQ = globalThis.XQ;
const B = XQ.board;

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] != null ? args[i + 1] : def;
};
const SRC = opt('src', path.join(require('os').tmpdir(), 'xqipu', 'games'));
const OUT = opt('out', path.join(ROOT, 'app', 'data', 'opening-book.json'));
const PLIES = +opt('plies', 28);
const MIN_WEIGHT = +opt('min-weight', 2);
const ENGINE = opt('engine', '');
const DEPTH = +opt('depth', 14);
const DROP = +opt('drop', 120);
// 支持度足够高的局面（例如已有三盘以上大师对局）不再逐个核对，省下大量时间
const VET_ABOVE = +opt('vet-above', 9);

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
const unescape = s => String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(parseInt(e[1] === 'x' || e[1] === 'X' ? e.slice(2) : e.slice(1), e[1] === 'x' || e[1] === 'X' ? 16 : 10));
  return ENTITIES[e.toLowerCase()] != null ? ENTITIES[e.toLowerCase()] : m;
});
const stripTags = s => unescape(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function field(html, label) {
  const re = new RegExp('field--label">' + label + '</div>\\s*<div class="field--item">([\\s\\S]{0,400}?)</div>', 'g');
  const m = re.exec(html);
  return m ? stripTags(m[1]) : '';
}

/* ICCS：形如 h2e2，h 为纵线 a~i（红方视角从左到右），2 为横线 0~9（红方底线为 0） */
const iccsToSq = s => (9 - Number(s[1])) * 9 + (s.charCodeAt(0) - 97);
function parseIccs(text) {
  const out = [];
  const clean = String(text).replace(/[^a-i0-9]/g, '');
  for (let i = 0; i + 4 <= clean.length; i += 4) {
    const from = iccsToSq(clean.slice(i, i + 2));
    const to = iccsToSq(clean.slice(i + 2, i + 4));
    out.push(B.mkMove(from, to));
  }
  return out;
}

function readGame(file) {
  const html = fs.readFileSync(file, 'utf8');
  const m = /<div id="qipu-moves-iccs">([^<]*)<\/div>/.exec(html);
  if (!m || !m[1].trim()) return null;
  const fen = (/<div id="qipu-init-fen">([^<]*)<\/div>/.exec(html) || [])[1] || '';
  const title = unescape((/<title>\s*([\s\S]*?)\s*\|/.exec(html) || [])[1] || '');
  const game = {
    file: path.basename(file),
    title,
    moves: parseIccs(m[1]),
    start: String(fen).trim(),
    opening: field(html, '开局'),
    variation: field(html, '变例'),
    event: field(html, '比赛名称'),
    red: field(html, '红方棋手'),
    black: field(html, '黑方棋手'),
    result: field(html, '棋局结果'),
    type: field(html, '类型')
  };
  // 大师赛事/正式比赛权重高；练习、人机对战、让子局之类的权重低
  const pro = /甲级联赛|个人赛|团体赛|五羊杯|碧桂园|杨官璘杯|等级赛|世界象棋|亚洲象棋|大师|公开赛|锦标赛|邀请赛|上海杯|宝宝杯|棋王|象超/.test(game.event + game.title);
  const junk = /练习|让先|让马|让双马|人机|残局|杀法|排局|测试/.test(game.title + game.opening);
  game.weight = junk ? 0 : pro ? 3 : 1;
  return game;
}

/* 重放一盘棋，把每一步记到 (局面 -> 着法) 上 */
function record(book, game) {
  let st;
  try {
    st = game.start ? B.parseFEN(game.start) : B.parseFEN(B.INITIAL_FEN);
  } catch (e) {
    return { ok: false, reason: '起始局面无法解析' };
  }
  let pos = new XQ.board.Position(st);
  const limit = Math.min(game.moves.length, PLIES);
  for (let i = 0; i < limit; i++) {
    const move = game.moves[i];
    if (!pos.isLegal(move)) return { ok: false, reason: '第 ' + (i + 1) + ' 着不合法', ply: i };
    const key = pos.key + ':' + pos.lock;
    let entry = book.get(key);
    if (!entry) {
      entry = { moves: new Map(), names: new Map(), weight: 0, games: 0, fen: B.toFEN(pos.st) };
      book.set(key, entry);
    }
    const mv = entry.moves.get(move) || { move, weight: 0, games: 0 };
    mv.weight += game.weight;
    mv.games++;
    entry.moves.set(move, mv);
    entry.weight += game.weight;
    entry.games++;
    if (game.opening) entry.names.set(game.opening, (entry.names.get(game.opening) || 0) + 1 + (game.weight >= 3 ? 2 : 0));
    pos = pos.apply(move);
  }
  return { ok: true, plies: limit };
}

const sqIccs = sq => String.fromCharCode(97 + (sq % 9)) + (9 - Math.floor(sq / 9));
const moveIccs = m => sqIccs(B.moveFrom(m)) + sqIccs(B.moveTo(m));

async function main() {
  if (!fs.existsSync(SRC)) throw new Error('找不到棋谱目录：' + SRC);
  const files = fs.readdirSync(SRC).filter(f => f.endsWith('.html'));
  const book = new Map();
  const stats = { files: files.length, games: 0, skipped: 0, positions: 0, byOpenng: {} };
  for (const f of files) {
    const game = readGame(path.join(SRC, f));
    if (!game || !game.moves.length) { stats.skipped++; continue; }
    const r = record(book, game);
    if (!r.ok) { stats.skipped++; continue; }
    stats.games++;
    if (game.opening) stats.byOpenng[game.opening] = (stats.byOpenng[game.opening] || 0) + 1;
  }

  let entries = [...book.entries()]
    .filter(([, e]) => e.weight >= MIN_WEIGHT)
    .map(([key, e]) => {
      const total = [...e.moves.values()].reduce((s, m) => s + m.weight, 0) || 1;
      const moves = [...e.moves.values()]
        .sort((a, b) => b.weight - a.weight || b.games - a.games)
        .slice(0, 6)
        .map(m => ({ iccs: moveIccs(m.move), move: m.move, weight: m.weight, games: m.games, share: Math.round((m.weight / total) * 100) }));
      const name = [...e.names.entries()].sort((a, b) => b[1] - a[1])[0];
      return { key, fen: e.fen, weight: e.weight, games: e.games, name: name ? name[0] : '', moves };
    });

  if (ENGINE) {
    entries = await vetWithEngine(entries);
    console.log(`引擎校验后保留 ${entries.length} 个局面`);
  }

  // 只保留每个局面的核心字段，减小体积
  const out = {
    version: 1,
    source: 'xqipu.com 棋谱（棋谱页面 ICCS 着法），经本程序重放校验',
    generatedAt: new Date().toISOString().slice(0, 10),
    plyLimit: PLIES,
    games: stats.games,
    positions: entries.map(e => ({ k: e.key, f: e.fen, n: e.name, w: e.weight, g: e.games, m: e.moves.map(m => [m.iccs, m.weight, m.games, m.share]) }))
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));
  const kb = (fs.statSync(OUT).size / 1024).toFixed(0);
  console.log(`棋谱 ${stats.games} 盘（跳过 ${stats.skipped}）→ 局面 ${out.positions.length} 个，${kb} KB`);
  console.log('开局分布（前 12）：');
  Object.entries(stats.byOpenng).sort((a, b) => b[1] - a[1]).slice(0, 12).forEach(([k, v]) => console.log('  ' + k + '  ' + v));
}

/* 用外部引擎逐局面核对谱着：比首选差太多的着法（多半是低水平对局里的随手棋）剔除 */
async function vetWithEngine(entries) {
  const { EngineClient } = require(path.join(ROOT, 'lib', 'uci-engine.js'));
  const client = new EngineClient({ exe: ENGINE, threads: 8, hashMb: 256 });
  await client.start();
  console.log(`引擎：${client.name}；校验 ${entries.length} 个局面（${DEPTH} 层）`);
  const kept = [];
  let dropped = 0, checked = 0, skipped = 0;
  for (const e of entries) {
    // 只有一种走法，或者很多盘棋都这么走：没有可筛选的余地，直接保留
    if (e.moves.length === 1 || e.weight >= VET_ABOVE) {
      skipped++;
      kept.push(e);
      continue;
    }
    let res;
    try {
      res = await client.analyze({ fen: e.fen, multiPv: Math.min(6, Math.max(2, e.moves.length)), depth: DEPTH, timeMs: 1500 });
    } catch (err) {
      kept.push(e); // 引擎出错时保留原有数据，不因为工具故障丢内容
      continue;
    }
    checked++;
    const byMove = new Map(res.lines.map(l => [l.iccs, l.score]));
    const best = res.lines.length ? res.lines[0].score : 0;
    const moves = e.moves.filter(m => {
      const s = byMove.get(m.iccs);
      if (s == null) return false; // 引擎在这么多候选里都没给它，说明不是好着
      return best - s <= DROP;
    });
    if (!moves.length) {
      dropped++;
      continue;
    }
    e.moves = moves;
    kept.push(e);
    if (checked % 200 === 0) console.log(`  已核对 ${checked} 个（剔除 ${dropped} 个局面，单一着法跳过 ${skipped} 个）`);
  }
  await client.quit();
  return kept;
}

main().catch(e => {
  console.error('构建失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});
