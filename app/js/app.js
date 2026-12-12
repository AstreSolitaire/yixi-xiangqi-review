/* 弈析 · 中国象棋复盘助手 — 界面控制 */
(function () {
  'use strict';
  const XQ = window.XQ;
  const B = XQ.board, N = XQ.notation, U = XQ.util, R = XQ.record, Store = XQ.Store, Engine = XQ.Engine, Analysis = XQ.Analysis, LLM = XQ.LLM;
  const Desktop = window.yixiDesktop || null;
  const RED = B.RED, BLACK = B.BLACK;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = U.escapeHtml;
  const sideId = side => (side > 0 ? 'red' : 'black');
  const sideOf = id => (id === 'red' ? RED : BLACK);
  // 用字符串生成一个真实的元素（挂到页面上以后仍然可以用 $(sel, el) 查找里面的内容）
  const html = str => {
    const box = document.createElement('div');
    box.innerHTML = str.trim();
    return box;
  };

  const DEFAULTS = {
    multiPv: 3, liveTime: 800, autoLive: true, autoAnalyze: true, analysisTime: 400, showHints: true,
    engineMode: 'auto', enginePath: '', showBook: true,
    apiPreset: LLM.PRESETS[0].id, apiBaseUrl: LLM.PRESETS[0].baseUrl, apiModel: LLM.PRESETS[0].model,
    apiKey: '', rememberKey: true, apiExtra: ''
  };

  const App = {
    game: new R.Game(),
    ply: 0,              // 正在查看第几着之后的局面（0 = 开局局面）
    flipped: false,
    selected: -1,        // 选中的棋子
    targets: [],         // 选中棋子可走的着法
    preview: null,       // 在棋盘上预演的引擎变化
    previewInfo: null,   // 预演局面的引擎分析（与棋局本身的分析互不影响）
    editing: null,       // 摆局
    settings: Object.assign({}, DEFAULTS),
    live: { red: null, black: null }, // 当前局面下双方的实时分析结果
    token: null,         // 进行中的整局分析
    playTimer: null,
    coachAbort: null,
    library: []
  };
  const liveCache = new Map(); // 局面 + 行棋方 → 实时分析结果
  let board = null, graph = null, liveTimer = 0, saveTimer = 0, liveSeq = 0, previewSeq = 0;

  /* ================================================================ 初始化 */
  async function init() {
    await Store.init();
    const saved = await Store.get('settings', null);
    if (saved && typeof saved === 'object') App.settings = Object.assign({}, DEFAULTS, saved);
    App.library = (await Store.get('library', [])) || [];

    board = new XQ.BoardUI($('#board'), { onTap: onSquareTap });
    graph = new XQ.EvalGraph($('#eval-graph'), { onSeek: ply => goTo(ply) });
    bind();
    syncSettingsUI();
    Engine.configure({ mode: App.settings.engineMode, path: App.settings.enginePath });
    // 开局库和外部引擎都要联网/读文件，失败不影响其他功能
    XQ.Book.load().then(ok => {
      if (ok) render();
    });
    await Engine.probe();
    render();
    layoutBoard();
    window.addEventListener('resize', layoutBoard);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(layoutBoard).observe($('#board-wrap'));
    if (Desktop && Desktop.isSmoke) {
      // 自检只跑内置引擎，避免依赖本机是否装了外部引擎
      Engine.configure({ mode: 'builtin' });
      return smokeTest().finally(() => Desktop.ready());
    }
    // 浏览器模式下，本地服务靠这个心跳判断界面是否还开着（见 lib/start.js）
    else if (Store.mode === 'server') setInterval(() => fetch('api/ping', { cache: 'no-store' }).catch(() => {}), 60000);
    scheduleLive(); // 一打开就给出开局局面下双方的候选着法
  }

  /* 冒烟测试（设置环境变量 YIXI_SMOKE 后启动）：在真实的桌面环境里自检引擎线程、本地服务、界面和示例棋谱，
   * 把结果交给主进程，由它决定退出码。 */
  async function smokeTest() {
    const out = { ok: false, checks: {} };
    const c = out.checks;
    try {
      const info = Desktop.getInfo ? await Desktop.getInfo() : null;
      c.desktop = !!(info && info.desktop);
      c.version = info && info.version;
      c.store = Store.mode;
      c.pieces = document.querySelectorAll('#board .piece').length;
      const res = await Engine.analyze({ position: App.game.positionAt(0), multiPv: 3, timeMs: 700, history: [] });
      c.engine = Engine.mode;
      c.lines = res.lines.length;
      c.first = res.lines[0] ? N.moveToICCS(res.lines[0].move) : '';
      c.depth = res.lines[0] ? res.lines[0].depth : 0;
      const samples = XQ.SAMPLES || [];
      c.samples = samples.length;
      const bookLoaded = await XQ.Book.load();
      c.book = bookLoaded && XQ.Book.entries ? XQ.Book.entries.size : 0; // 开局库数据是否随程序一起打包
      const game = R.parseGameText(samples[0] ? samples[0].text : '').game;
      c.sampleMoves = game.length;
      App.game = game;
      App.ply = game.length;
      renderBoard();
      c.piecesAfter = document.querySelectorAll('#board .piece').length;
      out.ok = c.desktop && c.store === 'server' && c.pieces === 32 && c.engine === 'worker' && c.lines === 3 && c.depth >= 6 &&
        c.samples >= 6 && c.sampleMoves === 18 && c.piecesAfter === 32 && c.book > 100;
    } catch (e) {
      out.error = e && e.message ? e.message : String(e);
    }
    if (Desktop.smoke) Desktop.smoke(out);
  }

  /* ================================================================ 当前显示的局面 */
  /* 离开预演：丢掉预演状态与进行中的预演分析 */
  function clearPreview() {
    previewSeq++;
    App.preview = null;
    App.previewInfo = null;
    App.selected = -1;
    App.targets = [];
  }

  function previewPosition() {
    const pv = App.preview;
    let pos = pv.base; // base 已按“轮到哪一方”换好行棋方
    for (let i = 0; i < pv.index; i++) pos = pos.apply(pv.pv[i]);
    return pos;
  }
  const viewPosition = () => (App.preview ? previewPosition() : App.game.positionAt(App.ply));

  /* ================================================================ 渲染 */
  function render() {
    renderBoard();
    renderMoves();
    renderStatus();
    renderInfo();
    renderEngine();
    renderPreviewBar();
    renderMoments();
    renderApiStatus();
    graph.setData(App.game.analysis || null); // 走子、悔棋、截断棋谱后分析结果会失效，局势图随之更新或清空
    graph.setCursor(App.ply);
  }

  function renderBoard() {
    if (App.editing || !board) return; // 摆局对话框里有自己的棋盘
    if (App.preview) {
      const pv = App.preview;
      const pos = previewPosition();
      const prev = pv.index > 0 ? pv.pv[pv.index - 1] : pv.basePly > 0 ? App.game.moves[pv.basePly - 1].move : null;
      const next = pv.index < pv.pv.length ? pv.pv[pv.index] : null;
      board.setState({
        position: pos,
        last: prev ? [B.moveFrom(prev), B.moveTo(prev)] : null,
        selected: App.selected,
        targets: App.settings.showHints ? App.targets : [],
        checkSq: pos.inCheck() ? pos.st.ks[B.sideIdx(pos.side)] : -1,
        arrow: next ? { from: B.moveFrom(next), to: B.moveTo(next) } : null
      });
      return;
    }
    const pos = App.game.positionAt(App.ply);
    const last = App.ply > 0 ? App.game.moves[App.ply - 1].move : null;
    board.setState({
      position: pos,
      last: last ? [B.moveFrom(last), B.moveTo(last)] : null,
      selected: App.selected,
      targets: App.settings.showHints ? App.targets : [],
      checkSq: pos.inCheck() ? pos.st.ks[B.sideIdx(pos.side)] : -1,
      arrow: null
    });
  }

  function moveCell(i) {
    const m = App.game.moves[i];
    const info = App.game.analysis && App.game.analysis.moves[i];
    const cls = ['mv', sideId(App.game.positions[i].side)];
    if (info) cls.push('t-' + info.type);
    if (i === App.ply - 1) cls.push('cur');
    const label = info && ['best', 'good', 'ok', 'only'].indexOf(info.type) < 0 ? info.label : '';
    if (label) cls.push('tagged');
    const title = info ? `${info.label}　走后 ${U.fmtScore(info.after)}　${U.scoreLabel(info.after)}` : m.comment || '';
    return `<span class="${cls.join(' ')}" data-ply="${i + 1}" title="${esc(title)}">${esc(m.notation)}${label ? `<i>${esc(label)}</i>` : ''}</span>`;
  }

  function renderMoves() {
    const g = App.game, n = g.moves.length;
    const out = [`<li class="round start"><span class="no"></span><span class="mv${App.ply === 0 ? ' cur' : ''}" data-ply="0" title="开局局面">开局</span><span class="mv empty"></span></li>`];
    const startBlack = g.positions[0].side === BLACK;
    const rowStart = i => (i === 0 && startBlack) || i % 2 === (startBlack ? 1 : 0);
    const rowEnd = i => i === n - 1 || (i + 1) % 2 === (startBlack ? 1 : 0);
    for (let i = 0; i < n; i++) {
      if (rowStart(i)) out.push(`<li class="round"><span class="no">${Math.floor((i + (startBlack ? 1 : 0)) / 2) + 1}.</span>${i === 0 && startBlack ? '<span class="mv empty">…</span>' : ''}`);
      out.push(moveCell(i));
      if (rowEnd(i)) out.push('</li>');
    }
    const list = $('#move-list');
    list.innerHTML = out.join('');
    reveal(list, $('.mv.cur', list));
  }

  // 把元素滚动到容器的可见范围内。只滚动容器本身，不用 scrollIntoView（它会连带滚动整个页面）
  function reveal(container, el) {
    if (!el || !container) return;
    const c = container.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (r.top < c.top) container.scrollTop -= c.top - r.top;
    else if (r.bottom > c.bottom) container.scrollTop += r.bottom - c.bottom;
    if (r.left < c.left) container.scrollLeft -= c.left - r.left;
    else if (r.right > c.right) container.scrollLeft += r.right - c.right;
  }

  /* 当前局面的分值（红方视角）；还没有分析结果时为 null */
  function currentEval() {
    if (App.preview) {
      const pi = App.previewInfo;
      if (pi && pi.info && pi.info.lines && pi.info.lines.length) return pi.info.lines[0].score;
      return App.preview.score;
    }
    const a = App.game.analysis;
    if (a && a.evals && a.evals[App.ply] != null) return a.evals[App.ply];
    const live = App.live[sideId(App.game.positionAt(App.ply).side)];
    return live && live.info && live.info.lines && live.info.lines.length ? live.info.lines[0].score : null;
  }

  function renderStatus() {
    const pos = viewPosition();
    const main = $('#status-main'), sub = $('#status-sub');
    main.className = 'status-main ' + sideId(pos.side);
    if (pos.isOver()) main.textContent = (pos.inCheck() ? '绝杀，' : '困毙，') + U.sideName(-pos.side) + '胜';
    else main.textContent = U.sideName(pos.side) + (pos.inCheck() ? '被将军' : '行棋') + (App.preview ? '（预演中）' : '');
    const bits = [];
    const opening = App.game.openingName();
    if (opening) bits.push(opening);
    const ev = currentEval();
    // 已是连杀时，“红方 3 步绝杀”与分数“3步杀”是一回事，只显示前者
    if (ev != null && !App.preview) bits.push(U.isMateScore(ev) ? U.scoreLabel(ev) : `${U.scoreLabel(ev)}（${U.fmtScore(ev)}）`);
    if (!App.preview && App.game.repetitionAt(App.ply)) bits.push('局面已第三次出现');
    sub.textContent = bits.join('　·　');
  }

  function renderInfo() {
    const g = App.game, a = g.analysis;
    $('#red-name').textContent = g.headers.red || '红方';
    $('#black-name').textContent = g.headers.black || '黑方';
    $('#red-acc').textContent = a && a.stats.red.count ? `吻合度 ${a.stats.red.accuracy}%` : '';
    $('#black-acc').textContent = a && a.stats.black.count ? `吻合度 ${a.stats.black.accuracy}%` : '';
    const pos = viewPosition();
    $('#player-red').classList.toggle('to-move', !pos.isOver() && pos.side === RED);
    $('#player-black').classList.toggle('to-move', !pos.isOver() && pos.side === BLACK);
    const meta = [g.startFen ? '摆局' : g.length ? `${Math.ceil(g.length / 2)} 回合` : '新对局'];
    if (g.headers.event) meta.push(g.headers.event);
    if (g.headers.date) meta.push(g.headers.date);
    if (g.headers.result && g.headers.result !== '*') meta.push(R.RESULT_TEXT[g.headers.result]);
    $('#game-meta').textContent = meta.join(' · ');
    const ev = currentEval();
    const p = U.barProb(ev);
    $('#evalbar-red').style.height = (p * 100).toFixed(1) + '%';
    const redSide = p >= 0.5;
    const pct = Math.round((redSide ? p : 1 - p) * 100);
    $('#evalbar-text').textContent = ev == null ? '—' : (redSide ? '红 ' : '黑 ') + pct + '%';
    $('#evalbar-text').className = ev == null ? '' : redSide ? 'lead-red' : 'lead-black';
  }

  /* 某一方在当前局面的候选着法：预演时用预演局面的分析；否则优先用整局分析的结果，其次实时分析 */
  function linesFor(side) {
    if (App.preview) {
      const vp = previewPosition();
      const pi = App.previewInfo;
      if (pi && pi.key === vp.key + ':' + vp.lock && pi.side === side) {
        if (pi.error) return { error: pi.error };
        return pi.info ? { source: 'preview', info: pi.info, final: true } : {};
      }
      return {};
    }
    const ply = App.ply, a = App.game.analysis, pos = App.game.positionAt(ply);
    if (a && a.points && a.points[ply] && pos.side === side) return { source: 'game', info: a.points[ply], final: true };
    const live = App.live[sideId(side)];
    if (live && live.info) return { source: 'live', info: live.info, final: !!live.final };
    if (live && live.error) return { error: live.error };
    return {};
  }

  function renderEngine() {
    if (!$('#lines-red')) return;
    // 只给当前走棋的一方出着法：另一方要等轮到它走时再算
    const moving = viewPosition().side;
    for (const side of [RED, BLACK]) {
      const block = $('#block-' + sideId(side));
      if (block) block.hidden = side !== moving;
    }
    renderSide(moving);
    const el = $('#engine-status');
    const external = Engine.labelMode() === 'external';
    const fellBack = !external && Engine.externalError && App.settings.engineMode !== 'builtin';
    el.textContent = App.token ? '正在分析整局…'
      : Engine.busy && !App.preview ? '引擎思考中…'
      : external ? '外部引擎：' + (Engine.name || '皮卡鱼')
      : fellBack ? '内置引擎就绪（外部引擎不可用）'
      : Engine.mode === 'local' ? '内置引擎就绪（兼容模式）'
      : '内置引擎就绪';
    el.title = external ? '由本地服务托管的 UCI 引擎，可在“设置 → 引擎”中切换'
      : Engine.externalError ? '外部引擎不可用：' + Engine.externalError : '';
    $('#btn-analyze-now').disabled = !!App.token || !!App.preview;
  }

  function renderSide(side) {
    const id = sideId(side);
    const box = $('#lines-' + id);
    const pos = viewPosition();
    const data = linesFor(side);
    const toMove = pos.side === side;
    $('#turn-' + id).textContent = pos.isOver() ? '对局结束' : '轮到走棋';
    $('#block-' + id).classList.toggle('active', toMove && !pos.isOver());
    if (pos.isOver() && toMove) {
      box.innerHTML = `<div class="hint">${pos.inCheck() ? '已被绝杀' : '已被困毙'}，无子可走</div>`;
      return;
    }
    if (data.error) {
      box.innerHTML = `<div class="hint">${esc(data.error)}</div>`;
      return;
    }
    const info = data.info;
    if (!info || !info.lines || !info.lines.length) {
      const why = App.token ? '整局分析进行中，稍后显示'
        : App.preview ? (Engine.busy ? '正在分析预演局面' : '可直接在棋盘上走子继续推演，按 Esc 退出')
        : Engine.busy ? '等待分析' : '可点击下方“分析此局面”';
      box.innerHTML = (toMove ? bookRow(pos) : '') + `<div class="hint${Engine.busy || App.token ? ' busy' : ''}">${why}</div>`;
      return;
    }
    const pv = App.preview;
    // 预演时变化要从预演局面开始翻译，否则着法会对不上、显示不出名字
    const from = pv ? previewPosition() : null;
    const items = info.lines.map((l, i) => {
      const names = Analysis.describePv(App.game, App.ply, l.pv, 12, side, from);
      const on = pv && pv.side === side && pv.rank === i;
      // 分值按走棋方视角显示（+ 表示这一方好），与“谁排在上面”一致
      return `<div class="line ${id}${on ? ' previewing' : ''}" data-side="${id}" data-rank="${i}" title="点击在棋盘上预演这条变化">
        <div class="line-top"><span class="rank">${i + 1}</span><span class="mvn">${esc(names[0] || '')}</span><span class="score">${esc(U.fmtScore(l.score * side))}<span class="depth">深度 ${l.depth}</span></span></div>
        <div class="pv">${esc(names.join('　'))}</div></div>`;
    });
    const src = data.source === 'game' ? '来自整局分析' : data.source === 'preview' ? '预演局面分析' : data.final ? '引擎分析' : '计算中';
    const foot = `<div class="hint">${src} · 深度 ${info.depth}${info.nodes ? ' · ' + U.fmtNum(info.nodes) + ' 节点' : ''} · 分值以${side > 0 ? '红' : '黑'}方视角</div>`;
    box.innerHTML = (toMove ? bookRow(pos) : '') + items.join('') + foot;
  }

  /* 开局谱：这个局面在收录的大师对局里大家怎么走（数据见 tools/build-book.js） */
  function bookRow(pos) {
    if (App.settings.showBook === false || !XQ.Book || !XQ.Book.entries) return '';
    const info = XQ.Book.lookup(pos);
    // 只有一盘棋走过的局面算不上“大家都这么走”，不显示
    if (!info || info.games < 2) return '';
    const chips = info.moves.slice(0, 5).map(m =>
      `<button class="book-mv" data-move="${m.move}" title="在棋盘上预演这一着（${m.games} 盘走过）">${esc(m.chinese)}<i>${m.share}%</i></button>`
    ).join('');
    // 开局局面还谈不上具体开局，不显示名称；很长的变例名只显示开头，完整名称放在提示里
    const board = B.toFEN(pos.st).split(' ')[0];
    const initial = board === B.INITIAL_FEN.split(' ')[0];
    const fullName = (info.name || '').replace(/^[A-E]\d{2}\s+/, '');
    const shortName = fullName.length > 14 ? fullName.slice(0, 14) + '…' : fullName;
    const name = shortName && !initial ? `<span class="book-name" title="${esc(fullName)}">${esc(shortName)}</span>` : '';
    const games = `<span class="book-games">${info.games} 盘</span>`;
    return `<div class="book-row"><span class="book-title">开局谱</span>${name}${chips}${games}</div>`;
  }

  function renderPreviewBar() {
    const bar = $('#preview-bar'), pv = App.preview;
    if (!pv) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const names = Analysis.describePv(App.game, pv.basePly, pv.pv, 40, pv.side, pv.base);
    $('#preview-pv').innerHTML = names.map((t, i) => `<span class="${i < pv.index ? 'done' : i === pv.index ? 'now' : ''}">${esc(t)}</span>`).join('');
    const now = $('#preview-pv .now');
    if (now) reveal($('#preview-pv'), now);
    $('#btn-preview-play').disabled = App.game.positionAt(pv.basePly).side !== pv.side;
  }

  function renderMoments() {
    const host = $('#moments-list');
    const report = Analysis.report(App.game);
    if (!report) {
      host.innerHTML = `<div class="placeholder">${App.token ? '正在分析整局，复盘要点会逐步出现。' : '分析整局后，这里会列出关键着法与双方吻合度。'}</div>`;
      return;
    }
    const acc = `<div class="acc-row">
      <div class="acc red"><b>${report.played.red ? report.accuracy.red + '%' : '—'}</b><small>红方吻合度</small></div>
      <div class="acc black"><b>${report.played.black ? report.accuracy.black + '%' : '—'}</b><small>黑方吻合度</small></div></div>` +
      (App.token ? '<div class="note">整局分析进行中，以下只包含已经分析过的部分。</div>' : '');
    if (!report.moments.length) {
      host.innerHTML = acc + `<div class="placeholder">${App.token ? '分析进行中……' : '整盘棋没有明显的失误，双方都下得不错。'}</div>`;
      return;
    }
    host.innerHTML = acc + '<div class="moments-list">' + report.moments.map(m => {
      const cls = ['moment']; if (m.ply === App.ply - 1) cls.push('cur');
      return `<div class="${cls.join(' ')}" data-ply="${m.ply + 1}">
        <span class="who">第 ${m.round} 回合</span><span class="glyph ${m.side > 0 ? 'red' : 'black'}">${m.side > 0 ? '帥' : '將'}</span>
        <span>${esc(m.notation)}　<em style="color:var(--muted);font-style:normal">${U.fmtScore(m.before)} → ${U.fmtScore(m.after)}</em></span>
        <span class="tag t-${m.type}">${esc(m.label)}</span></div>`;
    }).join('') + '</div>';
  }

  function layoutBoard() {
    const wrap = $('#board-wrap');
    if (!wrap || !board) return;
    const ratio = XQ.BoardUI.RATIO || 0.9;
    const w = Math.max(200, Math.min(wrap.clientWidth, wrap.clientHeight * ratio));
    const el = $('#board');
    el.style.width = w + 'px';
    el.style.height = w / ratio + 'px';
    $('.evalbar').style.height = w / ratio + 'px';
    board.layout();
  }

  /* ================================================================ 导航与走子 */
  function goTo(ply) {
    stopAutoPlay();
    App.ply = U.clamp(ply | 0, 0, App.game.length);
    App.selected = -1;
    App.targets = [];
    clearPreview();
    App.live = { red: null, black: null };
    render();
    scheduleLive();
  }

  function stopAutoPlay() {
    if (App.playTimer) clearInterval(App.playTimer);
    App.playTimer = null;
    const btn = $('#btn-play');
    if (btn) btn.textContent = '▶';
  }

  function toggleAutoPlay() {
    if (App.playTimer) return stopAutoPlay();
    if (App.ply >= App.game.length) {
      App.ply = 0;
      App.preview = null;
    }
    App.playTimer = setInterval(() => {
      if (App.ply >= App.game.length) return stopAutoPlay();
      App.ply++;
      App.live = { red: null, black: null };
      render();
    }, 850);
    $('#btn-play').textContent = '⏸';
  }

  function toggleFlip() {
    App.flipped = !App.flipped;
    board.setFlipped(App.flipped);
    $('.evalbar').classList.toggle('flipped', App.flipped);
  }

  function undo() {
    if (!App.game.length) return;
    if (App.ply >= App.game.length) App.game.truncate(App.game.length - 1);
    goTo(App.ply - 1);
  }

  function onSquareTap(sq) {
    // 预演时也能落子：在预演的这个局面上继续推演，引擎会给这个局面单独分析
    if (App.preview) {
      const pos = previewPosition();
      if (pos.isOver()) return;
      if (App.selected >= 0 && App.targets.indexOf(B.mkMove(App.selected, sq)) >= 0) return previewPlay(B.mkMove(App.selected, sq));
      const pc = pos.piece(sq);
      if (pc !== 0 && (pc > 0) === (pos.side > 0)) {
        App.selected = sq;
        App.targets = pos.legalMoves().filter(x => B.moveFrom(x) === sq);
      } else {
        App.selected = -1;
        App.targets = [];
      }
      render();
      return;
    }
    const pos = App.game.positionAt(App.ply);
    if (pos.isOver()) return;
    if (App.selected >= 0 && App.targets.indexOf(B.mkMove(App.selected, sq)) >= 0) return playMove(B.mkMove(App.selected, sq));
    const pc = pos.piece(sq);
    if (pc !== 0 && (pc > 0) === (pos.side > 0)) {
      App.selected = sq;
      App.targets = pos.legalMoves().filter(x => B.moveFrom(x) === sq);
    } else {
      App.selected = -1;
      App.targets = [];
    }
    renderBoard();
  }

  async function playMove(m) {
    clearPreview();
    if (App.ply < App.game.length) {
      if (App.game.moves[App.ply].move === m) return goTo(App.ply + 1); // 与棋谱里已有着法相同：直接前进
      const ok = await confirmBox(`从第 ${App.ply} 着之后另走变化，会删除其后的 ${App.game.length - App.ply} 着。确定吗？`, { okText: '删除并走出这一着', danger: true });
      if (!ok) return;
      App.game.truncate(App.ply);
    }
    try {
      App.game.play(m);
    } catch (e) {
      toast('这一着不符合规则', 'error');
      render();
      return;
    }
    App.selected = -1;
    App.targets = [];
    App.ply = App.game.length;
    App.live = { red: null, black: null };
    stopAutoPlay();
    // 走成绝杀或困毙时，顺手把结果记到对局信息里
    const end = App.game.statusAt(App.game.length);
    if (end.over) App.game.headers.result = end.winner === 'red' ? '1-0' : '0-1';
    render();
    scheduleLive();
  }

  /* ================================================================ 预演引擎变化 */
  function startPreview(id, rank) {
    const data = linesFor(sideOf(id));
    const line = data.info && data.info.lines[rank];
    if (!line) return;
    // 已经在预演中：从当前预演局面接着推演（点击候选着法，相当于换成这一路变化继续看）
    const base = App.preview ? previewPosition() : App.game.positionAt(App.ply).withSide(sideOf(id));
    App.preview = { basePly: App.ply, base, side: sideOf(id), rank, pv: line.pv.slice(), score: line.score, index: 0 };
    App.previewInfo = null;
    App.selected = -1;
    App.targets = [];
    render();
    analyzePreview();
  }

  /* 预演一着开局谱着法（只有一步，可以在棋盘上逐步前进） */
  function startBookPreview(move) {
    const pos = App.preview ? previewPosition() : App.game.positionAt(App.ply);
    if (!pos.isLegal(move)) return;
    App.preview = { basePly: App.ply, base: pos, side: pos.side, rank: -1, pv: [move], score: App.preview ? App.preview.score : null, index: 0 };
    App.previewInfo = null;
    App.selected = -1;
    App.targets = [];
    render();
    analyzePreview();
  }

  /* 预演时在棋盘上走一着：顺着引擎变化前进，或者另走一着（截断后面的变化），然后分析新局面 */
  function previewPlay(move) {
    const pv = App.preview;
    if (!pv) return;
    const pos = previewPosition();
    if (!pos.isLegal(move)) return;
    if (pv.index < pv.pv.length && pv.pv[pv.index] === move) {
      pv.index += 1;
    } else {
      pv.pv = pv.pv.slice(0, pv.index).concat([move]);
      pv.index = pv.pv.length;
    }
    App.selected = -1;
    App.targets = [];
    App.previewInfo = null;
    render();
    analyzePreview();
  }

  /* 分析预演局面（与棋局本身的分析分开存放，退出预演就丢弃） */
  async function analyzePreview() {
    const pv = App.preview;
    if (!pv) return;
    const pos = previewPosition();
    const key = pos.key + ':' + pos.lock;
    if (pos.isOver()) {
      App.previewInfo = null;
      render();
      return;
    }
    const seq = ++previewSeq;
    App.previewInfo = null;
    render();
    try {
      const res = await Engine.analyze({
        position: pos,
        multiPv: App.settings.multiPv,
        timeMs: App.settings.liveTime,
        history: historyUntil(App.ply)
      });
      if (seq !== previewSeq || !App.preview) return;
      App.previewInfo = { key, side: pos.side, info: { depth: res.depth, nodes: res.nodes, lines: res.lines } };
      if (res.lines.length) App.preview.score = res.lines[0].score;
    } catch (e) {
      if (seq !== previewSeq || !App.preview || e === Engine.CANCELLED) return;
      App.previewInfo = { key, side: pos.side, error: '分析失败：' + (e && e.message ? e.message : e) };
    }
    render();
  }

  function stepPreview(d) {
    const pv = App.preview;
    if (!pv) return;
    const next = U.clamp(pv.index + d, 0, pv.pv.length);
    if (next === pv.index) return;
    pv.index = next;
    App.selected = -1;
    App.targets = [];
    App.previewInfo = null;
    render();
    analyzePreview();
  }
  function exitPreview() {
    if (!App.preview) return;
    clearPreview();
    Engine.cancel();
    render();
    scheduleLive(); // 回到棋局局面，按需重新分析
  }

  /* ================================================================ 实时分析 */
  function historyUntil(ply) {
    const out = [];
    for (let i = 0; i < ply && i < App.game.positions.length; i++) out.push([App.game.positions[i].key, App.game.positions[i].lock]);
    return out;
  }

  function scheduleLive() {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => runLive(false), 160);
  }

  // 分析当前局面的候选着法：只算轮到走棋的一方（另一方轮到它走时再算）
  function runLive(forced) {
    if (App.token || App.editing || App.preview || App.playTimer) return;
    if (!forced && !App.settings.autoLive) return;
    const ply = App.ply, pos = App.game.positionAt(ply), a = App.game.analysis;
    let changed = false;
    for (const side of [pos.side]) {
      if (a && a.points && a.points[ply] && side === pos.side) continue; // 整局分析里已有
      const id = sideId(side);
      const key = `${pos.key}:${pos.lock}:${side}`;
      const cached = liveCache.get(key);
      if (cached) {
        if (App.live[id] !== cached) {
          App.live[id] = cached;
          changed = true;
        }
        continue;
      }
      startLive(pos, side, key, ply);
      return;
    }
    if (changed) {
      renderEngine();
      renderStatus();
      renderInfo();
    }
    if (Engine.busy) Engine.cancel(); // 还在算的已是别的局面，没有意义
  }

  async function startLive(pos, side, key, ply) {
    const id = ++liveSeq, name = sideId(side);
    App.live[name] = null;
    renderEngine();
    const paint = () => {
      renderEngine();
      renderStatus();
      renderInfo();
    };
    try {
      const res = await Engine.analyze(
        { position: pos, side, multiPv: App.settings.multiPv, timeMs: App.settings.liveTime, history: historyUntil(ply) },
        info => {
          if (id !== liveSeq || App.ply !== ply) return;
          App.live[name] = { key, info, final: false };
          paint();
        }
      );
      if (id !== liveSeq) return;
      if (liveCache.size > 240) liveCache.clear();
      liveCache.set(key, { key, info: res, final: true });
      if (App.ply === ply) {
        App.live[name] = liveCache.get(key);
        paint();
        setTimeout(() => runLive(true), 0); // 接着算另一方
      }
    } catch (e) {
      if (e === Engine.CANCELLED || (e && e.cancelled)) return;
      if (id === liveSeq && App.ply === ply) {
        App.live[name] = { key, error: '分析失败：' + (e.message || e) };
        renderEngine();
      }
    }
  }

  /* ================================================================ 整局分析 */
  function setAnalysisUI(running, done, total) {
    $('#btn-analyze').disabled = running;
    $('#btn-cancel-analysis').hidden = !running;
    $('#analysis-speed').disabled = running;
    const box = $('#analysis-progress');
    box.hidden = !running;
    if (running) {
      $('.bar', box).style.width = total ? (done / total) * 100 + '%' : '0%';
      $('span', box).textContent = total ? `分析中 ${done} / ${total}` : '';
    }
  }

  function startAnalysis(opts) {
    if (App.token) return App.token.promise;
    if (!App.game.length) {
      toast('还没有着法：先走几步或导入棋谱');
      return Promise.resolve(null);
    }
    stopAutoPlay();
    Engine.cancel();
    const token = { cancelled: false };
    App.token = token;
    clearPreview();
    App.live = { red: null, black: null };
    setAnalysisUI(true, 0, App.game.length);
    renderEngine();
    token.promise = (async () => {
      try {
        const result = await Analysis.run(App.game, Object.assign({ multiPv: App.settings.multiPv, timeMs: App.settings.analysisTime }, opts), (done, total) => {
          setAnalysisUI(true, done, total);
          graph.setData(App.game.analysis);
          renderMoments();
          renderInfo();
          renderMoves();
          renderEngine();
        }, token);
        toast(result ? '整局分析完成' : '分析结束', result ? 'ok' : '');
        return result;
      } catch (e) {
        if (e === Analysis.CANCELLED || (e && e.cancelled)) toast('已停止分析');
        else toast('分析出错：' + (e.message || e), 'error');
        return null;
      } finally {
        if (App.token === token) App.token = null;
        setAnalysisUI(false);
        render();
        scheduleLive();
      }
    })();
    return token.promise;
  }

  function cancelAnalysis() {
    if (!App.token) return;
    App.token.cancelled = true;
    Engine.cancel();
  }

  /* ================================================================ 载入对局 */
  function loadGame(game, message) {
    stopAutoPlay();
    liveSeq++;
    Engine.cancel();
    App.game = game;
    App.ply = game.length;
    App.selected = -1;
    clearPreview();
    App.live = { red: null, black: null };
    graph.setData(game.analysis || null);
    render();
    if (message) toast(message, 'ok');
    if (!game.analysis && game.length && App.settings.autoAnalyze) {
      switchTab('graph');
      startAnalysis();
    } else {
      scheduleLive();
    }
  }

  /* ================================================================ 弹窗与提示 */
  // 弹窗可以叠放（例如在棋谱库里弹出删除确认）；关闭时只关掉最上面一个，下面的对话框原样保留
  const modalStack = [];

  function showModal(opts) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    const modal = document.createElement('div');
    modal.className = 'modal' + (opts.wide ? ' wide' : '');
    const head = html(`<div class="modal-head"><h3>${esc(opts.title)}</h3><button class="close" title="关闭 (Esc)">✕</button></div>`);
    const body = document.createElement('div');
    body.className = 'modal-body';
    if (typeof opts.body === 'string') body.innerHTML = opts.body;
    else body.appendChild(opts.body);
    const foot = document.createElement('div');
    foot.className = 'modal-foot';
    const entry = { mask, onClose: opts.onClose };
    const close = () => closeModal(entry);
    for (const a of opts.actions || []) {
      const btn = document.createElement('button');
      btn.className = 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : '');
      if (a.id) btn.id = a.id;
      btn.textContent = a.text;
      btn.disabled = !!a.disabled;
      btn.onclick = async () => {
        if (a.onClick) {
          const keep = await a.onClick();
          if (keep === false) return;
        }
        if (a.keepOpen !== true) close();
      };
      foot.appendChild(btn);
    }
    modal.append(head, body, foot);
    mask.appendChild(modal);
    $('#modal-root').appendChild(mask);
    mask.addEventListener('mousedown', e => {
      if (e.target === mask) close();
    });
    $('.close', head).onclick = close;
    modalStack.push(entry);
    const first = body.querySelector('textarea, input, select');
    if (first && opts.autofocus !== false) first.focus();
    return opts.body;
  }

  // 不传 entry 时关闭最上面的弹窗
  function closeModal(entry) {
    const i = entry ? modalStack.indexOf(entry) : modalStack.length - 1;
    if (i < 0) return;
    const [m] = modalStack.splice(i, 1);
    m.mask.remove();
    if (m.onClose) m.onClose();
  }

  function confirmBox(message, opts) {
    opts = opts || {};
    return new Promise(resolve => {
      let settled = false;
      const done = v => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      showModal({
        title: opts.title || '请确认',
        body: `<div style="padding:4px 0 8px;line-height:1.7">${esc(message)}</div>`,
        autofocus: false,
        actions: [
          { text: '取消', onClick: () => done(false) },
          { text: opts.okText || '确定', primary: !opts.danger, danger: !!opts.danger, onClick: () => done(true) }
        ],
        onClose: () => done(false)
      });
    });
  }

  function toast(message, type) {
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = message;
    $('#toast-root').appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .3s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 320);
    }, type === 'error' ? 5200 : 2600);
  }

  /* ================================================================ 文件读写（桌面版用系统对话框，否则用浏览器下载/选择文件） */
  const TXT_FILTERS = [{ name: '文本棋谱', extensions: ['txt'] }, { name: 'PGN 棋谱', extensions: ['pgn'] }];
  async function saveTextFile(name, content, filters) {
    if (Desktop && Desktop.saveFile) {
      const r = await Desktop.saveFile({ name, content, filters });
      if (r && r.error) throw new Error(r.error);
      return r && r.canceled ? null : r.path;
    }
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return name;
  }
  function pickTextFile() {
    if (Desktop && Desktop.openFile) {
      return Desktop.openFile({ filters: [...TXT_FILTERS, { name: '弈析 JSON 棋谱', extensions: ['json'] }] }).then(r => {
        if (r && r.error) throw new Error(r.error);
        return r && r.canceled ? null : r;
      });
    }
    return new Promise(resolve => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.txt,.pgn,.json,text/plain,application/json';
      input.onchange = async () => {
        const f = input.files && input.files[0];
        resolve(f ? { name: f.name, content: await f.text() } : null);
      };
      input.oncancel = () => resolve(null);
      input.click();
    });
  }

  /* ================================================================ 导入 */
  function importText(text) {
    const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
    if (!raw) return { error: '没有内容' };
    if (raw[0] === '{') {
      try {
        return { game: R.gameFromJSON(JSON.parse(raw)), source: 'JSON 棋谱' };
      } catch (e) {
        return { error: 'JSON 棋谱无法读取：' + e.message };
      }
    }
    const looksFen = /^([a-zA-Z0-9]+\/){9}[a-zA-Z0-9]+(\s|$)/.test(raw) && raw.split('\n').length <= 2 && !/[帅仕相马车炮兵将士象卒車馬砲]/.test(raw);
    if (looksFen) {
      try {
        const pos = B.Position.fromFEN(raw);
        return { game: new R.Game({ startFen: pos.toFEN(), headers: { title: '摆局' } }), source: 'FEN 局面', note: `这是一个摆好的局面，轮到${U.sideName(pos.side)}行棋` };
      } catch (e) {
        return { error: 'FEN 局面无效：' + e.message };
      }
    }
    const parsed = R.parseGameText(raw);
    if (parsed.empty && parsed.warnings.length) return { error: '没有识别出着法：' + parsed.warnings[0] };
    const fromSetup = parsed.game.startFen && !parsed.game.length;
    return {
      game: parsed.game, source: '文本棋谱', warnings: parsed.warnings,
      note: fromSetup ? `这是一个摆好的局面，轮到${U.sideName(parsed.game.positionAt(0).side)}行棋` : ''
    };
  }

  function describeImport(res) {
    if (res.error) return `<span class="warn">${esc(res.error)}</span>`;
    const g = res.game, h = g.headers;
    const named = h.red !== '红方' || h.black !== '黑方';
    const lines = [`已识别：<b>${g.length ? g.length + ' 着' : '空对局'}</b>（${res.source}）　${named ? `红方 ${esc(h.red)}　黑方 ${esc(h.black)}　` : ''}${R.RESULT_TEXT[h.result] || '结果未定'}`];
    const opening = g.openingName();
    if (opening) lines.push('开局：' + esc(opening));
    if (g.startFen) lines.push('从摆好的局面开始');
    if (g.analysis) lines.push('包含引擎分析结果');
    if (res.note) lines.push(esc(res.note));
    let out = lines.join('<br>');
    if (res.warnings && res.warnings.length) out += '<ul>' + res.warnings.map(w => `<li>${esc(w)}</li>`).join('') + '</ul>';
    return out;
  }

  function openImport() {
    let pending = null;
    const samples = XQ.SAMPLES || [];
    const content = html(`
      <div class="tabs-sm">
        <button class="active" data-itab="paste">粘贴文本</button>
        <button data-itab="file">选择文件</button>
        <button data-itab="samples">示例棋谱</button>
      </div>
      <div data-ipane="paste">
        <textarea class="import-box" id="import-text" placeholder="把棋谱粘贴到这里……&#10;支持：标准中文记谱（炮二平五 马8进7）、天天象棋写法（炮2平5）、ICCS 坐标（h2e2）、带 [Event &quot;…&quot;] 头信息的文本；也可以只粘贴一个 FEN 来摆局。"></textarea>
      </div>
      <div data-ipane="file" hidden>
        <div class="placeholder">支持 .txt / .pgn / .json（弈析导出的 JSON 会连同分析结果一起载入）。<br>也可以直接把棋谱文件拖进本窗口。</div>
        <button class="btn" id="btn-pick-file">选择棋谱文件…</button>
      </div>
      <div data-ipane="samples" hidden>
        <div class="sample-list">${samples.map((s, i) => `<div class="sample" data-sample="${i}"><span class="glyph" style="font-family:var(--kai);font-size:24px;color:${s.color || 'var(--red)'}">${s.mark || '帥'}</span><div style="flex:1;min-width:0"><b>${esc(s.name)}</b><small>${esc(s.desc)}</small></div></div>`).join('')}</div>
      </div>
      <div class="import-result" id="import-result" hidden></div>`);
    const update = res => {
      pending = res && !res.error ? res : null;
      const box = $('#import-result', content);
      box.hidden = false;
      box.innerHTML = describeImport(res);
      $('#btn-do-import').disabled = !pending;
    };
    showModal({
      title: '导入棋谱',
      body: content,
      actions: [
        { text: '取消' },
        { text: '载入', id: 'btn-do-import', primary: true, disabled: true, onClick: () => { if (pending) loadGame(pending.game, '已载入棋谱'); } }
      ]
    });
    $$('.tabs-sm button', content).forEach(btn => {
      btn.onclick = () => {
        $$('.tabs-sm button', content).forEach(b => b.classList.toggle('active', b === btn));
        $$('[data-ipane]', content).forEach(p => (p.hidden = p.dataset.ipane !== btn.dataset.itab));
      };
    });
    $('#import-text', content).addEventListener('input', e => update(importText(e.target.value)));
    $('#btn-pick-file', content).onclick = async () => {
      try {
        const file = await pickTextFile();
        if (!file) return;
        $('#import-text', content).value = file.content;
        $$('.tabs-sm button', content).forEach(b => b.classList.toggle('active', b.dataset.itab === 'paste'));
        $$('[data-ipane]', content).forEach(p => (p.hidden = p.dataset.ipane !== 'paste'));
        update(importText(file.content));
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    $$('.sample', content).forEach(el => {
      el.onclick = () => {
        $('#import-text', content).value = samples[+el.dataset.sample].text;
        update(importText($('#import-text', content).value));
        $('#import-result', content).scrollIntoView({ block: 'nearest' });
      };
    });
  }

  /* ================================================================ 保存与棋谱库 */
  function openSave() {
    if (!App.game.length && !App.game.startFen) return toast('还没有着法可保存，先走几步或导入棋谱');
    const g = App.game;
    const base = (g.headers.title || `${g.headers.red}对${g.headers.black} ${g.headers.date}`).replace(/[\\/:*?"<>|\s]+/g, '_');
    const content = html(`
      <div class="field"><span>文件名</span><input type="text" id="save-name" value="${esc(base)}" maxlength="80"></div>
      <div class="field"><span>保存格式</span>
        <select id="save-format">
          <option value="txt">文本棋谱（.txt）— 通用格式，其他象棋软件也能打开</option>
          <option value="json">弈析 JSON（.json）— 连同引擎分析结果一起保存，可原样再导入</option>
        </select></div>
      <div class="field" id="save-style-field"><span>记谱法</span>
        <select id="save-style">
          <option value="cn">标准中文纵线记谱（炮二平五　马8进7）</option>
          <option value="arabic">红方阿拉伯数字（炮2平5　马8进7）</option>
          <option value="iccs">ICCS 坐标（h2e2 h9g7）</option>
        </select></div>
      <div class="note">文件头会写入对局信息（红方、黑方、结果、赛事、日期），可在左侧点“编辑”修改。</div>`);
    const read = () => {
      const format = $('#save-format', content).value;
      const name = ($('#save-name', content).value.trim() || '棋谱') + (format === 'json' ? '.json' : '.txt');
      if (format === 'json') return { format, name, content: JSON.stringify(R.gameToJSON(g), null, 1), filters: [{ name: '弈析 JSON 棋谱', extensions: ['json'] }] };
      return { format, name, content: R.gameToText(g, $('#save-style', content).value), filters: TXT_FILTERS };
    };
    showModal({
      title: '保存棋谱',
      body: content,
      actions: [
        {
          text: '存入棋谱库', keepOpen: true, onClick: async () => {
            await saveToLibrary($('#save-name', content).value.trim() || '未命名对局');
            toast('已存入棋谱库', 'ok');
            return true;
          }
        },
        {
          text: '复制到剪贴板', keepOpen: true, onClick: async () => {
            try {
              await navigator.clipboard.writeText(read().content);
              toast('已复制到剪贴板', 'ok');
            } catch (e) {
              toast('复制失败：' + e.message, 'error');
            }
            return true;
          }
        },
        {
          text: '保存文件', primary: true, onClick: async () => {
            const r = read();
            try {
              const saved = await saveTextFile(r.name, (r.format === 'txt' ? '\uFEFF' : '') + r.content, r.filters);
              if (saved) toast('已保存到 ' + saved, 'ok');
            } catch (e) {
              toast(e.message, 'error');
              return false;
            }
          }
        }
      ]
    });
    $('#save-format', content).onchange = e => {
      $('#save-style-field', content).hidden = e.target.value === 'json';
    };
  }

  async function saveToLibrary(title) {
    const g = App.game;
    // 棋谱库只给最近几盘保留分析数据，避免占用过多空间
    let kept = 0;
    App.library.forEach(e => {
      if (e.data && e.data.analysis) {
        if (kept >= 6) delete e.data.analysis;
        else kept++;
      }
    });
    App.library.unshift({
      id: Date.now(), title, savedAt: new Date().toLocaleString('zh-CN'),
      red: g.headers.red, black: g.headers.black, result: g.headers.result, moves: g.length, data: R.gameToJSON(g)
    });
    if (App.library.length > 100) App.library.length = 100;
    await Store.set('library', App.library);
  }

  function openLibrary() {
    const host = document.createElement('div');
    const paint = () => {
      if (!App.library.length) {
        host.innerHTML = '<div class="placeholder">棋谱库还是空的。下完或分析完一盘棋后，用“保存棋谱 → 存入棋谱库”放进来。</div>';
        return;
      }
      host.innerHTML = '<div class="lib-list">' + App.library.map((e, i) => `<div class="lib-item">
        <div style="min-width:0"><b>${esc(e.title)}</b><br><small>${esc(e.red)} 对 ${esc(e.black)} · ${e.moves} 着 · ${R.RESULT_TEXT[e.result] || '未定'} · ${esc(e.savedAt)}${e.data && e.data.analysis ? ' · 含分析' : ''}</small></div>
        <div class="row"><button class="btn sm" data-load="${i}">载入</button><button class="btn sm danger" data-del="${i}">删除</button></div></div>`).join('') + '</div>';
    };
    paint();
    host.addEventListener('click', async e => {
      if (e.target.dataset.load != null) {
        try {
          const game = R.gameFromJSON(App.library[+e.target.dataset.load].data);
          closeModal();
          loadGame(game, '已从棋谱库载入');
        } catch (err) {
          toast(err.message, 'error');
        }
      } else if (e.target.dataset.del != null) {
        const index = +e.target.dataset.del;
        const ok = await confirmBox('从棋谱库删除这盘棋？删除后无法恢复。', { okText: '删除', danger: true });
        if (ok) {
          App.library.splice(index, 1);
          await Store.set('library', App.library);
          paint();
        }
      }
    });
    showModal({ title: '棋谱库', body: host, wide: true, autofocus: false, actions: [{ text: '关闭' }] });
  }

  /* ================================================================ 编辑对局信息 */
  function openInfo() {
    const h = App.game.headers;
    const content = html(`
      <div class="field"><span>标题</span><input type="text" id="info-title" value="${esc(h.title)}" maxlength="60"></div>
      <div class="row">
        <div class="field" style="flex:1"><span>红方</span><input type="text" id="info-red" value="${esc(h.red)}" maxlength="30"></div>
        <div class="field" style="flex:1"><span>黑方</span><input type="text" id="info-black" value="${esc(h.black)}" maxlength="30"></div>
      </div>
      <div class="row">
        <div class="field" style="flex:1"><span>赛事</span><input type="text" id="info-event" value="${esc(h.event)}" maxlength="40"></div>
        <div class="field" style="flex:1"><span>日期</span><input type="text" id="info-date" value="${esc(h.date)}" maxlength="20" placeholder="2026.01.01"></div>
      </div>
      <div class="field"><span>结果</span><select id="info-result"><option value="*">未定</option><option value="1-0">红胜</option><option value="0-1">黑胜</option><option value="1/2-1/2">和棋</option></select></div>
      <div class="field"><span>备注</span><textarea id="info-remark" rows="2" maxlength="300">${esc(h.remark)}</textarea></div>`);
    $('#info-result', content).value = h.result && h.result !== '*' ? h.result : '*';
    showModal({
      title: '编辑对局信息',
      body: content,
      actions: [
        { text: '取消' },
        {
          text: '保存', primary: true, onClick: () => {
            Object.assign(App.game.headers, {
              title: $('#info-title', content).value.trim(),
              red: $('#info-red', content).value.trim() || '红方',
              black: $('#info-black', content).value.trim() || '黑方',
              event: $('#info-event', content).value.trim(),
              date: $('#info-date', content).value.trim(),
              result: $('#info-result', content).value,
              remark: $('#info-remark', content).value.trim()
            });
            renderInfo();
          }
        }
      ]
    });
  }

  /* ================================================================ 摆局 */
  function openSetup() {
    const base = App.game.positionAt(App.ply);
    const edit = { squares: Int8Array.from(base.st.sq), side: base.st.side, pick: 1 };
    const content = html(`
      <div class="setup">
        <div><div class="setup-board" id="setup-board"></div></div>
        <div class="setup-ops">
          <div class="palette" id="setup-palette">
            ${[[1, '帥'], [2, '仕'], [3, '相'], [4, '傌'], [5, '俥'], [6, '炮'], [7, '兵']].map(([t, c]) => `<span class="stone red" data-pick="${t}" title="放置红方棋子">${c}</span>`).join('')}
            ${[[1, '將'], [2, '士'], [3, '象'], [4, '馬'], [5, '車'], [6, '砲'], [7, '卒']].map(([t, c]) => `<span class="stone black" data-pick="${-t}" title="放置黑方棋子">${c}</span>`).join('')}
            <button class="eraser" data-pick="0" title="擦除棋子">擦</button>
          </div>
          <div class="row">
            <label><input type="radio" name="setup-side" value="r" checked> 红方先走</label>
            <label><input type="radio" name="setup-side" value="b"> 黑方先走</label>
          </div>
          <div class="field"><span>也可以直接粘贴 FEN 局面</span>
            <div class="row"><input type="text" id="setup-fen" style="flex:1;min-width:0" placeholder="rnbakabnr/9/1c5c1/…"><button class="btn sm" id="setup-load">载入</button></div></div>
          <div class="row"><button class="btn sm" id="setup-initial">标准开局</button><button class="btn sm" id="setup-clear">清空</button><button class="btn sm" id="setup-copy">复制 FEN</button></div>
          <div class="setup-msg" id="setup-msg"></div>
          <div class="note">先点选一种棋子，再点棋盘放置；“擦”用于移除。确定后从这个局面开始新对局，引擎会立即分析。</div>
        </div>
      </div>`);
    App.editing = edit;
    const ui = new XQ.BoardUI($('#setup-board', content), {
      onTap: sq => {
        edit.squares[sq] = +edit.pick;
        refresh();
      }
    });
    ui.container.classList.add('editing');
    let fen = '';
    const message = (text, bad) => {
      $('#setup-msg', content).textContent = text;
      $('#setup-msg', content).className = 'setup-msg' + (bad ? ' warn' : '');
    };
    const refresh = () => {
      edit.side = $('input[name=setup-side]:checked', content).value === 'b' ? BLACK : RED;
      ui.setState({ squares: edit.squares, last: null, selected: -1, targets: [] });
      $$('.palette [data-pick]', content).forEach(el => el.classList.toggle('picked', el.dataset.pick === String(edit.pick)));
      const st = B.createState();
      st.sq.set(edit.squares);
      st.side = edit.side;
      B.refreshKings(st);
      fen = B.toFEN(st);
      let ok = true;
      try {
        B.parseFEN(fen);
        message('局面可用');
      } catch (e) {
        message(e.message, true);
        ok = false;
      }
      $('#btn-setup-ok').disabled = !ok;
    };
    $$('.palette [data-pick]', content).forEach(el => (el.onclick = () => {
      edit.pick = +el.dataset.pick;
      refresh();
    }));
    $$('input[name=setup-side]', content).forEach(el => (el.onchange = refresh));
    $('#setup-initial', content).onclick = () => {
      edit.squares.set(B.Position.initial().st.sq);
      refresh();
    };
    $('#setup-clear', content).onclick = () => {
      edit.squares.fill(0);
      refresh();
    };
    $('#setup-copy', content).onclick = async () => {
      try {
        await navigator.clipboard.writeText(fen);
        toast('已复制 FEN', 'ok');
      } catch (e) {
        toast('复制失败', 'error');
      }
    };
    $('#setup-load', content).onclick = () => {
      try {
        const st = B.parseFEN($('#setup-fen', content).value);
        edit.squares.set(st.sq);
        $(`input[name=setup-side][value="${st.side === BLACK ? 'b' : 'r'}"]`, content).checked = true;
        refresh();
      } catch (e) {
        message(e.message, true);
      }
    };
    showModal({
      title: '摆局 / 载入 FEN',
      body: content,
      wide: true,
      autofocus: false,
      onClose: () => {
        App.editing = null;
        render();
        scheduleLive();
      },
      actions: [
        { text: '取消' },
        { text: '从这个局面开始', id: 'btn-setup-ok', primary: true, onClick: () => loadGame(new R.Game({ startFen: fen, headers: { title: '摆局' } }), '已载入局面') }
      ]
    });
    refresh();
  }

  /* ================================================================ 设置 */
  function syncSettingsUI() {
    const el = $('#analysis-speed');
    if (el) el.value = String(App.settings.analysisTime);
  }

  function persistSettings() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const s = Object.assign({}, App.settings);
      if (!s.rememberKey) s.apiKey = ''; // 不保存 Key：只留在内存里，下次启动重新填写
      try {
        await Store.set('settings', s);
      } catch (e) {
        toast('设置未能保存：' + e.message, 'error');
      }
    }, 200);
  }

  function renderApiStatus() {
    const el = $('#api-status');
    if (!el) return;
    const s = App.settings;
    const parts = [Store.mode === 'server' ? 'AI 请求由本机服务代为转发。' : '当前为浏览器直连模式，接口需允许跨域；若调用失败，请用安装版或“启动弈析.bat”打开。'];
    parts.push(s.apiModel ? '当前模型：' + s.apiModel : '尚未填写模型名称');
    if (!s.apiKey) parts.push('尚未填写 API Key，请到“设置”里填写');
    el.className = 'api-status' + (s.apiModel && s.apiKey ? ' ok' : '');
    el.textContent = parts.join(' ');
  }

  function readSettings(content) {
    return {
      engineMode: $('#set-engine-mode', content).value,
      enginePath: $('#set-engine-path', content).value.trim(),
      showBook: $('#set-showbook', content).checked,
      multiPv: +$('#set-multipv', content).value || 3,
      liveTime: +$('#set-livetime', content).value || 800,
      autoLive: $('#set-autolive', content).checked,
      autoAnalyze: $('#set-autoanalyze', content).checked,
      showHints: $('#set-hints', content).checked,
      apiPreset: $('#set-preset', content).value,
      apiBaseUrl: LLM.cleanBaseUrl($('#set-baseurl', content).value),
      apiModel: $('#set-model', content).value.trim(),
      apiKey: $('#set-key', content).value.trim(),
      rememberKey: $('#set-remember', content).checked,
      apiExtra: $('#set-extra', content).value.trim()
    };
  }

  function openSettings() {
    const s = App.settings;
    const content = html(`
      <div class="settings-section"><h4>引擎</h4>
        <div class="field"><span>用哪个引擎分析</span>
          <select id="set-engine-mode">
            <option value="auto">自动（有皮卡鱼就用皮卡鱼）</option>
            <option value="external">只用外部引擎（皮卡鱼）</option>
            <option value="builtin">只用内置引擎</option>
          </select></div>
        <div class="field"><span>外部引擎路径（留空则自动查找本机的鲨鱼象棋）</span><input type="text" id="set-engine-path" placeholder="例如 C:\\…\\鲨鱼象棋\\engine\\pikafish\\pikafish-vnni512.exe" spellcheck="false"></div>
        <div class="row"><button class="btn sm" id="set-engine-check">检测外部引擎</button><span class="note" id="set-engine-result">皮卡鱼棋力远高于内置引擎，本机装了鲨鱼象棋时推荐使用。</span></div>
        <label class="check"><input type="checkbox" id="set-showbook"> 显示开局谱（这个局面在大师对局里常见的走法）</label>
        <div class="field"><span>每个局面给出几个候选着法</span>
          <select id="set-multipv"><option value="1">1 个（最快）</option><option value="2">2 个</option><option value="3">3 个（推荐）</option><option value="4">4 个</option><option value="5">5 个</option></select></div>
        <div class="field"><span>浏览时每个局面的思考时间（双方各算一次）</span>
          <select id="set-livetime"><option value="300">0.3 秒（快）</option><option value="800">0.8 秒（推荐）</option><option value="2000">2 秒（更准）</option><option value="4000">4 秒（最深）</option></select></div>
        <label class="check"><input type="checkbox" id="set-autolive"> 浏览棋谱时自动分析当前局面（给出当前走棋一方的几个候选着法）</label>
        <label class="check"><input type="checkbox" id="set-autoanalyze"> 导入棋谱后自动分析整局</label>
        <label class="check"><input type="checkbox" id="set-hints"> 选中棋子时显示可走位置</label>
      </div>
      <div class="settings-section"><h4>AI 教练接口</h4>
        <div class="field"><span>服务商</span><select id="set-preset">${LLM.PRESETS.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
        <div class="field"><span>接口地址（OpenAI 兼容格式）</span><input type="text" id="set-baseurl" placeholder="https://…/v1"></div>
        <div class="field"><span>模型名称</span><input type="text" id="set-model" placeholder="以服务商控制台为准" autocomplete="off"></div>
        <div class="field"><span>API Key</span><input type="text" id="set-key" placeholder="粘贴你的 API Key" autocomplete="off" spellcheck="false"></div>
        <label class="check"><input type="checkbox" id="set-remember"> 在本机保存 API Key（明文存放在本程序的数据目录，请勿在公用电脑上勾选）</label>
        <div class="field"><span>附加请求参数（JSON，可选）</span><input type="text" id="set-extra" placeholder='例如 {"thinking":{"type":"disabled"}}'></div>
        <div class="row"><button class="btn sm" id="set-test">测试连接</button><span class="note" id="set-test-result">填写后点“测试连接”确认接口可用。</span></div>
        <div class="note" id="set-hint"></div>
      </div>`);
    const presetOf = id => LLM.PRESETS.find(p => p.id === id) || LLM.PRESETS[LLM.PRESETS.length - 1];
    $('#set-preset', content).value = presetOf(s.apiPreset).id;
    $('#set-baseurl', content).value = s.apiBaseUrl;
    $('#set-model', content).value = s.apiModel;
    $('#set-key', content).value = s.apiKey;
    $('#set-extra', content).value = s.apiExtra || '';
    $('#set-hint', content).textContent = presetOf(s.apiPreset).hint || '';
    $('#set-multipv', content).value = String(s.multiPv);
    $('#set-livetime', content).value = String(s.liveTime);
    $('#set-engine-mode', content).value = s.engineMode || 'auto';
    $('#set-engine-path', content).value = s.enginePath || '';
    $('#set-showbook', content).checked = s.showBook !== false;
    const engineOut = $('#set-engine-result', content);
    const showEngineInfo = info => {
      engineOut.className = 'note' + (info && info.available ? '' : ' warn');
      engineOut.style.color = info && info.available ? '#2f7a44' : '';
      engineOut.textContent = !info
        ? '外部引擎不可用：' + (Engine.externalError || '未知原因')
        : info.available
          ? '可用：' + (info.name || '皮卡鱼') + '（' + info.source + '）'
          : '没有找到外部引擎：' + (Engine.externalError || '可手动填写路径，或只用内置引擎');
    };
    showEngineInfo(Engine.probeInfo);
    $('#set-engine-check', content).onclick = async () => {
      const btn = $('#set-engine-check', content);
      btn.disabled = true;
      engineOut.className = 'note';
      engineOut.textContent = '正在检测…';
      try {
        Engine.configure({ mode: $('#set-engine-mode', content).value || 'auto', path: $('#set-engine-path', content).value.trim() });
        const info = await Engine.probe(true);
        showEngineInfo(info);
        if (info && info.available) {
          // 只探测文件不算数：让引擎真的搜一次，确认能启动
          const t0 = Date.now();
          const res = await Engine.analyze({ position: App.game.positionAt(App.ply), multiPv: 1, timeMs: 400 }).catch(e => ({ error: e }));
          if (res && res.error) engineOut.textContent = '找到了引擎文件，但启动失败：' + res.error.message;
          else engineOut.textContent = '可用：' + (Engine.name || '皮卡鱼') + '，' + (Date.now() - t0) + ' 毫秒内完成一次搜索';
        }
      } finally {
        btn.disabled = false;
      }
    };
    $('#set-autolive', content).checked = !!s.autoLive;
    $('#set-autoanalyze', content).checked = !!s.autoAnalyze;
    $('#set-hints', content).checked = s.showHints !== false;
    $('#set-remember', content).checked = s.rememberKey !== false;
    $('#set-preset', content).onchange = e => {
      const preset = presetOf(e.target.value);
      $('#set-baseurl', content).value = preset.baseUrl;
      $('#set-model', content).value = preset.model;
      $('#set-hint', content).textContent = preset.hint || '';
    };
    $('#set-test', content).onclick = async () => {
      const out = $('#set-test-result', content);
      let answer = '';
      out.className = 'note';
      out.textContent = '正在连接…';
      try {
        await LLM.chat({ settings: readSettings(content), messages: [{ role: 'user', content: '请只回复四个字：连接成功' }], onToken: t => (answer = t) });
        out.style.color = '#2f7a44';
        out.textContent = '连接成功' + (answer ? '，模型回复：' + answer.replace(/\s+/g, ' ').slice(0, 30) : '');
      } catch (e) {
        out.style.color = '';
        out.className = 'note warn';
        out.textContent = e.message;
      }
    };
    showModal({
      title: '设置',
      body: content,
      actions: [
        { text: '取消' },
        {
          text: '保存', primary: true, onClick: () => {
            const next = readSettings(content);
            try {
              LLM.parseExtra(next.apiExtra);
            } catch (e) {
              toast(e.message, 'error');
              return false;
            }
            const engineChanged = next.multiPv !== App.settings.multiPv || next.liveTime !== App.settings.liveTime ||
              next.engineMode !== App.settings.engineMode || next.enginePath !== App.settings.enginePath;
            const wasAuto = App.settings.autoLive;
            App.settings = Object.assign({}, App.settings, next);
            persistSettings();
            syncSettingsUI();
            if (engineChanged) {
              liveCache.clear();
              Engine.configure({ mode: next.engineMode, path: next.enginePath });
              Engine.probe(true).then(() => {
                render();
                scheduleLive();
              });
            }
            render();
            if (!wasAuto && next.autoLive) scheduleLive();
            toast('设置已保存', 'ok');
          }
        }
      ]
    });
  }

  function openHelp() {
    showModal({
      title: '使用说明',
      body: `
        <div class="markdown" style="line-height:1.8">
          <h4>基本用法</h4>
          <ul>
            <li><b>看局势</b>：右侧“引擎分析”给出当前走棋一方的几个最佳走法，带分值与变化。点击某一条，可以在棋盘上逐步预演这条变化；预演时也可以直接走子换一条路，引擎会对预演局面单独分析。走出一步后，会自动换成对方的走法。</li>
            <li><b>走棋</b>：先点自己的棋子，再点落点。方向键 ← → 前后翻看，空格自动播放，F 翻转棋盘，Backspace 悔棋，Esc 退出预演。</li>
            <li><b>复盘</b>：导入棋谱后软件会自动分析整局，在“局势图”里画出局势变化——实线是实际对局，虚线是“每步都走最佳”的情况。点击曲线或“复盘要点”可跳到对应着法。</li>
            <li><b>AI 教练</b>：配置 AI 接口后，可以“点评当前局面”或给出“整局复盘建议”。请求需要联网，会把棋谱和引擎数据发送给你填写的服务商。</li>
          </ul>
          <h4>棋谱格式</h4>
          <ul>
            <li>可导入：标准中文记谱（炮二平五 马8进7）、天天象棋写法（炮2平5）、ICCS 坐标（h2e2）、带 [Event "…"] 头信息的文本、单个 FEN 局面，以及本软件导出的 JSON。</li>
            <li>可导出：通用文本棋谱（.txt，三种记谱法可选），或含分析结果的 JSON；也可以存入本机的棋谱库。</li>
          </ul>
          <h4>关于内置引擎</h4>
          <p>内置引擎是本软件自带的轻量象棋引擎，适合复盘、找明显失误和演示变化，棋力与专业引擎有差距，关键局面请结合自己的判断。分值按传统子力分：+4 约等于多一个马，+9 约等于多一个车。</p>
        </div>`,
      autofocus: false,
      actions: [{ text: '知道了', primary: true }]
    });
  }

  /* ================================================================ AI 教练 */
  async function askCoach(kind) {
    if (App.coachAbort) return;
    const out = $('#coach-output');
    if (kind === 'game') {
      if (!App.game.length) return toast('还没有着法：先走几步或导入棋谱');
      if (!App.game.analysis || !App.game.analysis.moves.some(Boolean)) {
        toast('先分析整局，再请 AI 教练复盘');
        if (!(await startAnalysis())) return;
      }
    }
    const side = viewPosition().side;
    const lines = (linesFor(side).info || {}).lines || [];
    let messages;
    try {
      messages = kind === 'game' ? LLM.buildGameMessages(App.game) : LLM.buildPositionMessages(App.game, App.ply, lines);
    } catch (e) {
      return toast(e.message, 'error');
    }
    const abort = new AbortController();
    App.coachAbort = abort;
    $('#btn-stop-llm').hidden = false;
    out.className = 'coach-output markdown';
    out.innerHTML = '';
    const paint = (full, thinking) => {
      out.innerHTML = LLM.renderMarkdown(full) + (full ? '<span class="caret"></span>' : '');
      out.classList.toggle('thinking', !!thinking);
      out.scrollTop = out.scrollHeight;
    };
    try {
      const full = await LLM.chat({ settings: App.settings, messages, onToken: paint, signal: abort.signal });
      out.className = 'coach-output markdown';
      out.innerHTML = LLM.renderMarkdown(full);
    } catch (e) {
      if (e.name === 'AbortError') out.innerHTML += '<div class="note">（已停止生成）</div>';
      else out.innerHTML = `<div class="placeholder warn">${esc(e.message || e)}</div>`;
    } finally {
      App.coachAbort = null;
      $('#btn-stop-llm').hidden = true;
    }
  }

  /* ================================================================ 事件绑定 */
  function switchTab(name) {
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
    $$('.tab-body').forEach(b => (b.hidden = b.id !== 'tab-' + name));
    if (name === 'graph') graph.draw();
  }

  function bind() {
    $$('.tab').forEach(t => (t.onclick = () => switchTab(t.dataset.tab)));
    $$('.toolbar [data-act]').forEach(btn => {
      btn.onclick = async () => {
        const act = btn.dataset.act;
        if (act === 'new') {
          if (App.game.length && !(await confirmBox('开始新对局？当前对局将不再保留（需要的话请先保存）。', { okText: '开始新对局', danger: true }))) return;
          loadGame(new R.Game(), '已开始新对局');
        } else if (act === 'import') openImport();
        else if (act === 'save') openSave();
        else if (act === 'library') openLibrary();
        else if (act === 'setup') openSetup();
        else if (act === 'settings') openSettings();
        else if (act === 'help') openHelp();
      };
    });
    $('#move-list').addEventListener('click', e => {
      const mv = e.target.closest('.mv[data-ply]');
      if (mv && !mv.classList.contains('empty')) goTo(+mv.dataset.ply);
    });
    $('#moments-list').addEventListener('click', e => {
      const item = e.target.closest('[data-ply]');
      if (item) goTo(+item.dataset.ply);
    });
    $$('.nav [data-nav]').forEach(btn => {
      btn.onclick = () => {
        const nav = btn.dataset.nav;
        if (nav === 'start') goTo(0);
        else if (nav === 'prev') goTo(App.ply - 1);
        else if (nav === 'next') goTo(App.ply + 1);
        else if (nav === 'end') goTo(App.game.length);
        else if (nav === 'play') toggleAutoPlay();
        else if (nav === 'undo') undo();
        else if (nav === 'flip') toggleFlip();
      };
    });
    for (const id of ['red', 'black']) {
      $('#lines-' + id).addEventListener('click', e => {
        const book = e.target.closest('.book-mv');
        if (book) {
          startBookPreview(+book.dataset.move);
          return;
        }
        const line = e.target.closest('.line');
        if (line) startPreview(line.dataset.side, +line.dataset.rank);
      });
    }
    $('#btn-analyze-now').onclick = () => runLive(true);
    $('#preview-bar').addEventListener('click', e => {
      const btn = e.target.closest('[data-preview]');
      if (!btn) return;
      const act = btn.dataset.preview;
      if (act === 'prev') stepPreview(-1);
      else if (act === 'next') stepPreview(1);
      else if (act === 'exit') exitPreview();
      else if (act === 'play' && App.preview && !btn.disabled) playMove(App.preview.pv[0]);
    });
    $('#btn-analyze').onclick = () => startAnalysis();
    $('#btn-cancel-analysis').onclick = cancelAnalysis;
    $('#analysis-speed').onchange = e => {
      App.settings.analysisTime = +e.target.value;
      persistSettings();
    };
    $('#btn-edit-info').onclick = openInfo;
    $('#link-settings').onclick = openSettings;
    $$('[data-coach]').forEach(btn => (btn.onclick = () => askCoach(btn.dataset.coach)));
    $('#btn-stop-llm').onclick = () => App.coachAbort && App.coachAbort.abort();

    document.addEventListener('keydown', e => {
      if (modalStack.length) {
        if (e.key === 'Escape') closeModal();
        return;
      }
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      switch (e.key) {
        case 'ArrowLeft': goTo(App.ply - 1); e.preventDefault(); break;
        case 'ArrowRight': goTo(App.ply + 1); e.preventDefault(); break;
        case 'Home': goTo(0); e.preventDefault(); break;
        case 'End': goTo(App.game.length); e.preventDefault(); break;
        case ' ': toggleAutoPlay(); e.preventDefault(); break;
        case 'f': case 'F': toggleFlip(); break;
        case 'Backspace': case 'Delete': undo(); e.preventDefault(); break;
        case 'Escape':
          App.selected = -1;
          App.targets = [];
          if (App.preview) exitPreview();
          else renderBoard();
          break;
        default:
      }
    });

    // 把棋谱文件拖进窗口即可导入
    window.addEventListener('dragover', e => e.preventDefault());
    window.addEventListener('drop', e => {
      e.preventDefault();
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      file.text().then(text => {
        const res = importText(text);
        if (res.error) return toast(res.error, 'error');
        loadGame(res.game, '已载入 ' + file.name);
      });
    });
  }

  // 供自动化测试与排错使用的只读入口
  window.yixi = { App, goTo, loadGame, importText, startAnalysis, switchTab, render };

  document.addEventListener('DOMContentLoaded', init);
})();
