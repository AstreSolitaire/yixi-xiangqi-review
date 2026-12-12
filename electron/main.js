'use strict';
/* 弈析 · 桌面应用入口（Electron 主进程）：启动本地服务、创建窗口、提供原生的打开/保存文件对话框。 */
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { startServer } = require('../lib/server');
const { userDataDir } = require('../lib/paths');

const APP_NAME = '弈析象棋复盘助手';
const SMOKE = !!process.env.YIXI_SMOKE; // 冒烟测试：界面自检后自动退出
const SMOKE_SHOT = process.env.YIXI_SMOKE_SHOT; // 冒烟测试时把窗口截成这个路径的 PNG（可选）
let server = null;
let win = null;
let base = '';

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    title: APP_NAME,
    backgroundColor: '#f3eee4',
    show: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'app', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  win.removeMenu();
  win.once('ready-to-show', () => {
    if (!SMOKE) win.show();
    else if (SMOKE_SHOT) win.showInactive(); // 需要截图时才显示窗口
  });
  win.on('closed', () => {
    win = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(base)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
  win.loadURL(base);
}

function registerIpc(dataDir) {
  // 只响应我们自己页面的调用
  const fromApp = event => {
    try {
      return event.senderFrame.url.startsWith(base);
    } catch (e) {
      return false;
    }
  };
  ipcMain.handle('app:info', event => (fromApp(event) ? { version: app.getVersion(), desktop: true, dataDir } : null));
  ipcMain.handle('app:quit', event => {
    if (fromApp(event)) app.quit();
  });
  // 冒烟测试：界面自检后把结果发回来，主进程据此设置退出码（0 通过；3 自检失败；2 超时）
  let smokeDone = false;
  ipcMain.on('app:ready', (event, info) => {
    if (!SMOKE || smokeDone || !fromApp(event)) return;
    console.log('SMOKE renderer ready ' + JSON.stringify(info || {}));
  });
  ipcMain.on('app:smoke', (event, result) => {
    if (!SMOKE || smokeDone || !fromApp(event)) return;
    smokeDone = true;
    console.log('SMOKE_RESULT ' + JSON.stringify(result));
    setTimeout(async () => {
      if (SMOKE_SHOT && win && !win.isDestroyed()) {
        try {
          const image = await win.webContents.capturePage();
          fs.writeFileSync(SMOKE_SHOT, image.toPNG());
        } catch (e) {
          console.error('截图失败：' + e.message);
        }
      }
      app.exit(result && result.ok ? 0 : 3);
    }, 300);
  });

  ipcMain.handle('dialog:saveFile', async (event, opts) => {
    if (!win || !fromApp(event)) return { canceled: true };
    const result = await dialog.showSaveDialog(win, {
      title: '保存棋谱',
      defaultPath: path.join(app.getPath('documents'), (opts && opts.name) || '棋谱.txt'),
      filters: (opts && opts.filters) || [{ name: '文本棋谱', extensions: ['txt'] }]
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    try {
      await fsp.writeFile(result.filePath, (opts && opts.content) || '', 'utf8'); // 路径由用户在系统对话框里选定
    } catch (e) {
      return { error: '保存失败：' + e.message };
    }
    return { canceled: false, path: result.filePath };
  });

  ipcMain.handle('dialog:openFile', async (event, opts) => {
    if (!win || !fromApp(event)) return { canceled: true };
    const result = await dialog.showOpenDialog(win, {
      title: '导入棋谱',
      properties: ['openFile'],
      filters: (opts && opts.filters) || [{ name: '棋谱文件', extensions: ['txt', 'json', 'pgn'] }]
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    const file = result.filePaths[0];
    try {
      const stat = await fsp.stat(file);
      if (stat.size > 8 * 1024 * 1024) return { error: '文件太大，可能不是棋谱文件' };
      return { canceled: false, name: path.basename(file), content: await fsp.readFile(file, 'utf8') };
    } catch (e) {
      return { error: '读取失败：' + e.message };
    }
  });
}

// 设置、棋谱库放在 %APPDATA%\yixi-xiangqi-review，与“启动弈析.bat”（浏览器模式）共用同一份数据
const userData = userDataDir();
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    app.setAppUserModelId('local.yixi.xiangqi');
    try {
      await app.setAppLogsPath();
    } catch (e) { /* 旧版本不支持，忽略 */ }
    const dataDir = path.join(app.getPath('userData'), 'data');
    const started = await startServer({
      appDir: path.join(__dirname, '..', 'app'),
      dataDir,
      version: app.getVersion(),
      desktop: true,
      port: 16888
    });
    if (started.reused) {
      // 另一个实例（例如浏览器模式启动的服务）已占用端口：本进程换一个端口自己再起一个
      const again = await startServer({ appDir: path.join(__dirname, '..', 'app'), dataDir, version: app.getVersion(), desktop: true, port: started.port + 1 });
      server = again.server;
      base = again.url;
    } else {
      server = started.server;
      base = started.url;
    }
    sessionHardening();
    registerIpc(dataDir);
    createWindow();
    if (SMOKE) setTimeout(() => { console.error('SMOKE_TIMEOUT'); app.exit(2); }, 40000).unref();
  });
}

function sessionHardening() {
  // 界面不需要任何系统权限，只放行“写入剪贴板”（保存对话框里的“复制到剪贴板”）
  const allowed = permission => permission === 'clipboard-sanitized-write' || permission === 'clipboard-write';
  try {
    const { session } = require('electron');
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(allowed(permission)));
    session.defaultSession.setPermissionCheckHandler((wc, permission) => allowed(permission));
  } catch (e) { /* 权限接口不可用时忽略 */ }
}

process.on('uncaughtException', err => {
  console.error('主进程异常：', err);
});
