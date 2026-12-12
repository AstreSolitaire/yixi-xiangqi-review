'use strict';
/* 弈析 · 本地服务测试：静态文件、数据读写、AI 代理（流式转发）、Host 校验与路径穿越防护。
 * 运行：node test/server.js */
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createServer } = require('../lib/server');

const appDir = path.join(__dirname, '..', 'app');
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

/* 找一个空闲端口 */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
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

function request(port, opts) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: opts.method || 'GET', path: opts.path, headers: opts.headers || {} },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    if (opts.body != null) req.write(opts.body);
    req.end();
  });
}
const postJson = (port, apiPath, obj, extraHeaders) =>
  request(port, { method: 'POST', path: apiPath, headers: Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {}), body: JSON.stringify(obj) });

async function main() {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yixi-server-test-'));
  const server = createServer({ appDir, dataDir, version: '0.0.0-test', desktop: false });
  await listen(server, port);

  console.log('\n[静态文件]');
  await test('首页可访问，并带有安全响应头', async () => {
    const r = await request(port, { path: '/' });
    eq(r.status, 200, '状态码');
    ok(r.body.includes('弈析'), '页面内容');
    ok(/default-src 'self'/.test(r.headers['content-security-policy'] || ''), 'CSP');
    eq(r.headers['x-content-type-options'], 'nosniff', 'nosniff');
    eq(r.headers['content-type'], 'text/html; charset=utf-8', '类型');
  });
  await test('脚本、样式、图标按正确类型返回', async () => {
    eq((await request(port, { path: '/js/app.js' })).headers['content-type'], 'text/javascript; charset=utf-8', 'js');
    eq((await request(port, { path: '/css/app.css' })).headers['content-type'], 'text/css; charset=utf-8', 'css');
    const icon = await request(port, { path: '/assets/icon.png' });
    eq(icon.status, 200, '图标');
    eq(icon.headers['content-type'], 'image/png', '图标类型');
  });
  await test('不存在的文件返回 404', async () => {
    eq((await request(port, { path: '/js/no-such-file.js' })).status, 404, '状态码');
  });
  await test('不能读到程序目录之外的文件', async () => {
    for (const p of ['/../package.json', '/..%2fpackage.json', '/js/../../package.json', '/%2e%2e/package.json', '/./js/../../lib/server.js']) {
      const r = await request(port, { path: p });
      ok(r.status === 403 || r.status === 404, `${p} 不应可读（实际 ${r.status}）`);
      ok(!r.body.includes('yixi-xiangqi-review') && !r.body.includes('createServer'), p + ' 泄漏了内容');
    }
  });
  await test('只接受 GET / HEAD', async () => {
    eq((await request(port, { method: 'POST', path: '/index.html', body: 'x' })).status, 405, '状态码');
    const head = await request(port, { method: 'HEAD', path: '/' });
    eq(head.status, 200, 'HEAD 状态码');
    eq(head.body, '', 'HEAD 没有正文');
  });
  await test('Host 不是本机地址时拒绝访问', async () => {
    eq((await request(port, { path: '/', headers: { Host: 'evil.example.com' } })).status, 403, '状态码');
    eq((await request(port, { path: '/', headers: { Host: `localhost:${port}` } })).status, 200, 'localhost 可以');
  });

  console.log('\n[本地数据]');
  await test('写入后再读回，内容一致，落在数据目录里', async () => {
    const value = { apiModel: 'demo', note: '中文 ✓' };
    eq((await request(port, { method: 'PUT', path: '/api/data/settings', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) })).status, 200, '写入');
    const r = await request(port, { path: '/api/data/settings' });
    eq(r.status, 200, '读取');
    eq(r.body, JSON.stringify(value), '内容');
    ok(fs.existsSync(path.join(dataDir, 'settings.json')), '文件存在');
  });
  await test('还没有保存过的数据项返回 404', async () => {
    eq((await request(port, { path: '/api/data/library' })).status, 404, '状态码');
  });
  await test('接口只接受 JSON 请求体', async () => {
    eq((await request(port, { method: 'PUT', path: '/api/data/settings', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).status, 415, '非 JSON 类型');
    eq((await request(port, { method: 'PUT', path: '/api/data/settings', headers: { 'Content-Type': 'application/json' }, body: '{bad' })).status, 400, '非法 JSON');
  });
  await test('数据项名称受限，不能借此读写任意文件', async () => {
    for (const key of ['..%2fsettings', 'settings.json', 'a%2fb', 'x%3ay']) {
      const r = await request(port, { path: '/api/data/' + key });
      eq(r.status, 404, key + ' 的状态码');
    }
    eq((await request(port, { path: '/api/shutdown', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 404, '未开启时没有关机接口');
  });

  console.log('\n[AI 接口代理]');
  // 模拟一个 OpenAI 兼容的上游：校验 Key，流式返回 6 段内容
  const pieces = ['局面', '判断', '：红方', '略占', '主动', '。'];
  const seen = [];
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const data = body ? JSON.parse(body) : {};
      seen.push({ url: req.url, auth: req.headers.authorization, body: data });
      if (req.headers.authorization !== 'Bearer test-key') {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: { message: 'bad key' } }));
      }
      if (data.stream === false) { // 非流式：整段 JSON
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: data.model, choices: [{ index: 0, message: { role: 'assistant', content: '非流式回复' }, finish_reason: 'stop' }] }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      let i = 0;
      const timer = setInterval(() => {
        if (res.destroyed) return clearInterval(timer);
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: pieces[i] } }] }) + '\n\n');
        i++;
        if (i >= pieces.length) {
          res.write('data: [DONE]\n\n');
          res.end();
          clearInterval(timer);
        }
      }, 25);
    });
  });
  const upstreamPort = await freePort();
  await listen(upstream, upstreamPort);
  const chat = (extra, headers) => postJson(port, '/api/chat', Object.assign({ baseUrl: `http://127.0.0.1:${upstreamPort}/v1`, apiKey: 'test-key', model: 'demo-model', messages: [{ role: 'user', content: '你好' }] }, extra || {}), headers);

  await test('流式回复完整转发（回归：请求体读完后不能提前掐断上游）', async () => {
    const r = await chat();
    eq(r.status, 200, '状态码');
    ok(/text\/event-stream/.test(r.headers['content-type']), '类型 ' + r.headers['content-type']);
    for (const p of pieces) ok(r.body.includes(JSON.stringify(p).slice(1, -1)), '缺少片段 ' + p);
    ok(r.body.includes('data: [DONE]'), '结束标记');
    const last = seen[seen.length - 1];
    eq(last.url, '/v1/chat/completions', '上游路径');
    eq(last.auth, 'Bearer test-key', 'Key 透传');
    eq(last.body.model, 'demo-model', '模型透传');
    eq(last.body.stream, true, '默认流式');
  });
  await test('附加参数与温度合并进请求', async () => {
    await chat({ temperature: 0.2, extra: { thinking: { type: 'disabled' }, stream: false } });
    const sent = seen[seen.length - 1].body;
    eq(sent.temperature, 0.2, '温度');
    eq(sent.thinking.type, 'disabled', '附加参数');
    eq(sent.stream, false, '附加参数可以覆盖默认值');
  });
  await test('非流式的 JSON 响应原样返回', async () => {
    const r = await chat({ stream: false });
    eq(r.status, 200, '状态码');
    ok(/application\/json/.test(r.headers['content-type']), '类型 ' + r.headers['content-type']);
    eq(JSON.parse(r.body).choices[0].message.content, '非流式回复', '内容');
  });
  await test('上游拒绝 Key 时，返回带提示的错误', async () => {
    const r = await chat({ apiKey: 'wrong' });
    eq(r.status, 200, '状态码');
    const err = JSON.parse(r.body).error;
    ok(/401/.test(err.message), '包含状态码：' + err.message);
    ok(/API Key/.test(err.message), '包含提示：' + err.message);
  });
  await test('参数不完整时直接拒绝，不去请求上游', async () => {
    const before = seen.length;
    ok(/模型/.test(JSON.parse((await chat({ model: ' ' })).body).error.message), '缺模型');
    ok(JSON.parse((await chat({ baseUrl: 'ftp://x' })).body).error, '地址协议不对');
    ok(JSON.parse((await chat({ messages: [] })).body).error, '没有消息');
    ok(JSON.parse((await chat({ messages: '你好' })).body).error, '消息格式不对');
    const err = JSON.parse((await request(port, { method: 'POST', path: '/api/chat', headers: { 'Content-Type': 'application/json' }, body: '{bad' })).body).error;
    ok(err, '非法 JSON');
    eq(seen.length, before, '上游不应收到请求');
  });
  await test('Key 可以留空（供不需要 Key 的本地接口使用）', async () => {
    const before = seen.length;
    const r = await chat({ apiKey: '' });
    eq(seen.length, before + 1, '请求到达上游');
    ok(/^Bearer\s*$/.test(seen[before].auth), '空 Key 原样透传（' + seen[before].auth + '）');
    ok(JSON.parse(r.body).error, '上游拒绝后返回错误');
  });
  await test('接口只接受 JSON 请求', async () => {
    const r = await request(port, { method: 'POST', path: '/api/chat', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
    eq(r.status, 415, '状态码');
  });
  await test('上游连不上时给出可读的错误', async () => {
    const dead = await freePort();
    const r = await chat({ baseUrl: `http://127.0.0.1:${dead}/v1` });
    const err = JSON.parse(r.body).error;
    ok(err.network === true && /无法连接/.test(err.message), err.message);
  });

  console.log('\n[外部引擎接口]');
  await test('引擎状态：返回是否找到引擎、路径来源', async () => {
    const r = await request(port, { path: '/api/engine/status' });
    eq(r.status, 200, '状态码');
    const info = JSON.parse(r.body);
    eq(typeof info.available, 'boolean', 'available 是布尔值');
    ok('exe' in info && 'source' in info, '包含路径与来源字段');
  });
  await test('引擎状态：路径不存在时不报错，只是不可用', async () => {
    const r = await request(port, { path: '/api/engine/status?path=' + encodeURIComponent(path.join(os.tmpdir(), 'no-such-engine')) });
    eq(r.status, 200, '状态码');
    eq(JSON.parse(r.body).available, false, '不可用');
  });
  await test('引擎分析：局面无效时返回 400，不会启动进程', async () => {
    const r = await postJson(port, '/api/engine/analyze', { fen: 'not-a-fen' });
    eq(r.status, 400, '状态码');
    ok(/局面数据无效/.test(JSON.parse(r.body).error.message), '错误说明');
  });
  await test('引擎分析：只接受 JSON 请求', async () => {
    const r = await request(port, { method: 'POST', path: '/api/engine/analyze', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'fen=x' });
    eq(r.status, 415, '状态码');
  });
  await test('引擎分析：找不到引擎时给出可读错误（HTTP 200 + error）', async () => {
    const r = await postJson(port, '/api/engine/analyze', { fen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1', path: path.join(os.tmpdir(), 'no-such-engine.exe') });
    eq(r.status, 200, '状态码');
    const body = JSON.parse(r.body);
    ok(body.error && /没有找到可用的外部引擎|只支持皮卡鱼/.test(body.error.message), body.error && body.error.message);
  });

  console.log('\n[启动与端口复用]');
  await test('startServer：首选端口被本程序占用时直接复用，被别的程序占用时换端口', async () => {
    const { startServer } = require('../lib/server');
    const busy = await freePort();
    const other = http.createServer((req, res) => res.end('other'));
    await listen(other, busy);
    const reused = await startServer({ appDir, dataDir, port });
    eq(reused.reused, true, '复用本程序的实例');
    eq(reused.port, port, '端口');
    const next = await startServer({ appDir, dataDir, port: busy });
    eq(next.reused, false, '被别的程序占用时另起一个');
    ok(next.port > busy, '换到了后面的端口');
    next.server.close();
    other.close();
  });

  server.close();
  upstream.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  // 等所有测试回调结束
  await new Promise(r => setImmediate(r));
  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
