'use strict';
/* 弈析 · AI 教练测试：Markdown 渲染、提示词内容、接口直连（流式与非流式）、各种失败情形。
 * 运行：node test/llm.js */
const http = require('http');
const path = require('path');
const load = f => require(path.join(__dirname, '..', 'app', 'js', f));
['util.js', 'board.js', 'notation.js', 'eval.js', 'record.js', 'store.js', 'analysis.js', 'llm.js'].forEach(load);

const XQ = globalThis.XQ;
const LLM = XQ.LLM, R = XQ.record, A = XQ.Analysis, Store = XQ.Store;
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

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
const sse = delta => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\n';

async function main() {
  console.log('\n[Markdown 渲染]');
  await test('标题、粗体、斜体、行内代码、列表、表格、引用', async () => {
    const html = LLM.renderMarkdown(['## 局面判断', '红方**略占主动**，*但要小心*。', '', '1. `马八进七` 最稳妥', '2. 车二进四', '', '- 出子', '- 防范`卒3进1`', '', '| 候选 | 评价 |', '| --- | --- |', '| 马八进七 | 最佳 |', '', '> 先出动大子，', '> 再考虑进攻。'].join('\n'));
    for (const part of ['<h2>局面判断</h2>', '<strong>略占主动</strong>', '<em>但要小心</em>', '<ol><li><code>马八进七</code> 最稳妥</li><li>车二进四</li></ol>',
      '<ul><li>出子</li><li>防范<code>卒3进1</code></li></ul>', '<table><thead><tr><th>候选</th><th>评价</th></tr></thead><tbody><tr><td>马八进七</td><td>最佳</td></tr></tbody></table>',
      '<blockquote><p>先出动大子，</p><p>再考虑进攻。</p></blockquote>']) ok(html.includes(part), '缺少 ' + part);
  });
  await test('回复里的 HTML 一律转义，不会当作标签执行', async () => {
    const html = LLM.renderMarkdown('<script>alert(1)</script> 与 <img src=x onerror=alert(2)>');
    ok(!html.includes('<script>') && !html.includes('<img'), html);
    ok(html.includes('&lt;script&gt;'), '已转义');
  });
  await test('空回复与纯文本', async () => {
    eq(LLM.renderMarkdown(''), '', '空');
    eq(LLM.renderMarkdown('第一行\n第二行'), '<p>第一行<br>第二行</p>', '换行');
    eq(LLM.renderMarkdown('---'), '<hr>', '分隔线');
  });

  console.log('\n[提示词内容]');
  const game = R.parseGameText('[Red "许鑫"]\n[Black "于波"]\n[Result "1-0"]\n\n1. 炮二平五 马8进7  2. 马二进三 车9平8  3. 车一平二 马2进3').game;
  await test('点评当前局面：带棋盘示意、FEN、轮到方、引擎候选与分值说明', async () => {
    const pos = game.positionAt(4);
    const line = pos.legalMoves()[0];
    const msgs = LLM.buildPositionMessages(game, 4, [{ move: line, score: 320, pv: [line] }]);
    eq(msgs[0].role, 'system', '角色');
    ok(/中国象棋教练/.test(msgs[0].content), '教练设定');
    const text = msgs[1].content;
    ok(text.includes(pos.toFEN()), 'FEN');
    ok(text.includes('轮到：红方行棋'), '轮到方');
    ok(text.includes('【到此刻为止的棋谱】') && text.includes('1. 炮二平五 马8进7') && text.includes('2. 马二进三 车9平8') && !text.includes('马2进3'), '此前的棋谱（不含之后走的着法）');
    ok(/1\. .+（\+3\.2）/.test(text), '候选着法与分值');
    ok(text.includes('+4 约等于多一个马'), '分值说明');
    const first = LLM.buildPositionMessages(game, 0, []);
    ok(!first[1].content.includes('到此刻为止'), '开局局面不带棋谱');
    ok(first[1].content.includes('暂时没有给出候选着法'), '没有候选时的说明');
  });
  await test('整局复盘：带对局信息、棋谱、吻合度、关键着法与建议提纲', async () => {
    const points = game.positions.map((p, i) => ({ depth: 9, nodes: 1, mate: false, lines: p.legalMoves().slice(0, 2).map((m, k) => ({ move: m, score: k ? -500 : 100, depth: 9, pv: [m] })) }));
    points[3].lines[0].score = -450; // 红方第 2 回合的着法之后局势大跌约 5.5 分：这一着是大失误
    game.analysis = A.summarize(game, points, { multiPv: 3, timeMs: 400 });
    const text = LLM.buildGameMessages(game)[1].content;
    for (const part of ['红方：许鑫', '黑方：于波', '结果：红胜', '开局识别：中炮对屏风马', '【棋谱】', '1. 炮二平五 马8进7', '3. 车一平二 马2进3', '【内置引擎的分析数据】', '吻合度：红方', '大失误', '车一平二', '引擎推荐', '## 进步建议']) ok(text.includes(part), '缺少 ' + part);
  });

  console.log('\n[接口地址与附加参数]');
  await test('接口地址规范化', async () => {
    eq(LLM.cleanBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1', '去掉末尾斜杠');
    eq(LLM.cleanBaseUrl('https://api.example.com/v1/chat/completions'), 'https://api.example.com/v1', '去掉路径');
    eq(LLM.cleanBaseUrl('  '), '', '空白');
  });
  await test('附加请求参数', async () => {
    eq(LLM.parseExtra(''), null, '空');
    eq(LLM.parseExtra('{"thinking":{"type":"disabled"}}').thinking.type, 'disabled', '对象');
    eq(LLM.parseExtra('[1,2]'), null, '数组忽略');
    let err = '';
    try {
      LLM.parseExtra('{bad');
    } catch (e) {
      err = e.message;
    }
    ok(/JSON/.test(err), '非法 JSON 报错：' + err);
  });

  console.log('\n[接口调用（页面直连）]');
  Store.mode = 'local';
  let lastBody = null, lastAuth = null;
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      lastBody = JSON.parse(body);
      lastAuth = req.headers.authorization;
      if (req.url === '/v1/chat/completions') {
        if (lastAuth !== 'Bearer k') {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: { message: 'bad key' } }));
        }
        if (lastBody.stream === false) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ choices: [{ message: { content: '非流式回复' } }] }));
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(sse({ role: 'assistant', reasoning_content: '想一想' }).slice(0, 20)); // 故意把一行拆成两半发出去
        setTimeout(() => {
          res.write(sse({ role: 'assistant', reasoning_content: '想一想' }).slice(20) + sse({ content: '红方' }));
          setTimeout(() => {
            res.write(sse({ content: '略占' }) + sse({ content: '主动。' }) + 'data: [DONE]\n\n');
            res.end();
          }, 30);
        }, 30);
        return;
      }
      if (req.url === '/think/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        return res.end(sse({ reasoning_content: '只有思考' }) + 'data: [DONE]\n\n');
      }
      if (req.url === '/cut/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(sse({ content: '写到一半' }));
        return setTimeout(() => req.socket.destroy(), 30);
      }
      if (req.url === '/err/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        return res.end('data: {"error":{"message":"余额不足"}}\n\n');
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
    });
  });
  const port = await listen(upstream);
  const base = `http://127.0.0.1:${port}`;
  const settings = over => Object.assign({ apiBaseUrl: base + '/v1', apiModel: 'm1', apiKey: 'k', apiExtra: '' }, over || {});
  const messages = [{ role: 'user', content: '你好' }];

  await test('流式回复：逐段回调、跨网络分片的行能拼回、思考状态可见', async () => {
    const seen = [];
    const full = await LLM.chat({ settings: settings(), messages, onToken: (t, thinking) => seen.push([t, thinking]) });
    eq(full, '红方略占主动。', '完整内容');
    eq(seen[0][1], true, '先处于思考状态');
    eq(seen[0][0], '', '思考阶段没有正文');
    eq(seen[seen.length - 1][0], '红方略占主动。', '最后一次回调');
    ok(seen.length >= 3, '回调次数 ' + seen.length);
    eq(lastAuth, 'Bearer k', 'Key 放在请求头');
    eq(lastBody.model, 'm1', '模型');
    eq(lastBody.stream, true, '流式');
  });
  await test('附加参数合并进请求', async () => {
    await LLM.chat({ settings: settings({ apiExtra: '{"thinking":{"type":"disabled"},"temperature":0.1}' }), messages, onToken: () => {} });
    eq(lastBody.thinking.type, 'disabled', '附加参数');
    eq(lastBody.temperature, 0.1, '可覆盖温度');
  });
  await test('非流式的 JSON 响应', async () => {
    let got = '';
    const full = await LLM.chat({ settings: settings({ apiExtra: '{"stream":false}' }), messages, onToken: t => (got = t) });
    eq(full, '非流式回复', '内容');
    eq(got, '非流式回复', '回调');
  });
  await test('接口返回错误时给出可读信息', async () => {
    const msg = async s => { try { await LLM.chat({ settings: s, messages, onToken: () => {} }); return ''; } catch (e) { return e.message; } };
    ok(/401/.test(await msg(settings({ apiKey: 'wrong' }))), 'HTTP 401');
    ok(/余额不足/.test(await msg(settings({ apiBaseUrl: base + '/err/v1' }))), '流里的错误');
    ok(/余额不足/.test(await msg(settings({ apiBaseUrl: base + '/err/v1', apiExtra: '{"stream":false}' }))), '非流式时的错误');
    ok(/只输出了思考过程/.test(await msg(settings({ apiBaseUrl: base + '/think/v1' }))), '只有思考没有正文');
    ok(/404/.test(await msg(settings({ apiBaseUrl: base + '/nope/v1' }))), '404');
  });
  await test('连接中途断开：保留已收到的内容并注明', async () => {
    const full = await LLM.chat({ settings: settings({ apiBaseUrl: base + '/cut/v1' }), messages, onToken: () => {} });
    ok(full.startsWith('写到一半'), '保留内容：' + full);
    ok(/连接中断/.test(full), '注明中断');
  });
  await test('设置不全时直接提示，不发请求', async () => {
    const msg = async s => { try { await LLM.chat({ settings: s, messages, onToken: () => {} }); return ''; } catch (e) { return e.message; } };
    ok(/接口地址/.test(await msg(settings({ apiBaseUrl: '' }))), '缺地址');
    ok(/接口地址/.test(await msg(settings({ apiBaseUrl: 'ftp://x/v1' }))), '地址协议不对');
    ok(/模型名称/.test(await msg(settings({ apiModel: ' ' }))), '缺模型');
    ok(/API Key/.test(await msg(settings({ apiKey: '' }))), '直连时缺 Key');
    ok(/JSON/.test(await msg(settings({ apiExtra: '{bad' }))), '附加参数不是 JSON');
  });
  await test('可以中止生成', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);
    let err = null;
    try {
      await LLM.chat({ settings: settings(), messages, onToken: () => {}, signal: abort.signal });
    } catch (e) {
      err = e;
    }
    eq(err && err.name, 'AbortError', '应抛出 AbortError');
  });

  upstream.close();
  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
