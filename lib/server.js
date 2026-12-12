'use strict';
/* 弈析 · 本地服务：提供界面静态文件、代理 AI 接口、保存本地数据。只依赖 Node 内置模块。
 * 只监听 127.0.0.1；校验 Host 头，接口只接受 JSON 请求体（跨站页面无法直接调用）。 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { EngineClient, discover } = require('./uci-engine');
require(path.join(__dirname, '..', 'app', 'js', 'board.js')); // FEN 与着法编码（与界面共用同一份规则）
const Board = globalThis.XQ.board;

const DEFAULT_PORT = 16888;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_UPSTREAM = 12 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 180000;
const KEY_RE = /^[a-z0-9_-]{1,40}$/i;
const ENGINE_IDLE_MS = 5 * 60 * 1000; // 外部引擎闲置这么久就退出，不占内存和 CPU
// 只允许启动这两种引擎，避免这个接口被用来启动任意程序
const ENGINE_NAME_RE = /^(pikafish|sachess)[\w.-]*\.exe$/i;
// 界面页面只加载本服务提供的脚本；AI 请求一律经 /api/chat 转发。connect-src 另含 https: 是为了
// 直接用浏览器打开、又恰好没有本地服务时仍可直连接口（见 llm.js）。
const STATIC_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self' https:; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, status, body, extra) {
  const data = JSON.stringify(body);
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {}));
  res.end(data);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit) {
  const type = String(req.headers['content-type'] || '');
  if (!/^application\/json\b/i.test(type)) throw Object.assign(new Error('接口只接受 JSON 请求'), { status: 415 });
  const raw = (await readBody(req, limit)).toString('utf8');
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw Object.assign(new Error('请求体不是合法的 JSON'), { status: 400 });
  }
}

function validHost(req, port) {
  const host = String(req.headers.host || '').toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

/* 把 OpenAI 兼容接口的流式响应原样转发给界面（界面与直连时用同一套解析） */
async function proxyChat(req, res, port) {
  let body;
  try {
    body = await readJson(req, MAX_BODY);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: { message: e.message } });
  }
  const baseUrl = String(body.baseUrl || '').trim().replace(/\/+$/, '');
  const apiKey = String(body.apiKey || '');
  const model = String(body.model || '').trim();
  if (!/^https?:\/\/[^\s/]+/i.test(baseUrl)) return sendJson(res, 400, { error: { message: '接口地址无效，应以 http:// 或 https:// 开头' } });
  if (apiKey.length > 512 || !model || model.length > 200 || !Array.isArray(body.messages) || body.messages.length === 0) {
    return sendJson(res, 400, { error: { message: '请求参数不完整：请填写模型名称，并确认有可发送的内容' } });
  }

  const payload = {
    model,
    messages: body.messages,
    stream: body.stream !== false,
    temperature: typeof body.temperature === 'number' ? body.temperature : 0.6
  };
  if (body.extra && typeof body.extra === 'object') Object.assign(payload, body.extra); // 服务商特有参数

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  // 界面取消请求或关闭页面时，停止向上游读取。
  // 注意不能用 req 的 close 事件：请求体读完它就会触发，会在刚开始转发时把上游连接掐断。
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  try {
    const upstream = await fetch(baseUrl + '/chat/completions', {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify(payload)
    });
    if (!upstream.ok) {
      const text = (await upstream.text()).slice(0, 2000);
      let detail = text;
      try {
        const j = JSON.parse(text);
        detail = (j.error && (j.error.message || j.error.code)) || j.message || text;
      } catch (e) { /* 非 JSON 响应，原样返回 */ }
      const hint = upstream.status === 401 || upstream.status === 403 ? '（API Key 可能不正确或没有权限）'
        : upstream.status === 404 ? '（接口地址或模型名称可能有误）'
        : upstream.status === 429 ? '（请求过于频繁或额度不足）' : '';
      return sendJson(res, 200, { error: { message: `AI 接口返回 ${upstream.status}：${String(detail).slice(0, 400)}${hint}` } });
    }

    res.writeHead(200, {
      'Content-Type': upstream.headers.get('content-type') || 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    if (upstream.body) {
      let total = 0;
      for await (const chunk of upstream.body) {
        total += chunk.length;
        if (res.writableEnded) break;
        if (total > MAX_UPSTREAM) {
          controller.abort();
          res.write('data: {"error":{"message":"AI 返回内容过长，已截断"}}\n\n');
          break;
        }
        res.write(chunk);
      }
    }
    res.end();
  } catch (e) {
    if (res.writableEnded) return;
    if (res.headersSent) return res.end(); // 已经开始向界面转发：只能就此结束，由界面提示内容不完整
    const aborted = controller.signal.aborted;
    const message = aborted ? '请求超时或已被取消' : `无法连接 AI 接口：${e.cause && e.cause.code ? e.cause.code : e.message}`;
    sendJson(res, 200, { error: { message, network: true } });
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------------------------------------------------------- 外部引擎（UCI，如皮卡鱼）
 * 引擎进程由本地服务托管：界面只发局面、收回着法与分值。闲置一段时间后自动退出。 */
let engine = null;
let engineExe = '';
let engineIdleTimer = null;
let discoverCache = { at: 0, key: '', value: null };

const iccsToSq = s => (9 - Number(s[1])) * 9 + (s.charCodeAt(0) - 97);
const validIccs = s => typeof s === 'string' && /^[a-i][0-9][a-i][0-9]$/.test(s);

/* 查找引擎要读几个目录，短时间内重复询问直接给上次的结果 */
function discoverCached(explicitPath) {
  const key = String(explicitPath || '');
  if (discoverCache.key === key && Date.now() - discoverCache.at < 60000) return discoverCache.value;
  const value = discover(key || undefined);
  discoverCache = { at: Date.now(), key, value };
  return value;
}

function engineStatus(explicitPath) {
  const found = discoverCached(explicitPath);
  const running = !!(engine && engine.ready);
  return {
    available: !!found,
    exe: found ? found.exe : '',
    source: found ? found.source : '',
    running,
    name: running ? engine.name : '',
    idleMs: ENGINE_IDLE_MS
  };
}

async function getEngine(explicitPath) {
  const found = discover(explicitPath);
  if (!found) throw Object.assign(new Error('没有找到可用的外部引擎（需要皮卡鱼 pikafish.exe）'), { status: 400 });
  if (!ENGINE_NAME_RE.test(path.basename(found.exe))) throw Object.assign(new Error('只支持皮卡鱼 / 鲨鱼象棋自带的引擎文件'), { status: 400 });
  if (engine && engineExe === found.exe && engine.ready) return engine;
  if (engine) await engine.quit();
  engine = new EngineClient({ exe: found.exe, threads: Math.min(8, require('os').cpus().length || 4), hashMb: 256 });
  engineExe = found.exe;
  await engine.start();
  touchEngine();
  return engine;
}

function touchEngine() {
  clearTimeout(engineIdleTimer);
  engineIdleTimer = setTimeout(async () => {
    if (!engine) return;
    const e = engine;
    engine = null;
    engineExe = '';
    await e.quit().catch(() => {});
  }, ENGINE_IDLE_MS);
  if (engineIdleTimer.unref) engineIdleTimer.unref();
}

/* 把引擎结果换成界面用的着法编码，并把分值统一成红方视角 */
function convertEngineResult(res, fen) {
  const st = Board.parseFEN(fen);
  const sign = st.side > 0 ? 1 : -1;
  const side = new Board.Position(st);
  const lines = res.lines.slice(0, 8).map(l => {
    let pos = side;
    const pv = [];
    let move = 0;
    for (const iccs of l.pv) {
      if (!validIccs(iccs)) break;
      const m = Board.mkMove(iccsToSq(iccs.slice(0, 2)), iccsToSq(iccs.slice(2, 4)));
      if (!pos.isLegal(m)) break;
      if (!pv.length) move = m;
      pv.push(m);
      pos = pos.apply(m);
    }
    return { move, iccs: l.pv[0], score: l.score * sign, mate: l.mate == null ? null : l.mate, depth: l.depth, pv };
  }).filter(l => l.move);
  return { engine: res.engine, depth: res.depth, nodes: res.nodes, elapsed: res.elapsed, lines };
}

function createServer(options) {
  const appDir = options.appDir;
  const dataDir = options.dataDir;
  const version = options.version || '1.0.0';

  const dataFile = key => path.join(dataDir, key + '.json');

  // 以实际监听的端口为准（不依赖调用方传入的端口）
  const currentPort = () => server.address().port;
  const handler = async (req, res) => {
    const port = currentPort();
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const pathname = decodeURIComponent(url.pathname);
    try {
      if (!validHost(req, port)) return sendJson(res, 403, { error: { message: 'forbidden' } });

      if (pathname === '/api/ping') return sendJson(res, 200, { ok: true, app: 'yixi', version, desktop: !!options.desktop });

      if (pathname.startsWith('/api/')) {
        const parts = pathname.split('/').filter(Boolean); // ['api', 'data', key]
        if (req.method === 'POST' && parts[1] === 'chat') return await proxyChat(req, res, port);

        if (parts[1] === 'engine') {
          if (req.method === 'GET' && parts[2] === 'status') {
            return sendJson(res, 200, engineStatus(url.searchParams.get('path') || ''));
          }
          if (req.method === 'POST' && parts[2] === 'analyze') {
            let body;
            try {
              body = await readJson(req, MAX_BODY);
            } catch (e) {
              return sendJson(res, e.status || 400, { error: { message: e.message } });
            }
            const fen = String(body.fen || '').trim();
            try {
              Board.parseFEN(fen);
            } catch (e) {
              return sendJson(res, 400, { error: { message: '局面数据无效：' + e.message } });
            }
            try {
              const client = await getEngine(body.path);
              touchEngine();
              const result = await client.analyze({
                fen,
                multiPv: body.multiPv,
                timeMs: body.timeMs,
                depth: body.depth
              });
              return sendJson(res, 200, convertEngineResult(result, fen));
            } catch (e) {
              return sendJson(res, 200, { error: { message: '外部引擎不可用：' + e.message } });
            }
          }
          if (req.method === 'POST' && parts[2] === 'stop') {
            if (engine) engine.stop();
            touchEngine();
            return sendJson(res, 200, { ok: true });
          }
        }

        if (parts[1] === 'data' && parts[2] && KEY_RE.test(parts[2]) && parts.length === 3) {
          const file = dataFile(parts[2]);
          if (req.method === 'GET') {
            try {
              const text = await fsp.readFile(file, 'utf8');
              return sendJson(res, 200, JSON.parse(text));
            } catch (e) {
              return sendJson(res, 404, { error: { message: 'not found' } });
            }
          }
          if (req.method === 'PUT') {
            const value = await readJson(req, MAX_BODY);
            await fsp.mkdir(dataDir, { recursive: true });
            const tmp = file + '.tmp';
            await fsp.writeFile(tmp, JSON.stringify(value, null, 1), 'utf8');
            await fsp.rename(tmp, file);
            return sendJson(res, 200, { ok: true });
          }
        }
        if (req.method === 'POST' && parts[1] === 'shutdown' && options.allowShutdown) {
          sendJson(res, 200, { ok: true });
          setTimeout(() => process.exit(0), 150);
          return;
        }
        return sendJson(res, 404, { error: { message: 'not found' } });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: { message: 'method not allowed' } });
      let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      if (rel.split(/[\\/]/).some(seg => seg === '..' || seg === '')) return sendJson(res, 403, { error: { message: 'forbidden' } });
      const file = path.join(appDir, rel);
      if (!file.startsWith(appDir)) return sendJson(res, 403, { error: { message: 'forbidden' } });
      let data;
      try {
        data = await fsp.readFile(file);
      } catch (e) {
        return sendJson(res, 404, { error: { message: 'not found' } });
      }
      res.writeHead(200, Object.assign({
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      }, STATIC_HEADERS));
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (e) {
      if (!res.writableEnded) sendJson(res, e.status || 500, { error: { message: e.status ? e.message : 'server error' } });
    }
  };
  // 任何单个请求的意外错误都只影响这个请求，不能让整个本地服务退出
  const server = http.createServer((req, res) => {
    handler(req, res).catch(e => {
      if (res.writableEnded) return;
      if (res.headersSent) return res.end();
      try {
        sendJson(res, 500, { error: { message: 'server error' } });
      } catch (err) { /* 连接已经断开 */ }
    });
  });
  server.on('close', () => {
    clearTimeout(engineIdleTimer);
    if (engine) {
      engine.quit().catch(() => {});
      engine = null;
      engineExe = '';
    }
  });
  return server;
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
}

/* 启动服务。首选端口被占用时，若对方就是本程序的另一个实例则直接复用，否则向后找空闲端口。 */
async function startServer(options) {
  const start = options.port || DEFAULT_PORT;
  for (let port = start; port < start + 30; port++) {
    let server;
    try {
      server = createServer(Object.assign({}, options, { port }));
      await listen(server, port);
      return { server, port, url: `http://127.0.0.1:${port}/`, reused: false };
    } catch (e) {
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e;
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
        const info = await r.json();
        if (info && info.app === 'yixi') return { server: null, port, url: `http://127.0.0.1:${port}/`, reused: true };
      } catch (err) { /* 不是本程序的实例，继续换端口 */ }
    }
  }
  throw new Error('没有找到可用的本地端口');
}

module.exports = { createServer, startServer, DEFAULT_PORT };
