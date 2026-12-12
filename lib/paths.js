'use strict';
/* 弈析 · 数据目录：桌面版与“启动弈析.bat”（浏览器模式）共用 %APPDATA%\yixi-xiangqi-review，
 * 这样两种打开方式看到的是同一份设置（含 API Key）和棋谱库。 */
const path = require('path');
const os = require('os');

function userDataDir() {
  const base = process.env.APPDATA || path.join(os.homedir(), '.config');
  return path.join(base, 'yixi-xiangqi-review');
}

function dataDir() {
  return path.join(userDataDir(), 'data');
}

module.exports = { userDataDir, dataDir };
