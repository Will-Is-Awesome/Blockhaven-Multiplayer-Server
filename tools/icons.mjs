// Draws the app's icon (an original drawing: a grass block with three players' dots joined to it)
// and writes every file the app and its installers need. Run: node tools/icons.mjs
// Needs Playwright with Chromium (only for this tool; it is not a dependency of the app).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(import.meta.url)('playwright');

const svg = (flat = false) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  ${flat ? '' : '<rect x="16" y="16" width="480" height="480" rx="96" fill="#171b24"/><rect x="16" y="16" width="480" height="480" rx="96" fill="none" stroke="#2c3444" stroke-width="8"/>'}
  <g stroke="#7fd4ff" stroke-width="14" stroke-linecap="round" opacity="0.9">
    <line x1="256" y1="150" x2="256" y2="92"/><line x1="150" y1="212" x2="98" y2="170"/><line x1="362" y1="212" x2="414" y2="170"/>
  </g>
  <circle cx="256" cy="80" r="30" fill="#7fd4ff"/><circle cx="86" cy="160" r="30" fill="#ffd27f"/><circle cx="426" cy="160" r="30" fill="#ff9d7f"/>
  <polygon points="256,150 400,232 256,314 112,232" fill="#6cc04a"/>
  <polygon points="112,232 256,314 256,440 112,358" fill="#8a5a36"/>
  <polygon points="400,232 256,314 256,440 400,358" fill="#6e4528"/>
  <polygon points="112,232 256,314 256,344 112,262" fill="#4f9a34"/>
  <polygon points="400,232 256,314 256,344 400,262" fill="#3f8229"/>
</svg>`;

const browser = await chromium.launch();
async function png(size, flat = false) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<body style="margin:0;background:transparent">${svg(flat).replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
  const buf = await page.screenshot({ omitBackground: true });
  await page.close();
  return buf;
}
const p512 = await png(512), p256 = await png(256), p32 = await png(32, true), p16 = await png(16, true), p64 = await png(64, true);
await browser.close();

/** An .ico holding PNG pictures (Windows Vista and newer read these). */
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach(([size, buf], i) => {
    const o = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, o); head.writeUInt8(size >= 256 ? 0 : size, o + 1);
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(buf.length, o + 8); head.writeUInt32LE(at, o + 12);
    at += buf.length;
  });
  return Buffer.concat([head, ...images.map(([, b]) => b)]);
}
/** An .icns holding PNG pictures. */
function icns(entries) {
  const parts = entries.map(([type, buf]) => { const h = Buffer.alloc(8); h.write(type, 0, 'ascii'); h.writeUInt32BE(buf.length + 8, 4); return Buffer.concat([h, buf]); });
  const body = Buffer.concat(parts), h = Buffer.alloc(8);
  h.write('icns', 0, 'ascii'); h.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([h, body]);
}

const write = (rel, buf) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), buf); };
const theIco = ico([[16, await pngOf(16)], [32, await pngOf(32)], [48, await pngOf(48)], [256, p256]]);
async function pngOf(size) { const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: size, height: size } }); await pg.setContent(`<body style="margin:0;background:transparent">${svg(size < 48).replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`); const out = await pg.screenshot({ omitBackground: true }); await b.close(); return out; }
write('build/icon.png', p512); write('build/icon.ico', theIco); write('build/icon.icns', icns([['ic08', p256], ['ic09', p512]]));
write('src/assets/icon.png', p256); write('src/assets/icon.ico', theIco);
write('src/assets/tray.png', p16); write('src/assets/tray@2x.png', p32); write('src/assets/tray-large.png', p64);
console.log('icons written');
