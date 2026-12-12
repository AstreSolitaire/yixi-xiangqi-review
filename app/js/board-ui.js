/* 弈析 · 中国象棋复盘助手 — 棋盘绘制与交互 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const B = XQ.board;

  const CELL = 100, MARGIN = 50, W = 900, H = 1000;
  // 棋子上印的是传统写法
  const CHARS = { 1: '帥', 2: '仕', 3: '相', 4: '傌', 5: '俥', 6: '炮', 7: '兵', '-1': '將', '-2': '士', '-3': '象', '-4': '馬', '-5': '車', '-6': '砲', '-7': '卒' };
  // 炮位与兵位的定位记号
  const MARKS = [[2, 1], [2, 7], [7, 1], [7, 7], [3, 0], [3, 2], [3, 4], [3, 6], [3, 8], [6, 0], [6, 2], [6, 4], [6, 6], [6, 8]];

  const x = c => MARGIN + c * CELL;
  const y = r => MARGIN + r * CELL;

  // 定位记号：交叉点四角的小折线，靠边的一侧不画
  function marker(r, c) {
    const px = x(c), py = y(r), g = 7, l = 18;
    let s = '';
    const seg = (x1, y1, x2, y2) => (s += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`);
    for (const side of [-1, 1]) {
      const cx = c + (side < 0 ? -1 : 1);
      if (cx < 0 || cx > 8) continue;
      const ex = px + side * g;
      seg(ex, py - g, ex, py - g - l);
      seg(ex, py - g, ex + side * l, py - g);
      seg(ex, py + g, ex, py + g + l);
      seg(ex, py + g, ex + side * l, py + g);
    }
    return `<g class="mark">${s}</g>`;
  }

  function boardSvg() {
    let s = '';
    for (let r = 0; r < 10; r++) s += `<line x1="${x(0)}" y1="${y(r)}" x2="${x(8)}" y2="${y(r)}"/>`;
    for (let c = 0; c < 9; c++) {
      if (c === 0 || c === 8) s += `<line x1="${x(c)}" y1="${y(0)}" x2="${x(c)}" y2="${y(9)}"/>`;
      else s += `<line x1="${x(c)}" y1="${y(0)}" x2="${x(c)}" y2="${y(4)}"/><line x1="${x(c)}" y1="${y(5)}" x2="${x(c)}" y2="${y(9)}"/>`;
    }
    s += `<line x1="${x(3)}" y1="${y(0)}" x2="${x(5)}" y2="${y(2)}"/><line x1="${x(5)}" y1="${y(0)}" x2="${x(3)}" y2="${y(2)}"/>`;
    s += `<line x1="${x(3)}" y1="${y(7)}" x2="${x(5)}" y2="${y(9)}"/><line x1="${x(5)}" y1="${y(7)}" x2="${x(3)}" y2="${y(9)}"/>`;
    for (const [r, c] of MARKS) s += marker(r, c);
    s += `<text class="river" x="${x(2)}" y="${y(4.5)}">楚 河</text><text class="river" x="${x(6)}" y="${y(4.5)}">汉 界</text>`;
    s += `<rect class="frame" x="${x(0) - 7}" y="${y(0) - 7}" width="${8 * CELL + 14}" height="${9 * CELL + 14}" rx="5"/>`;
    return s;
  }

  // 交叉点四角的标记框（上一步、选中）
  function corners(px, py, cls, size) {
    const g = size || 13, l = 9;
    return `<g class="${cls}">` +
      `<path d="M${px - g} ${py - g + l} V${py - g} H${px - g + l}"/>` +
      `<path d="M${px + g - l} ${py - g} H${px + g} V${py - g + l}"/>` +
      `<path d="M${px + g} ${py + g - l} V${py + g} H${px + g - l}"/>` +
      `<path d="M${px - g + l} ${py + g} H${px - g} V${py + g - l}"/>` +
      '</g>';
  }

  class BoardUI {
    constructor(container, handlers) {
      this.container = container;
      this.handlers = handlers || {};
      this.flipped = false;
      this.state = null;
      container.classList.add('board');
      container.innerHTML =
        `<svg class="board-grid" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${boardSvg()}</svg>` +
        `<svg class="board-overlay" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"></svg>` +
        '<div class="pieces"></div>';
      this.overlay = container.querySelector('.board-overlay');
      this.layer = container.querySelector('.pieces');
      container.addEventListener('click', e => {
        const sq = this.squareAt(e);
        if (sq >= 0 && this.handlers.onTap) this.handlers.onTap(sq);
      });
      container.addEventListener('contextmenu', e => e.preventDefault());
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.layout()).observe(container);
      this.layout();
    }

    layout() {
      this.container.style.setProperty('--cell', this.container.clientWidth / 9 + 'px');
    }

    setFlipped(flipped) {
      this.flipped = !!flipped;
      this.render();
    }

    // 屏幕坐标 → 格点编号
    squareAt(e) {
      const rect = this.container.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * W;
      const py = ((e.clientY - rect.top) / rect.height) * H;
      let c = Math.round((px - MARGIN) / CELL), r = Math.round((py - MARGIN) / CELL);
      if (this.flipped) {
        c = 8 - c;
        r = 9 - r;
      }
      if (c < 0 || c > 8 || r < 0 || r > 9) return -1;
      const p = this.point(B.sqOf(r, c));
      if (Math.abs(px - p.x) > CELL * 0.5 || Math.abs(py - p.y) > CELL * 0.5) return -1;
      return B.sqOf(r, c);
    }

    // 格点在棋盘坐标系（900×1000）中的位置
    point(sq) {
      const c = B.colOf(sq), r = B.rowOf(sq);
      return { x: x(this.flipped ? 8 - c : c), y: y(this.flipped ? 9 - r : r) };
    }

    /* state: { position | squares, last: [from, to], selected, targets: [move], checkSq, arrow: { from, to }, marks: [{ sq, cls }] } */
    setState(state) {
      this.state = state;
      this.render();
    }

    render() {
      const st = this.state;
      if (!st) return;
      const squares = st.position ? st.position.st.sq : st.squares;
      const marked = new Map();
      for (const m of st.marks || []) marked.set(m.sq, m.cls);

      let html = '';
      for (let sq = 0; sq < 90; sq++) {
        const pc = squares[sq];
        if (!pc) continue;
        const p = this.point(sq);
        const cls = ['piece', pc > 0 ? 'red' : 'black'];
        if (st.selected === sq) cls.push('sel');
        if (st.checkSq === sq) cls.push('check');
        if (marked.has(sq)) cls.push(marked.get(sq));
        html += `<div class="${cls.join(' ')}" style="left:${(p.x / W) * 100}%;top:${(p.y / H) * 100}%">${CHARS[pc]}</div>`;
      }
      this.layer.innerHTML = html;

      let o = '';
      if (st.last) {
        const a = this.point(st.last[0]), b = this.point(st.last[1]);
        o += corners(a.x, a.y, 'mk-last') + corners(b.x, b.y, 'mk-last');
      }
      if (st.selected >= 0) {
        const a = this.point(st.selected);
        o += `<circle class="sel-ring" cx="${a.x}" cy="${a.y}" r="${CELL * 0.47}"/>`;
      }
      for (const m of st.targets || []) {
        const to = B.moveTo(m);
        const p = this.point(to);
        o += squares[to] ? `<circle class="dot capture" cx="${p.x}" cy="${p.y}" r="${CELL * 0.46}"/>` : `<circle class="dot" cx="${p.x}" cy="${p.y}" r="${CELL * 0.1}"/>`;
      }
      if (st.arrow) {
        const a = this.point(st.arrow.from), b = this.point(st.arrow.to);
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        const ex = b.x - ux * 30, ey = b.y - uy * 30;
        o += `<g class="arrow"><line x1="${a.x + ux * 26}" y1="${a.y + uy * 26}" x2="${ex - ux * 12}" y2="${ey - uy * 12}"/>` +
          `<path d="M${ex} ${ey} L${ex - ux * 26 - uy * 12} ${ey - uy * 26 + ux * 12} L${ex - ux * 26 + uy * 12} ${ey - uy * 26 - ux * 12} Z"/></g>`;
      }
      if (o !== this.lastOverlay) {
        this.overlay.innerHTML = o;
        this.lastOverlay = o;
      }
    }
  }

  XQ.BoardUI = BoardUI;
})(typeof window !== 'undefined' ? window : globalThis);
