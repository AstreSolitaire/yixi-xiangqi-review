'use strict';
/* 生成应用图标：用 Edge 的无界面模式把 tools/icon-src.html 截成 1024×1024 的透明 PNG，
 * 再缩放出 256/48/32/16 四种尺寸，写成 app/assets/icon.png（界面与窗口图标）和 build/icon.ico（安装包与 exe 图标）。
 * 只依赖 Node 内置模块。运行：npm run icon */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'yixi-icon-'));
const shot = path.join(work, 'icon-1024.png');

function findEdge() {
  const candidates = [
    [process.env['PROGRAMFILES(X86)'], 'Microsoft\\Edge\\Application\\msedge.exe'],
    [process.env.PROGRAMFILES, 'Microsoft\\Edge\\Application\\msedge.exe'],
    [process.env.LOCALAPPDATA, 'Microsoft\\Edge\\Application\\msedge.exe']
  ];
  for (const [base, rel] of candidates) if (base && fs.existsSync(path.join(base, rel))) return path.join(base, rel);
  return null;
}

function shoot() {
  const edge = findEdge();
  if (!edge) throw new Error('没有找到 Microsoft Edge，无法渲染图标');
  const page = 'file:///' + path.join(__dirname, 'icon-src.html').replace(/\\/g, '/');
  execFileSync(edge, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--force-device-scale-factor=1',
    `--screenshot=${shot}`, '--window-size=1024,1024', '--default-background-color=00000000',
    `--user-data-dir=${path.join(work, 'profile')}`, page
  ], { stdio: 'ignore', timeout: 90000 });
  if (!fs.existsSync(shot)) throw new Error('Edge 没有生成截图');
  return fs.readFileSync(shot);
}

/* ---------------------------------------------------------------- PNG 解码（8 位 RGB/RGBA，非隔行） */
function decodePNG(buf) {
  let w, h, bpp;
  const idat = [];
  for (let p = 8; p < buf.length;) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error('不支持的 PNG 格式（需要 8 位、非隔行）');
      bpp = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (!bpp) throw new Error('不支持的 PNG 颜色类型');
    } else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      let v = raw[line + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + x] = v & 255;
    }
  }
  if (bpp === 3) {
    const rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = px[i * 3];
      rgba[i * 4 + 1] = px[i * 3 + 1];
      rgba[i * 4 + 2] = px[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    }
    return { w, h, px: rgba };
  }
  return { w, h, px };
}

/* 缩小：面积加权平均（支持非整数倍，如 1024→48）。颜色先乘 alpha，避免透明边缘发黑 */
function shrink(img, size) {
  const scale = img.w / size;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const sy0 = y * scale, sy1 = (y + 1) * scale;
    const ry0 = Math.floor(sy0), ry1 = Math.min(img.h - 1, Math.floor(sy1 - 1e-9));
    for (let x = 0; x < size; x++) {
      const sx0 = x * scale, sx1 = (x + 1) * scale;
      const rx0 = Math.floor(sx0), rx1 = Math.min(img.w - 1, Math.floor(sx1 - 1e-9));
      let r = 0, g = 0, b = 0, a = 0, wsum = 0;
      for (let sy = ry0; sy <= ry1; sy++) {
        const wy = Math.min(sy1, sy + 1) - Math.max(sy0, sy);
        for (let sx = rx0; sx <= rx1; sx++) {
          const w = wy * (Math.min(sx1, sx + 1) - Math.max(sx0, sx));
          const i = (sy * img.w + sx) * 4;
          const al = img.px[i + 3];
          r += img.px[i] * al * w;
          g += img.px[i + 1] * al * w;
          b += img.px[i + 2] * al * w;
          a += al * w;
          wsum += w;
        }
      }
      const o = (y * size + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
      }
      out[o + 3] = Math.round(a / wsum);
    }
  }
  return { w: size, h: size, px: out };
}

/* ---------------------------------------------------------------- PNG 编码 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = buf => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG(img) {
  const rowBytes = img.w * 4;
  const raw = Buffer.alloc((rowBytes + 1) * img.h);
  for (let y = 0; y < img.h; y++) img.px.copy(raw, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.w, 0);
  ihdr.writeUInt32BE(img.h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------------------------------------------------------------- ICO：小尺寸用未压缩的 32 位位图，256 用 PNG（Windows 的推荐做法） */
function bmpEntry(img) {
  const maskRow = Math.ceil(img.w / 32) * 4;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(img.w, 4);
  header.writeInt32LE(img.h * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(img.w * img.h * 4 + maskRow * img.h, 20);
  const dib = Buffer.alloc(img.w * img.h * 4 + maskRow * img.h);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const s = (y * img.w + x) * 4;
      const d = ((img.h - 1 - y) * img.w + x) * 4; // 自下而上存放
      dib[d] = img.px[s + 2];
      dib[d + 1] = img.px[s + 1];
      dib[d + 2] = img.px[s];
      dib[d + 3] = img.px[s + 3];
    }
  }
  return Buffer.concat([header, dib]);
}
function buildICO(entries) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = head.length + dir.length;
  entries.forEach((e, i) => {
    dir[i * 16] = e.size >= 256 ? 0 : e.size;
    dir[i * 16 + 1] = dir[i * 16];
    dir.writeUInt16LE(1, i * 16 + 4);
    dir.writeUInt16LE(32, i * 16 + 6);
    dir.writeUInt32LE(e.data.length, i * 16 + 8);
    dir.writeUInt32LE(offset, i * 16 + 12);
    offset += e.data.length;
  });
  return Buffer.concat([head, dir, ...entries.map(e => e.data)]);
}

function main() {
  const big = decodePNG(shoot());
  if (big.w !== 1024 || big.h !== 1024) throw new Error(`截图尺寸是 ${big.w}×${big.h}，期望 1024×1024`);
  const at = (x, y) => Array.from(big.px.subarray((y * big.w + x) * 4, (y * big.w + x) * 4 + 4));
  const corner = at(6, 6), center = at(512, 512);
  if (corner[3] > 8) throw new Error('截图四角不是透明的，背景色设置没有生效');
  if (center[3] < 250) throw new Error('截图中心像素不是实心的，页面可能没有渲染出来');

  const img256 = shrink(big, 256);
  fs.mkdirSync(path.join(root, 'app', 'assets'), { recursive: true });
  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  const png256 = encodePNG(img256);
  fs.writeFileSync(path.join(root, 'app', 'assets', 'icon.png'), png256);
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), png256);
  fs.writeFileSync(path.join(root, 'build', 'icon.ico'), buildICO([
    { size: 16, data: bmpEntry(shrink(big, 16)) },
    { size: 32, data: bmpEntry(shrink(big, 32)) },
    { size: 48, data: bmpEntry(shrink(big, 48)) },
    { size: 256, data: png256 }
  ]));
  console.log(`图标已生成：app/assets/icon.png、build/icon.png、build/icon.ico（中心色 rgba(${center.join(',')})）`);
}

try {
  main();
} catch (e) {
  console.error('生成图标失败：' + e.message);
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
