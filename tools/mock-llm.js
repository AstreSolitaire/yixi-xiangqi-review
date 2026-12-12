'use strict';
/* 联调用：模拟一个 OpenAI 兼容的对话接口（流式 SSE），在没有真实 API Key 时也能测试“AI 教练”整条链路。
 * 运行：node tools/mock-llm.js [端口]
 * 然后在弈析的“设置”里选“自定义”，接口地址填 http://127.0.0.1:端口/v1，模型名随意，API Key 填 test-key。
 * 只监听本机回环地址；会把收到的提问内容打印出来，方便核对发给服务商的提示词。 */
const http = require('http');
const port = Number(process.argv[2]) || 16897;
const KEY = 'test-key';

const REPLY = [
  '## 局面判断',
  '现在**红方略占主动**：中炮镇住了中路，巡河车灵活，但左马还没有出来。',
  '',
  '## 推荐着法及理由',
  '1. `马八进七`：出动左马，掩护中兵，是最稳妥的一步。',
  '2. `车二进四`：抢占巡河，威胁兵七进一。',
  '',
  '## 双方的计划与需要防范的威胁',
  '- 红方：加快出子，伺机`兵七进一`打开七路线。',
  '- 黑方：平炮兑车，再马8进7，争取*对抢先手*。',
  '',
  '| 候选 | 评价 |',
  '| --- | --- |',
  '| 马八进七 | 最佳 |',
  '| 车二进四 | 可行 |',
  '',
  '## 给行棋方的建议',
  '> 不要急于求成，先把大子全部出动，再考虑进攻。'
].join('\n');

function chunk(delta) {
  return 'data: ' + JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', choices: [{ index: 0, delta }] }) + '\n\n';
}

http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('not found');
  }
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    if (req.headers.authorization !== 'Bearer ' + KEY) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: { message: 'Invalid API key (mock)' } }));
    }
    let data = {};
    try {
      data = JSON.parse(body);
    } catch (e) { /* 保持空对象 */ }
    const messages = data.messages || [];
    const last = messages[messages.length - 1] || {};
    console.log(`\n=== 请求：模型 ${data.model}，${messages.length} 条消息，stream=${data.stream} ===`);
    for (const k of Object.keys(data)) if (!['model', 'messages', 'stream'].includes(k)) console.log(`附加参数 ${k} = ${JSON.stringify(data[k])}`);
    console.log(String(last.content || '').slice(0, 2600));
    if (data.stream === false) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ id: 'mock', choices: [{ index: 0, message: { role: 'assistant', content: REPLY } }] }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.write(chunk({ role: 'assistant', reasoning_content: '先看中路……' }));
    let i = 0;
    const timer = setInterval(() => {
      if (res.writableEnded || res.destroyed) return clearInterval(timer);
      if (i === 6) res.write(chunk({ reasoning_content: '' })); // 思考结束，开始输出正文
      res.write(chunk(i < 3 ? {} : { content: REPLY.slice(Math.max(0, (i - 3) * 24), (i - 2) * 24) }));
      i++;
      if ((i - 3) * 24 >= REPLY.length + 24) {
        res.write('data: [DONE]\n\n');
        res.end();
        clearInterval(timer);
      }
    }, 60);
  });
}).listen(port, '127.0.0.1', () => console.log(`模拟 AI 接口已启动：http://127.0.0.1:${port}/v1  （API Key 填 ${KEY}）`));
