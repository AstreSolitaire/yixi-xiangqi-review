/* 弈析 · 中国象棋复盘助手 — 引擎客户端
 * 两种后端：
 *   1. 外部引擎（皮卡鱼等 UCI 引擎）：由本地服务托管，需在设置里启用且本机有引擎文件；
 *   2. 内置引擎：优先放到 Web Worker（界面不卡顿），不可用时退回主线程分片搜索。
 * 同一时刻只跑一个搜索：新的请求会终止上一个。 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const CANCELLED = { cancelled: true };

  const Engine = {
    mode: 'none', // external | worker | local
    busy: false,
    name: '',        // 外部引擎名称（如 “Pikafish 2025-06-27”）
    config: { mode: 'auto', path: '', threads: 0 }, // mode: auto | external | builtin
    externalError: '', // 外部引擎不可用的原因（界面上提示用）
    probed: false,

    /* 设置里选了哪种引擎；外部引擎是否可用由 probe() 查本地服务得知 */
    configure(cfg) {
      this.config = Object.assign({ mode: 'auto', path: '', threads: 0 }, cfg || {});
      this.probed = false;
      this.externalError = '';
      this.mode = 'none'; // 换了引擎，之前那次搜索用的后端不再代表当前设置
      return this;
    },

    /* 下一次搜索实际会用哪种引擎（界面显示用，避免沿用上一次的旧状态） */
    labelMode() {
      if (this.config.mode === 'builtin') return 'builtin';
      return this.probeInfo && this.probeInfo.available ? 'external' : 'builtin';
    },

    /* 查询本地服务有没有可用的外部引擎；返回 { available, exe, source, name } */
    async probe(force) {
      if (this.probed && !force) return this.probeInfo;
      this.probed = true;
      this.probeInfo = { available: false };
      const Store = XQ.Store;
      if (!Store || Store.mode !== 'server') {
        this.externalError = '浏览器直连模式无法调用外部引擎，请用安装版或“启动弈析.bat”';
        return this.probeInfo;
      }
      try {
        const q = this.config.path ? '?path=' + encodeURIComponent(this.config.path) : '';
        const r = await fetch('api/engine/status' + q, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
        const info = await r.json();
        this.probeInfo = info;
        if (!info.available) this.externalError = this.config.path ? '设置里的引擎路径无效' : '本机没有找到皮卡鱼引擎';
      } catch (e) {
        this.externalError = '无法联系本地服务：' + e.message;
      }
      return this.probeInfo;
    },

    /* 这次要不要用外部引擎 */
    async useExternal() {
      if (this.config.mode === 'builtin') return false;
      const info = await this.probe();
      return !!(info && info.available);
    },


    /* req: { position, side?, multiPv, timeMs, history: [[key, lock], ...] }
     * 返回 Promise<{ lines: [{ move, score, depth, pv }], depth, nodes, elapsed, mate, inCheck }>，score 为红方视角 */
    analyze(req, onInfo) {
      cancel();
      const useExt = this.config.mode !== 'builtin' && this.probeInfo && this.probeInfo.available;
      if (useExt) {
        return analyzeExternal(req).catch(e => {
          if (e === CANCELLED) throw e;
          // 局面数据本身有问题：报给调用方，但不要因此把外部引擎判为不可用
          if (/^局面数据无效/.test(e.message)) throw e;
          // 外部引擎中途出问题：记住原因，改回内置引擎把这一手算完
          Engine.externalError = e.message;
          if (Engine.probeInfo) Engine.probeInfo.available = false;
          cancel();
          return Engine.analyzeBuiltin(req, onInfo);
        });
      }
      return Engine.analyzeBuiltin(req, onInfo);
    },

    analyzeBuiltin(req, onInfo) {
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
  let extAbort = null;

  /* 外部引擎：把局面交给本地服务，由它托管引擎进程 */
  async function analyzeExternal(req) {
    const B = XQ.board;
    const st = B.copyState(req.position.st);
    const side = req.side || req.position.side;
    if (st.side !== side) st.side = side; // “假设轮到另一方走”
    const fen = B.toFEN(st);
    const ctrl = new AbortController();
    extAbort = ctrl;
    Engine.busy = true;
    Engine.mode = 'external';
    try {
      const r = await fetch('api/engine/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fen, multiPv: req.multiPv || 3, timeMs: req.timeMs || 1000, path: Engine.config.path || '' }),
        signal: ctrl.signal
      });
      const data = await r.json().catch(() => ({ error: { message: '引擎返回的内容无法解析（HTTP ' + r.status + '）' } }));
      if (data.error) throw new Error(data.error.message);
      if (data.engine) Engine.name = data.engine;
      return {
        engine: data.engine,
        lines: (data.lines || []).map((l, i) => ({ move: l.move, score: l.score, depth: l.depth, pv: l.pv, rank: i })),
        depth: data.depth || 0,
        nodes: data.nodes || 0,
        elapsed: data.elapsed || 0,
        mate: false,
        inCheck: false
      };
    } catch (e) {
      if (e && e.name === 'AbortError') throw CANCELLED;
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      if (extAbort === ctrl) extAbort = null;
      Engine.busy = false;
    }
  }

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
    if (extAbort) {
      const ctrl = extAbort;
      extAbort = null;
      ctrl.abort();
      // 通知本地服务停掉引擎搜索，省得白算
      fetch('api/engine/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
      Engine.busy = false;
    }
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
