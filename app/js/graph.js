/* 弈析 · 中国象棋复盘助手 — 局势曲线图（Canvas）
 * 横轴为着法序号，纵轴为引擎分值（红方视角，向上为红优）。实线是实际对局的局势，虚线是“每步都走最佳”的局势。 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const U = XQ.util;

  // 纵轴范围随数据自适应：至少 ±6 分，按 3 分一档向上取整，最多 ±30 分（车≈9）
  const Y_STEP = 300, Y_MIN = 600, Y_LIMIT = 3000;
  const PAD = { left: 46, right: 16, top: 20, bottom: 28 };
  const COLORS = {
    brilliant: '#7b4fd0', best: '#2f9e5f', good: '#7cc47f', ok: '#aab1b8', only: '#c4c9cf',
    inaccuracy: '#e2b23a', mistake: '#ef8a3c', blunder: '#e05252', losing: '#c62f3b',
    mate: '#7b4fd0', stalemate: '#7b4fd0'
  };

  class EvalGraph {
    constructor(canvas, handlers) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.handlers = handlers || {};
      this.evals = [];
      this.moves = [];
      this.cursor = 0;
      this.hover = -1;
      canvas.addEventListener('mousemove', e => {
        this.hover = this.plyAt(e);
        this.draw();
      });
      canvas.addEventListener('mouseleave', () => {
        this.hover = -1;
        this.draw();
      });
      canvas.addEventListener('click', e => {
        const ply = this.plyAt(e);
        if (ply >= 0 && this.handlers.onSeek) this.handlers.onSeek(ply);
      });
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.draw()).observe(canvas.parentElement);
    }

    setData(analysis) {
      this.evals = analysis ? analysis.evals.slice() : [];
      this.moves = analysis ? analysis.moves.slice() : [];
      this.draw();
    }

    setCursor(ply) {
      this.cursor = ply;
      this.draw();
    }

    plyAt(e) {
      if (this.evals.length < 2) return -1;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left - PAD.left;
      const inner = rect.width - PAD.left - PAD.right;
      const n = this.evals.length - 1;
      if (x < -10 || x > inner + 10) return -1;
      return U.clamp(Math.round((x / inner) * n), 0, n);
    }

    draw() {
      const canvas = this.canvas, ctx = this.ctx;
      const host = canvas.parentElement;
      const w = Math.max(120, host.clientWidth), h = Math.max(120, host.clientHeight);
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const iw = w - PAD.left - PAD.right, ih = h - PAD.top - PAD.bottom;
      const evals = this.evals;
      const n = evals.length - 1;
      const x = p => PAD.left + (n > 0 ? (p / n) * iw : 0);
      let peak = 0, mated = false;
      for (const v of evals) {
        if (v == null) continue;
        if (U.isMateScore(v)) mated = true;
        else peak = Math.max(peak, Math.abs(v));
      }
      const yMax = mated && peak * 100 < Y_MIN ? Y_MIN : U.clamp(Math.ceil(Math.max(peak, Y_MIN / 100 / 1.1) * 110 / Y_STEP) * Y_STEP, Y_MIN, Y_LIMIT);
      const clampv = v => U.clamp(U.isMateScore(v) ? Math.sign(v) * yMax : v, -yMax, yMax);
      const y = v => PAD.top + (1 - (clampv(v) + yMax) / (2 * yMax)) * ih;
      const zero = y(0);

      // 背景与网格
      ctx.fillStyle = '#fffdf8';
      ctx.fillRect(PAD.left, PAD.top, iw, ih);
      ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.textBaseline = 'middle';
      const ticks = [yMax / 3, yMax * 2 / 3];
      const label = v => (v > 0 ? '+' : '-') + String(Math.abs(v) / 100).replace(/\.0$/, '');
      for (const t of ticks) {
        for (const sign of [-1, 1]) {
          const v = sign * t;
          ctx.strokeStyle = t === ticks[1] ? '#ece6da' : '#f4efe6';
          ctx.beginPath();
          ctx.moveTo(PAD.left, y(v));
          ctx.lineTo(PAD.left + iw, y(v));
          ctx.stroke();
          ctx.fillStyle = '#a0988a';
          ctx.textAlign = 'right';
          ctx.fillText(label(v), PAD.left - 6, y(v));
        }
      }

      if (n < 1) {
        ctx.fillStyle = '#a89f90';
        ctx.textAlign = 'center';
        ctx.fillText('导入棋谱后点击“分析整局”，这里会显示整局的局势变化', PAD.left + iw / 2, PAD.top + ih / 2);
        return;
      }

      // 面积：实际局势曲线与均势线之间，红方区域偏红、黑方区域偏黑
      const area = () => {
        ctx.beginPath();
        ctx.moveTo(x(0), zero);
        for (let p = 0; p <= n; p++) if (evals[p] != null) ctx.lineTo(x(p), y(evals[p]));
        let last = n;
        while (last > 0 && evals[last] == null) last--;
        ctx.lineTo(x(last), zero);
        ctx.closePath();
      };
      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.left, PAD.top, iw, zero - PAD.top);
      ctx.clip();
      area();
      ctx.fillStyle = 'rgba(214, 92, 74, 0.16)';
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.left, zero, iw, PAD.top + ih - zero);
      ctx.clip();
      area();
      ctx.fillStyle = 'rgba(60, 64, 72, 0.16)';
      ctx.fill();
      ctx.restore();

      const line = (getV, color, width, dash) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.setLineDash(dash || []);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        let started = false;
        for (let p = 0; p <= n; p++) {
          const v = getV(p);
          if (v == null) {
            started = false;
            continue;
          }
          if (!started) {
            ctx.moveTo(x(p), y(v));
            started = true;
          } else ctx.lineTo(x(p), y(v));
        }
        ctx.stroke();
        ctx.restore();
      };
      // 虚线：若每步都走最佳
      line(p => (p === 0 ? evals[0] : evals[p - 1]), 'rgba(120, 112, 96, 0.55)', 1.2, [4, 4]);
      // 实线：实际对局
      line(p => evals[p], '#c0392b', 2);

      // 均势线
      ctx.strokeStyle = '#b9b0a0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD.left, zero);
      ctx.lineTo(PAD.left + iw, zero);
      ctx.stroke();

      // 每一着的标记点
      for (let i = 0; i < n; i++) {
        const v = evals[i + 1];
        if (v == null) continue;
        const type = this.moves[i] ? this.moves[i].type : 'ok';
        const bad = type !== 'ok' && type !== 'only';
        ctx.beginPath();
        ctx.arc(x(i + 1), y(v), bad ? 3.6 : 2.2, 0, Math.PI * 2);
        ctx.fillStyle = COLORS[type] || COLORS.ok;
        if (bad) {
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        ctx.fill();
      }

      // 横轴刻度：回合数
      ctx.fillStyle = '#a0988a';
      ctx.textAlign = 'center';
      const step = Math.max(1, Math.ceil(n / 2 / Math.max(2, Math.floor(iw / 56))));
      for (let r = step; r * 2 <= n; r += step) ctx.fillText(String(r), x(r * 2), PAD.top + ih + 13);
      ctx.textAlign = 'left';
      ctx.fillText('回合', PAD.left, PAD.top + ih + 13);

      // 当前位置
      const cp = U.clamp(this.cursor, 0, n);
      if (evals[cp] != null) {
        ctx.strokeStyle = 'rgba(60, 64, 72, 0.35)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x(cp), PAD.top);
        ctx.lineTo(x(cp), PAD.top + ih);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x(cp), y(evals[cp]), 5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.strokeStyle = '#2f3440';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // 悬停提示
      if (this.hover >= 0 && this.hover <= n && evals[this.hover] != null) {
        const p = this.hover;
        let title = '开局局面', detail = U.scoreLabel(evals[p]);
        if (p > 0) {
          const mv = this.moves[p - 1];
          const round = Math.floor((p - 1) / 2) + 1;
          const side = (p - 1) % 2 === 0 ? '红方' : '黑方';
          title = `第 ${round} 回合 · ${side}`;
          detail = mv ? `${mv.label} · ${U.scoreLabel(evals[p])}` : U.scoreLabel(evals[p]);
        }
        ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
        const wTitle = ctx.measureText(title).width, wDetail = ctx.measureText(detail).width;
        const bw = Math.max(wTitle, wDetail) + 20, bh = 44;
        let bx = U.clamp(x(p) - bw / 2, PAD.left, PAD.left + iw - bw);
        let by = PAD.top + 6;
        if (p > n * 0.75) by = PAD.top + ih - bh - 6;
        ctx.fillStyle = 'rgba(38, 40, 46, 0.92)';
        this.roundRect(bx, by, bw, bh, 6);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'left';
        ctx.fillText(title, bx + 10, by + 15);
        ctx.fillStyle = '#d8d2c6';
        ctx.fillText(detail, bx + 10, by + 31);
      }
    }

    roundRect(x, y, w, h, r) {
      const ctx = this.ctx;
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }
  }

  XQ.EvalGraph = EvalGraph;
  XQ.graphColors = COLORS;
})(typeof window !== 'undefined' ? window : globalThis);
