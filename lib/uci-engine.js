'use strict';
/* 弈析 · 外部引擎客户端（UCI 协议）
 *
 * 通过标准输入输出与外部象棋引擎通信：启动、握手、设置线程/置换表、按局面搜索、随时停止。
 * 兼容皮卡鱼（Pikafish）等主流 UCI 引擎。引擎进程由本地服务托管，界面经 /api/engine/* 使用。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const START_TIMEOUT_MS = 20000;
const SEARCH_TIMEOUT_MS = 120000;
const MATE = 30000;

class EngineClient {
  constructor(opts) {
    this.exe = opts.exe;
    this.threads = Math.max(1, Math.min(64, opts.threads || 4));
    this.hashMb = Math.max(16, Math.min(4096, opts.hashMb || 128));
    this.proc = null;
    this.name = '';
    this.ready = false;
    this.queue = Promise.resolve();
    this.stderr = '';
    this._waiters = [];
    this._sink = null;
  }

  /* 启动并握手；返回引擎名称 */
  async start() {
    if (this.proc && this.ready) return this.name;
    if (!this.exe || !fs.existsSync(this.exe)) throw new Error('找不到引擎文件：' + (this.exe || '(未设置)'));
    const proc = spawn(this.exe, [], { cwd: path.dirname(this.exe), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    this.stderr = '';
    let buf = '';
    proc.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this._onLine(line);
      }
    });
    proc.stderr.on('data', d => {
      this.stderr = (this.stderr + d.toString('utf8')).slice(-4000);
    });
    proc.on('exit', () => {
      this.proc = null;
      this.ready = false;
      // 进程退出时让所有等待者立刻失败，而不是干等到超时
      for (const w of this._waiters.splice(0)) w.reject(new Error('引擎进程已退出' + (this.stderr ? '：' + this.stderr.slice(-200) : '')));
      if (this._sink) this._sink({ type: 'exit' });
    });

    this.write('uci');
    await this._wait(l => l === 'uciok', START_TIMEOUT_MS, 'uciok');
    this.write(`setoption name Threads value ${this.threads}`);
    this.write(`setoption name Hash value ${this.hashMb}`);
    this.write('isready');
    await this._wait(l => l === 'readyok', START_TIMEOUT_MS, 'readyok');
    this.ready = true;
    this.startedAt = Date.now();
    return this.name || path.basename(this.exe);
  }

  _onLine(line) {
    if (/^id name /.test(line)) this.name = line.slice(8).trim();
    for (const w of this._waiters.slice()) {
      if (w.pred(line)) {
        this._waiters.splice(this._waiters.indexOf(w), 1);
        w.resolve(line);
      }
    }
    if (this._sink) this._sink({ type: 'line', line });
  }

  _wait(pred, ms, what) {
    return new Promise((resolve, reject) => {
      const w = { pred, resolve, reject };
      const timer = setTimeout(() => {
        const i = this._waiters.indexOf(w);
        if (i >= 0) this._waiters.splice(i, 1);
        reject(new Error(`引擎无响应（等待 ${what} 超时）`));
      }, ms);
      w.resolve = v => { clearTimeout(timer); resolve(v); };
      w.reject = e => { clearTimeout(timer); reject(e); };
      this._waiters.push(w);
    });
  }

  write(line) {
    if (!this.proc || !this.proc.stdin.writable) throw new Error('引擎进程未运行');
    this.proc.stdin.write(line + '\n');
  }

  /* 搜索一个局面（同一时刻只跑一个，新的搜索排在后面）。
   * 返回 { lines: [{ iccs, score, mate, depth, pv }], depth, nodes, elapsed, engine }
   * score 为“走棋方”视角、单位为厘兵；将杀时 score = ±(30000 - 步数)。 */
  analyze(req) {
    const run = () => this._analyze(req);
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  async _analyze(req) {
    if (!this.ready) await this.start();
    const multiPv = Math.max(1, Math.min(32, req.multiPv || 1));
    const depth = req.depth ? Math.max(1, Math.min(60, req.depth)) : 0;
    const timeMs = Math.max(50, Math.min(60000, req.timeMs || 1000));
    this.write(`setoption name MultiPV value ${multiPv}`);
    this.write('isready');
    await this._wait(l => l === 'readyok', START_TIMEOUT_MS, 'readyok');

    const t0 = Date.now();
    const byDepth = new Map(); // 层数 -> (候选序号 -> 结果)
    let nodes = 0, depthNow = 0, bestmove = '', stopped = false;
    this.write('position fen ' + req.fen);

    const finished = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { this.write('stop'); } catch (e) { /* 忽略 */ }
        reject(new Error('引擎搜索超时'));
      }, timeMs + SEARCH_TIMEOUT_MS);
      this._sink = ev => {
        if (ev.type === 'exit') {
          clearTimeout(timer);
          this._sink = null;
          reject(new Error('引擎进程已退出'));
          return;
        }
        const line = ev.line;
        if (/^bestmove/.test(line)) {
          bestmove = line.split(/\s+/)[1] || '';
          clearTimeout(timer);
          this._sink = null;
          resolve();
          return;
        }
        const parsed = parseInfo(line);
        if (!parsed || !parsed.pv.length) return;
        depthNow = Math.max(depthNow, parsed.depth);
        nodes = Math.max(nodes, parsed.nodes);
        if (!byDepth.has(parsed.depth)) byDepth.set(parsed.depth, new Map());
        const slot = byDepth.get(parsed.depth);
        const prev = slot.get(parsed.multipv);
        if (!prev || prev.pv.length <= parsed.pv.length) slot.set(parsed.multipv, parsed); // 同一层取更长的变化
      };
      this.write(depth ? `go depth ${depth}` : `go movetime ${timeMs}`);
    });

    try {
      await finished;
    } catch (e) {
      this._sink = null;
      stopped = true;
      if (!byDepth.size) throw e;
    }
    // 同一层的候选着法互不重复；不同层的候选之间可能重合（时间用尽时某些序号还停在上层），
    // 所以从最深的层开始取，重复的着法只保留最先出现的那条。
    const depths = [...byDepth.keys()].sort((a, b) => b - a);
    const seen = new Set();
    const picked = [];
    for (const d of depths) {
      const slot = byDepth.get(d);
      for (const mp of [...slot.keys()].sort((a, b) => a - b)) {
        const l = slot.get(mp);
        if (seen.has(l.pv[0])) continue;
        seen.add(l.pv[0]);
        picked.push(l);
      }
      if (picked.length >= multiPv) break;
    }
    // 同一着法在较浅层可能有更长的变化（时间用尽时最深的一行常常只有一步），用它补全，
    // 只在首着相同的情况下替换，不会改变着法本身。
    for (const l of picked) {
      for (const d of depths) {
        if (d >= l.depth) continue;
        for (const alt of byDepth.get(d).values()) {
          if (alt.pv[0] === l.pv[0] && alt.pv.length > l.pv.length) { l.pv = alt.pv; break; }
        }
        if (l.pv.length > 1) break;
      }
    }
    const out = picked
      .map(l => ({
        iccs: l.pv[0],
        score: l.mate != null ? (l.mate > 0 ? MATE - l.mate : -MATE - l.mate) : l.score,
        mate: l.mate,
        depth: l.depth,
        pv: l.pv
      }))
      .filter(l => l.iccs);
    // 引擎按下界排序输出，这里按分数重排，保证第 0 条就是首选
    out.sort((a, b) => b.score - a.score);
    return { lines: out, depth: depthNow, nodes, elapsed: Date.now() - t0, bestmove, stopped, engine: this.name };
  }

  /* 停止当前搜索：引擎会照常回 bestmove，等待中的 analyze 随即返回已算到的结果 */
  stop() {
    if (!this.proc || !this.proc.stdin.writable) return;
    try {
      this.write('stop');
    } catch (e) { /* 进程已退出 */ }
  }

  async quit() {
    const proc = this.proc;
    this.ready = false;
    if (!proc) return;
    try {
      proc.stdin.write('quit\n');
    } catch (e) { /* 忽略 */ }
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        try { proc.kill(); } catch (e) { /* 忽略 */ }
        resolve();
      }, 1500);
      proc.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    this.proc = null;
  }
}

