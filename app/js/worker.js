/* 弈析 · 引擎工作线程：接收搜索请求，边算边汇报，算完返回结果。 */
/* global XQ */
importScripts('util.js', 'board.js', 'notation.js', 'eval.js', 'search.js');

self.onmessage = function (e) {
  const msg = e.data;
  if (!msg || msg.type !== 'search') return;
  const reply = data => self.postMessage(Object.assign({ id: msg.id }, data));
  try {
    const B = XQ.board;
    const st = B.createState();
    st.sq.set(msg.sq);
    st.side = msg.side;
    B.refreshKings(st);
    B.hashAll(st);
    const S = XQ.search;
    S.start({ state: st, multiPv: msg.multiPv, timeMs: msg.timeMs, depth: 64, history: msg.history || [] });
    let guard = 0;
    while (S.step() !== 'done') {
      if (++guard > 2e6) throw new Error('搜索未能在合理步数内结束');
      const info = S.takeUpdate();
      if (info) reply({ type: 'info', info });
    }
    reply({ type: 'done', result: S.getResult() });
  } catch (err) {
    reply({ type: 'error', message: (err && err.stack) || String(err) });
  }
};
