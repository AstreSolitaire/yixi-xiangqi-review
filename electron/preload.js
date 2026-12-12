'use strict';
/* 弈析 · 预加载脚本：向界面暴露极少量、受控的桌面能力。 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('yixiDesktop', {
  isDesktop: true,
  isSmoke: !!process.env.YIXI_SMOKE, // 冒烟测试：界面就绪后自检并自动退出
  getInfo: () => ipcRenderer.invoke('app:info'),
  quit: () => ipcRenderer.invoke('app:quit'),
  ready: () => ipcRenderer.send('app:ready'),
  smoke: result => ipcRenderer.send('app:smoke', result),
  saveFile: opts => ipcRenderer.invoke('dialog:saveFile', opts),
  openFile: opts => ipcRenderer.invoke('dialog:openFile', opts)
});
