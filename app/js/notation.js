/* 弈析 · 中国象棋复盘助手 — 着法记谱（中文纵线记谱法 / ICCS 坐标） */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const B = XQ.board;
  const { CN_NUM } = XQ.util;

  const RED = B.RED, BLACK = B.BLACK;
  const HORSE = B.HORSE, ADVISOR = B.ADVISOR, ELEPHANT = B.ELEPHANT;

  // 红方用汉字，黑方用阿拉伯数字
  const CHARS = [
    null,
    { 1: '帅', 2: '仕', 3: '相', 4: '马', 5: '车', 6: '炮', 7: '兵' }, // 红
    { 1: '将', 2: '士', 3: '象', 4: '马', 5: '车', 6: '炮', 7: '卒' }  // 黑
  ];
  const pieceChar = (side, type) => (side === RED ? CHARS[1][type] : CHARS[2][type]);
  const typeOfChar = {};
  for (const side of [RED, BLACK]) for (const t of [1, 2, 3, 4, 5, 6, 7]) typeOfChar[pieceChar(side, t)] = side * t;

  // 文件编号：红方从右往左为一~九，黑方从右往左为 1~9（均以各自视角为准）
  const fileChar = (side, col) => (side === RED ? CN_NUM[8 - col] : String(col + 1));
  const numChar = (side, n) => (side === RED ? CN_NUM[n - 1] : String(n));

  /* 同一条纵线上有多个同类棋子时，用 前/中/后（三个）或 前/二/三/后（更多）区分 */
  function orderChar(side, total, index) {
    if (index === 0) return '前';
    if (index === total - 1) return '后';
    if (total === 3) return '中';
    return numChar(side, index + 1);
  }

  /* 把同一纵线上的同类同色棋子按“前→后”排序，返回行号数组 */
  function sameFileRows(sq, col, piece) {
    const rows = [];
    for (let r = 0; r < 10; r++) if (sq[r * 9 + col] === piece) rows.push(r);
    // 红方“前”是行号小，黑方“前”是行号大
    return rows.sort((a, b) => (piece > 0 ? a - b : b - a));
  }

  /**
   * 生成中文纵线记谱，如“炮二平五”“马8进7”“前车退二”。
   * @param {Int8Array|number[]} sq 走子前的棋盘
   * @param {number} side 行棋方
   * @param {number} move 着法编码
   * @param {object} [opt]  { arabicForRed: 红方也用阿拉伯数字（天天象棋等软件的写法）,
   *                          chineseForBlack: 黑方也用汉字数字 }
   */
  function moveToChinese(sq, side, move, opt) {
    const from = move & 127, to = (move >> 7) & 127;
    const piece = sq[from];
    const type = piece > 0 ? piece : -piece;
    const fr = B.rowOf(from), fc = B.colOf(from);
    const tr = B.rowOf(to), tc = B.colOf(to);

    const file = col => {
      if (opt && opt.arabicForRed && side === RED) return String(9 - col);
      if (opt && opt.chineseForBlack && side === BLACK) return CN_NUM[col]; // 黑方纵线 1~9 对应列 0~8
      return fileChar(side, col);
    };
    const count = n => {
      if (opt && opt.arabicForRed && side === RED) return String(n);
      if (opt && opt.chineseForBlack && side === BLACK) return CN_NUM[n - 1];
      return numChar(side, n);
    };

    let name;
    const rows = sameFileRows(sq, fc, piece);
    if (rows.length === 1) {
      name = pieceChar(side, type) + file(fc);
    } else {
      name = orderChar(side, rows.length, rows.indexOf(fr)) + pieceChar(side, type);
    }

    let tail;
    if (tr === fr) {
      tail = '平' + file(tc);
    } else {
      const forward = side === RED ? tr < fr : tr > fr;
      const diagonal = type === HORSE || type === ADVISOR || type === ELEPHANT;
      tail = (forward ? '进' : '退') + (diagonal ? file(tc) : count(Math.abs(tr - fr)));
    }
    return name + tail;
  }

  /* ICCS 坐标：列 a~i（从红方视角自左向右），行 0~9（红方底线为 0），如 h2e2 */
  function moveToICCS(move) {
    const from = move & 127, to = (move >> 7) & 127;
    const cell = sq => String.fromCharCode(97 + B.colOf(sq)) + (9 - B.rowOf(sq));
    return cell(from) + cell(to);
  }

  function iccsToMove(text) {
    const m = /^\s*([a-iA-I])([0-9])[-–—~至到]?([a-iA-I])([0-9])\s*$/.exec(String(text));
    if (!m) return -1;
    const from = B.sqOf(9 - +m[2], m[1].toLowerCase().charCodeAt(0) - 97);
    const to = B.sqOf(9 - +m[4], m[3].toLowerCase().charCodeAt(0) - 97);
    return B.mkMove(from, to);
  }

  const ICCS_INLINE = /([a-iA-I])([0-9])[-–—~至到]?([a-iA-I])([0-9])/;

  // 常见异体字归一化
  const CHAR_MAP = {
    '帥': '帅', '將': '将', '馬': '马', '傌': '马', '車': '车', '俥': '车', '砲': '炮', '後': '后', '進': '进',
    '１': '1', '２': '2', '３': '3', '４': '4', '５': '5', '６': '6', '７': '7', '８': '8', '９': '9'
  };
  const normalize = s => String(s).replace(/[帥將馬傌車俥砲後進１２３４５６７８９]/g, c => CHAR_MAP[c]);

  function isPieceChar(ch) {
    return Object.prototype.hasOwnProperty.call(typeOfChar, ch);
  }

  /**
   * 在当前局面的全部合法着法中查找与记谱文本匹配的着法。
   * 兼容：简体/繁体、全角数字、红方阿拉伯数字（炮2平5）、黑方汉字数字、ICCS 坐标（h2e2）。
   * @returns {number} 着法编码，找不到返回 -1
   */
  function parseMove(position, text) {
    const token = normalize(text).replace(/\s+/g, '');
    if (!token) return -1;
    const m = iccsToMove(token);
    if (m >= 0) return position.isLegal(m) ? m : -1;

    const sq = position.st.sq, side = position.st.side;
    const moves = position.legalMoves();
    for (let i = 0; i < moves.length; i++) {
      const mv = moves[i];
      if (moveToChinese(sq, side, mv) === token) return mv;
      if (moveToChinese(sq, side, mv, { arabicForRed: true }) === token) return mv;
      if (moveToChinese(sq, side, mv, { chineseForBlack: true }) === token) return mv;
    }
    // 三个以上兵/卒同线时，“中”与序号（二/2）两种写法都可能出现
    if (/^[前中后]/.test(token) || (/^[二1-9]/.test(token) && /^[二1-9][兵卒]/.test(token))) {
      const alt = token.replace(/^中/, side === RED ? '二' : '2').replace(/^[二2](?=[兵卒])/, '中');
      if (alt !== token) {
        for (let i = 0; i < moves.length; i++) {
          const mv = moves[i];
          if (moveToChinese(sq, side, mv) === alt) return mv;
          if (moveToChinese(sq, side, mv, { chineseForBlack: true }) === alt) return mv;
        }
      }
    }
    return -1;
  }

  XQ.notation = { pieceChar, typeOfChar, isPieceChar, fileChar, numChar, moveToChinese, moveToICCS, iccsToMove, parseMove, normalize, ICCS_INLINE };
})(typeof window !== 'undefined' ? window : globalThis);
