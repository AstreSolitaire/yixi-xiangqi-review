/* 弈析 · 中国象棋复盘助手 — 开局库
 * 数据来自 xqipu.com 的棋谱：按局面统计大师对局里大家都怎么走（见 tools/build-book.js）。
 * 只用来给候选着法补充“谱着”信息；是否采用仍由使用者判断。 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const B = XQ.board;

  /* ICCS（h2e2）→ 本程序的着法编码；h 为纵线 a~i，数字为横线 0~9（红方底线为 0） */
  const iccsToSq = s => (9 - Number(s[1])) * 9 + (s.charCodeAt(0) - 97);
  const iccsToMove = s => (/^[a-i][0-9][a-i][0-9]$/.test(s) ? B.mkMove(iccsToSq(s.slice(0, 2)), iccsToSq(s.slice(2, 4))) : -1);

  const Book = {
    entries: null,   // Map: "key:lock" -> { name, moves: [{ move, iccs, weight, games, share }], total }
    meta: null,
    loading: null,

    /* 读取数据文件；失败时静默返回 false，界面照常只用引擎 */
    load() {
      if (this.entries) return Promise.resolve(true);
      if (this.loading) return this.loading;
      this.loading = fetch('data/opening-book.json', { cache: 'no-cache' })
        .then(r => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
        .then(data => {
          const map = new Map();
          for (const e of data.positions || []) {
            map.set(e.k, {
              name: e.n || '',
              fen: e.f || '',
              weight: e.w || 0,
              games: e.g || 0,
              moves: (e.m || []).map(([iccs, weight, games, share]) => ({
                iccs, weight, games, share, move: iccsToMove(iccs)
              })).filter(m => m.move >= 0)
            });
          }
          this.entries = map;
          this.meta = { games: data.games || 0, positions: map.size, day: data.generatedAt || '' };
          return true;
        })
        .catch(() => {
          this.entries = new Map();
          return false;
        });
      return this.loading;
    },

    /* 返回这个局面的谱着信息：{ name, games, moves: [{move, chinese, share, games}], weight } 或 null */
    lookup(pos) {
      if (!this.entries || !pos) return null;
      const entry = this.entries.get(pos.key + ':' + pos.lock);
      if (!entry) return null;
      const N = XQ.notation;
      const moves = entry.moves
        .filter(m => pos.isLegal(m.move))
        .map(m => ({ move: m.move, chinese: N.moveToChinese(pos.st.sq, pos.side, m.move), share: m.share, games: m.games, weight: m.weight }));
      if (!moves.length) return null;
      return { name: entry.name, games: entry.games, moves, weight: entry.weight };
    },

    /* 是否是这个局面的主要谱着（用来标记“谱”字） */
    isMain(pos, move) {
      const info = this.lookup(pos);
      if (!info) return 0;
      const i = info.moves.findIndex(m => m.move === move);
      return i === 0 && info.moves[0].share >= 25 ? info.moves[0].share : 0;
    }
  };

  XQ.Book = Book;
})(typeof window !== 'undefined' ? window : globalThis);