/* 解析 "info depth D ... multipv N score cp X | mate Y ... nodes K pv m1 m2 ..." */
function parseInfo(line) {
  if (!/^info\b/.test(line)) return null;
  const pvIndex = line.indexOf(' pv ');
  if (pvIndex < 0) return null;
  const pv = line.slice(pvIndex + 4).trim().split(/\s+/).filter(Boolean);
  if (!pv.length) return null;
  return {
    depth: numAfter(line, 'depth') || 0,
    multipv: numAfter(line, 'multipv') || 1,
    nodes: numAfter(line, 'nodes') || 0,
    score: numAfter(line, 'score cp') || 0,
    mate: numAfter(line, 'score mate'),
    pv
  };
}

function numAfter(line, key) {
  const i = line.indexOf(' ' + key + ' ');
  if (i < 0) return null;
  const m = /^-?\d+/.exec(line.slice(i + key.length + 2));
  return m ? Number(m[0]) : null;
}

/* ---------------------------------------------------------------- 查找本机已有的引擎
 * 设置里指定的路径优先；否则在几个常见目录浅层查找鲨鱼象棋自带的皮卡鱼（只探测文件，不运行）。 */
const VARIANT_ORDER = ['vnni512', 'bw512', 'avx512', 'avxvnni', 'bmi2', 'avx2', 'sse41-popcnt', 'ssse3'];

