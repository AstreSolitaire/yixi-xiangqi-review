/* 弈析 · 中国象棋复盘助手 — 通用工具 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});

  const MATE = 30000;
  const MATE_BOUND = 29000;
  const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function sideName(side) {
    return side > 0 ? '红方' : '黑方';
  }

  /* 引擎分值换算为传统子力分：车≈9、马≈4、炮≈4.5，正数表示红方优势 */
  function scorePoints(score) {
    return score / 100;
  }

  function isMateScore(score) {
    return score >= MATE_BOUND || score <= -MATE_BOUND;
  }

  /* 将杀分值折算成“进攻方还需几步”（一步 = 进攻方走一着） */
  function mateSteps(score) {
    const plies = MATE - Math.abs(score);
    return Math.max(1, Math.ceil(plies / 2));
  }

  /* 列表用的短分数：+4.5 / -1.2 / 0.0 / 3步杀
   * 胜负已定时引擎（尤其皮卡鱼）会给很大的分值，这里封顶到 20 分，免得出现 +100.0 这种数字 */
  function fmtScore(score) {
    if (score >= MATE_BOUND) return mateSteps(score) + '步杀';
    if (score <= -MATE_BOUND) return '-' + mateSteps(score) + '步杀';
    const v = clamp(scorePoints(score), -20, 20);
    const text = Math.abs(v).toFixed(1);
    return (v > 0 ? '+' : v < 0 ? '-' : '') + text;
  }

  function scoreLabel(score) {
    if (score >= MATE_BOUND) return '红方 ' + mateSteps(score) + ' 步绝杀';
    if (score <= -MATE_BOUND) return '黑方 ' + mateSteps(score) + ' 步绝杀';
    const a = Math.abs(score);
    if (a <= 50) return '势均力敌';
    const side = score > 0 ? '红方' : '黑方';
    if (a <= 150) return side + '略优';
    if (a <= 350) return side + '占优';
    if (a <= 700) return side + '大优';
    return side + '胜势';
  }

  /* 红方获胜概率（用于优势条） */
  function winProb(score) {
    if (score >= MATE_BOUND) return 1;
    if (score <= -MATE_BOUND) return 0;
    return 1 / (1 + Math.pow(10, -score / 500));
  }

  /* 左侧竖条用的比例：把极端值收在 4%~96%，胜势时也能看出条形的具体比例，
   * 不会整条变成一个颜色；分值先夹在 ±1800 以内，避免浮点下溢。 */
  function barProb(score) {
    if (score == null || !isFinite(score)) return 0.5;
    if (isMateScore(score)) return score > 0 ? 0.96 : 0.04;
    const p = winProb(clamp(score, -1800, 1800));
    return clamp(0.04 + p * 0.92, 0.04, 0.96);
  }

  function fmtNum(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  XQ.util = {
    MATE, MATE_BOUND, CN_NUM,
    clamp, escapeHtml, sideName,
    scorePoints, isMateScore, mateSteps, fmtScore, scoreLabel, winProb, barProb, fmtNum
  };
})(typeof window !== 'undefined' ? window : globalThis);
