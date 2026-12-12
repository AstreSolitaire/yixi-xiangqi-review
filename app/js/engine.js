/* 弈析 · 中国象棋复盘助手 — 引擎客户端
 * 优先把搜索放到 Web Worker（界面不卡顿）；不可用时（例如直接双击打开网页）退回主线程分片搜索。
 * 同一时刻只跑一个搜索：新的请求会终止上一个（Worker 直接重建，避免被旧搜索拖住）。 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const CANCELLED = { cancelled: true };

  const Engine = {
    mode: 'none', // worker | local
    busy: false,

    /* req: { position, side?, multiPv, timeMs, history: [[key, lock], ...] }
     * 返回 Promise<{ lines: [{ move, score, depth, pv }], depth, nodes, elapsed, mate, inCheck }>，score 为红方视角 */
    analyze(req, onInfo) {
      cancel();
      ensure();
      const msg = {
        sq: Array.from(req.position.st.sq),
        side: req.side || req.position.side,
        multiPv: req.multiPv || 3,
        timeMs: req.timeMs || 1000,
        history: req.history || []
      };
      let settled = false;
      const promise = new Promise((resolve, reject) => {
        current = {
          id: ++seq,
          msg,
          onInfo: onInfo || (() => {}),
          done: r => {
            settled = true;
            finish();
            resolve(r);
          },
          fail: e => {
            settled = true;
            finish();
            reject(e);
          }
        };
      });
      // 调用方没接住“已取消”的拒绝，避免它冒泡成未处理的错误
      promise.catch(() => {});
      Engine.busy = true;
      if (mode === 'worker') worker.postMessage(Object.assign({ id: current.id, type: 'search' }, msg));
      else runLocal(current, msg);
      return promise;
    },

    cancel
  };

  let worker = null;
  let mode = null;
  let seq = 0;
  let current = null;

  function finish() {
    current = null;
    Engine.busy = false;
  }

  function ensure() {
    if (mode) return mode;
    if (typeof Worker === 'undefined' || location.protocol === 'file:') {
      mode = 'local';
    } else {
      try {
        worker = new Worker('js/worker.js');
        worker.onmessage = e => {
          const msg = e.data;
          if (!current || msg.id !== current.id) return;
          if (msg.type === 'info') current.onInfo(msg.info);
          else if (msg.type === 'done') current.done(msg.result);
          else if (msg.type === 'error') fallback();
        };
        worker.onerror = () => fallback();
        mode = 'worker';
      } catch (e) {
        mode = 'local';
      }
    }
    Engine.mode = mode;
    return mode;
  }

  // Worker 不可用：放弃线程，把同一个请求改放到主线程重跑，对调用方透明
  function fallback() {
    const job = current;
    terminate();
    mode = 'local';
    Engine.mode = mode;
    if (!job) return;
    runLocal(job, job.msg);
  }

  function terminate() {
    if (worker) {
      worker.terminate();
      worker = null;
    }
    if (mode === 'worker') mode = null;
  }

  function cancel() {
    if (!current) return;
    const job = current;
    current = null;
    Engine.busy = false;
    job.fail(CANCELLED);
    if (mode === 'worker') terminate();
  }

  function runLocal(job, msg) {
    const B = XQ.board;
    const st = B.createState();
    st.sq.set(msg.sq);
    st.side = msg.side;
    B.refreshKings(st);
    B.hashAll(st);
    const S = XQ.search;
    S.start({ state: st, multiPv: msg.multiPv, timeMs: msg.timeMs, depth: 64, history: msg.history });
    const tick = () => {
      if (current !== job) return;
      try {
        const t0 = performance.now();
        let status;
        do status = S.step();
        while (status !== 'done' && performance.now() - t0 < 40);
        const update = S.takeUpdate();
        if (update) job.onInfo(update);
        if (status === 'done') job.done(S.getResult());
        else setTimeout(tick, 0);
      } catch (e) {
        job.fail(e instanceof Error ? e : new Error(String(e)));
      }
    };
    tick();
  }

  XQ.Engine = Engine;
  XQ.Engine.CANCELLED = CANCELLED;
})(typeof window !== 'undefined' ? window : globalThis);