function pickVariant(dir) {
  let names;
  try {
    names = fs.readdirSync(dir).filter(n => /^pikafish.*\.exe$/i.test(n));
  } catch (e) {
    return null;
  }
  if (!names.length) return null;
  const rank = n => {
    const i = VARIANT_ORDER.findIndex(v => n.toLowerCase().includes(v));
    return i < 0 ? VARIANT_ORDER.length : i;
  };
  names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const file = path.join(dir, names[0]);
  try {
    if (fs.statSync(file).size < 200 * 1024) return null;
  } catch (e) {
    return null;
  }
  return file;
}

function discover(explicitPath) {
  if (explicitPath) {
    const p = String(explicitPath).trim();
    if (/\.exe$/i.test(p)) return fs.existsSync(p) ? { exe: p, source: '设置中指定的文件' } : null;
    if (fs.existsSync(p)) {
      const found = pickVariant(p) || pickVariant(path.join(p, 'pikafish'));
      if (found) return { exe: found, source: '设置中指定的目录' };
    }
    return null;
  }
  const home = os.homedir();
  const roots = [
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    process.env.PROGRAMFILES || '',
    process.env.LOCALAPPDATA || '',
    path.join(process.env.LOCALAPPDATA || home, 'Programs')
  ].filter(Boolean);
  for (const root of roots) {
    let names;
    try {
      names = fs.readdirSync(root);
    } catch (e) {
      continue;
    }
    for (const name of names) {
      if (!/鲨鱼象棋|pikafish/i.test(name)) continue;
      const dir = path.join(root, name);
      try {
        if (!fs.statSync(dir).isDirectory()) continue;
      } catch (e) {
        continue;
      }
      for (const c of [path.join(dir, 'engine', 'pikafish'), path.join(dir, '鲨鱼象棋', 'engine', 'pikafish'), path.join(dir, 'engine'), dir]) {
        const found = pickVariant(c);
        if (found) return { exe: found, source: '自动找到（' + path.relative(home, found) + '）' };
      }
    }
  }
  return null;
}

module.exports = { EngineClient, discover, pickVariant, parseInfo, MATE };
