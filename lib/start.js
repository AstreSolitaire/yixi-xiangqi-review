'use strict';
/* 弈析 · 浏览器模式启动器：启动本地服务，并用系统浏览器（Edge / Chrome 的“应用”窗口）打开界面。
 * 不需要 Electron，适合直接从源码运行：双击“启动弈析.bat”。
 * 界面关闭后服务不会再收到请求，闲置一段时间后自动退出，不会留下后台进程。 */
const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const { startServer } = require('./server');
const { dataDir } = require('./paths');

const FIRST_CONTACT_MS = 3 * 60 * 1000; // 启动后这么久还没有页面连上来：退出
const IDLE_EXIT_MS = 3 * 60 * 1000; // 页面关闭（不再有请求）这么久之后：退出

function findBrowser() {
  const candidates = [
    [process.env['PROGRAMFILES(X86)'], 'Microsoft\\Edge\\Application\\msedge.exe'],
    [process.env.PROGRAMFILES, 'Microsoft\\Edge\\Application\\msedge.exe'],
    [process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe'],
    [process.env.PROGRAMFILES, 'Google\\Chrome\\Application\\chrome.exe'],
    [process.env['PROGRAMFILES(X86)'], 'Google\\Chrome\\Application\\chrome.exe']
  ];
  for (const [base, rel] of candidates) {
    if (!base) continue;
    const file = path.join(base, rel);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/* 能用就用“应用”窗口（没有地址栏，看起来像独立软件），否则交给默认浏览器 */
function openBrowser(url) {
  const browser = findBrowser();
  if (browser) {
    const args = [`--app=${url}`, '--window-size=1400,920', '--no-first-run'];
    spawn(browser, args, { detached: true, stdio: 'ignore' }).on('error', () => openDefault(url)).unref();
    return path.basename(browser);
  }
  openDefault(url);
  return '默认浏览器';
}

function openDefault(url) {
  if (process.platform === 'win32') exec(`start "" "${url}"`);
  else if (process.platform === 'darwin') exec(`open "${url}"`);
  else exec(`xdg-open "${url}"`);
}

async function main() {
  const port = Number(process.env.YIXI_PORT) || undefined;
  const started = await startServer({
    appDir: path.join(__dirname, '..', 'app'),
    dataDir: dataDir(),
    version: require(path.join(__dirname, '..', 'package.json')).version,
    desktop: false,
    allowShutdown: true,
    port
  });
  if (!started.server) {
    // 已经有一个弈析服务在运行：直接在浏览器里打开它
    console.log(`弈析已经在运行：${started.url}`);
    openBrowser(started.url);
    return;
  }

  console.log('弈析 · 中国象棋复盘助手');
  console.log(`界面地址：${started.url}`);
  console.log(`数据目录：${dataDir()}`);
  console.log('关闭浏览器里的弈析窗口后，本服务会在几分钟内自动退出；也可以直接关闭本窗口。\n');

  // 闲置自动退出：界面每隔一分钟会请求一次 api/ping，页面关掉后就不再有请求
  let lastSeen = null;
  started.server.on('request', () => (lastSeen = Date.now()));
  const born = Date.now();
  const timer = setInterval(() => {
    const idle = lastSeen == null ? Date.now() - born > FIRST_CONTACT_MS : Date.now() - lastSeen > IDLE_EXIT_MS;
    if (idle) {
      console.log('界面已关闭，服务退出。');
      clearInterval(timer);
      started.server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1500).unref();
    }
  }, 15000);
  timer.unref();

  const how = process.env.YIXI_NO_OPEN ? null : openBrowser(started.url); // 设置 YIXI_NO_OPEN 可只起服务、不弹窗口
  console.log(how ? `已用${how}打开界面。` : '未自动打开浏览器（YIXI_NO_OPEN）。');
}

process.on('SIGINT', () => process.exit(0));
main().catch(e => {
  console.error('启动失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});
