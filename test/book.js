'use strict';
/* 弈析 · 开局库测试：从棋谱页面聚合谱着、按局面统计、界面侧查询。
 * 运行：node test/book.js */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
['util.js', 'board.js', 'notation.js', 'record.js', 'book.js'].forEach(f => require(path.join(ROOT, 'app', 'js', f)));
const XQ = globalThis.XQ;
const B = XQ.board;

let passed = 0, failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}: ${e && e.message ? e.message : e}`);
  }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what || '值'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}
function ok(cond, what) {
  if (!cond) throw new Error(what || '断言失败');
}

/* 造两盘棋：都是中炮开局，第二盘换了另一只炮，用来检查“按局面聚合” */
function page(title, iccs, opening) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title} | 象棋谱</title></head><body>
<div class="field field--label-inline"><div class="field--label">开局</div>
<div class="field--item"><a href="/openingqipu/86" target="_blank">${opening}</a></div></div>
<div id="qipu-moves-iccs">${iccs}</div>
<div id="qipu-init-fen"></div>
</body></html>`;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yixi-book-test-'));
  const src = path.join(dir, 'games');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'a.html'), page('对局甲', 'h2e2h9g7h0g2i9h9', '中炮对屏风马'));
  fs.writeFileSync(path.join(src, 'b.html'), page('对局乙', 'b2e2b9c7', '中炮对屏风马'));
  fs.writeFileSync(path.join(src, 'c.html'), page('对局丙', 'zzzz', '中炮对屏风马')); // 着法不合法，应被跳过
  const out = path.join(dir, 'book.json');

  console.log('\n[开局库构建]');
  await test('从棋谱页面聚合谱着，跳过无法重放的对局', async () => {
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-book.js'), '--src', src, '--out', out, '--min-weight', '1'], { stdio: 'pipe' });
    const book = JSON.parse(fs.readFileSync(out, 'utf8'));
    eq(book.games, 2, '收录的对局数');
    ok(book.positions.length >= 3, '至少收录开局及其后的局面');
    const start = new Board_position();
    const first = book.positions.find(p => p.f === B.toFEN(start.st));
    ok(first, '开局局面的记录存在');
    const iccs = first.m.map(m => m[0]).sort();
    eq(iccs.join(','), 'b2e2,h2e2', '两个首着都记下了');
    eq(first.m.reduce((s, m) => s + m[1], 0), 2, '权重合计');
    const shares = first.m.map(m => m[3]).sort((a, b) => a - b);
    eq(shares.join(','), '50,50', '各占一半');
    eq(first.n, '中炮对屏风马', '开局名称');
  });

  console.log('\n[界面侧查询]');
  await test('载入后能按局面找到谱着，并换成中文记谱', async () => {
    const data = fs.readFileSync(out, 'utf8');
    const realFetch = global.fetch;
    global.fetch = async () => ({ ok: true, json: async () => JSON.parse(data) });
    try {
      XQ.Book.entries = null;
      XQ.Book.loading = null;
      eq(await XQ.Book.load(), true, '载入成功');
      const pos = new Board_position();
      const info = XQ.Book.lookup(pos);
      ok(info, '开局局面能查到');
      eq(info.name, '中炮对屏风马', '开局名称');
      eq(info.moves.length, 2, '两个谱着');
      ok(info.moves.every(m => /^[炮马相仕兵車傌俥帥仕相]{1,2}[一二三四五六七八九][平进退][一二三四五六七八九]$/.test(m.chinese)), '中文着法：' + info.moves.map(m => m.chinese).join('/'));
      ok(info.moves[0].share >= info.moves[1].share, '按常见程度排序');
    } finally {
      global.fetch = realFetch;
    }
  });
  await test('数据文件读不到时安静失败，不影响其他功能', async () => {
    const realFetch = global.fetch;
    global.fetch = async () => ({ ok: false, status: 404 });
    try {
      XQ.Book.entries = null;
      XQ.Book.loading = null;
      eq(await XQ.Book.load(), false, '返回 false');
      eq(XQ.Book.lookup(new Board_position()), null, '查不到就返回 null');
    } finally {
      global.fetch = realFetch;
    }
  });

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
}

/* 单独的起始局面实例（避免和测试之间互相影响） */
function Board_position() {
  return new B.Position(B.parseFEN(B.INITIAL_FEN));
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
