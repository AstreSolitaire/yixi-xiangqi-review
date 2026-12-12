/* 弈析 · 中国象棋复盘助手 — 本地数据存储
 * 桌面版/本地服务模式下数据保存在本程序的 data 目录；直接用浏览器打开页面时退回 localStorage。 */
(function (root) {
  'use strict';
  const XQ = (root.XQ = root.XQ || {});
  const PREFIX = 'yixi.';
  const KEYS = ['settings', 'library'];

  const Store = {
    mode: 'local',
    info: null,

    async init() {
      try {
        const r = await fetch('api/ping', { cache: 'no-store', signal: AbortSignal.timeout(2500) });
        if (r.ok) {
          this.info = await r.json();
          this.mode = 'server';
        }
      } catch (e) {
        this.mode = 'local';
      }
      return this.mode;
    },

    async get(key, fallback) {
      if (KEYS.indexOf(key) < 0) throw new Error('未知的数据项：' + key);
      try {
        if (this.mode === 'server') {
          const r = await fetch(`api/data/${key}`, { cache: 'no-store' });
          if (r.ok) return await r.json();
        } else {
          const raw = localStorage.getItem(PREFIX + key);
          if (raw != null) return JSON.parse(raw);
        }
      } catch (e) { /* 读取失败按“没有数据”处理 */ }
      return fallback;
    },

    async set(key, value) {
      if (KEYS.indexOf(key) < 0) throw new Error('未知的数据项：' + key);
      if (this.mode === 'server') {
        const r = await fetch(`api/data/${key}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
        if (!r.ok) throw new Error('写入本地数据失败（HTTP ' + r.status + '）');
      } else {
        localStorage.setItem(PREFIX + key, JSON.stringify(value));
      }
    }
  };

  XQ.Store = Store;
})(typeof window !== 'undefined' ? window : globalThis);
