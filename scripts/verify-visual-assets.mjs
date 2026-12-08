// Visual asset library + upload security verification (no server needed).
//  1. Manifest integrity: every registered asset resolves locally, unique IDs/paths, valid formats, licenses, dimensions.
//  2. SVG sanitizer: a corpus of known XSS / external-load techniques is neutralised; legitimate SVGs survive.
//  3. Uploads: magic-byte checks, real dimensions, pixel-bomb limit, workspace isolation.
//
// Usage: npm run build && node scripts/verify-visual-assets.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-visual-'));
process.env.DATA_DIR = path.join(TMP, 'data');
const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;
const va = await import(dist('visualAssetService.js'));
const { store } = await import(dist('store.js'));

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: Boolean(cond) });
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const rejects = (fn, re) => {
  try {
    fn();
    return false;
  } catch (err) {
    return re ? re.test(String(err?.message || err)) : true;
  }
};

// ============================================================================
console.log('\n=== 1. Manifest integrity ===\n');
const LIB = path.join(ROOT, 'apps/api/assets/visual-library');
const assets = va.ensureVisualAssetLibrary();
const manifest = JSON.parse(fs.readFileSync(path.join(LIB, 'manifest/assets.json'), 'utf-8'));
const licenses = JSON.parse(fs.readFileSync(path.join(LIB, 'manifest/licenses.json'), 'utf-8'));
check('Manifest on disk matches the registry', manifest.length === assets.length && manifest.every((m, i) => m.id === assets[i].id), `${manifest.length} assets`);
const ids = new Set();
const paths = new Set();
const problems = [];
const REQUIRED = ['id', 'name', 'type', 'category', 'tags', 'description', 'relativePath', 'mimeType', 'format', 'width', 'height', 'license', 'source', 'creator', 'visualRoles', 'supportedThemes', 'altText', 'createdAt'];
for (const a of manifest) {
  if (ids.has(a.id)) problems.push(`duplicate id ${a.id}`);
  ids.add(a.id);
  if (paths.has(a.relativePath)) problems.push(`duplicate path ${a.relativePath}`);
  paths.add(a.relativePath);
  for (const k of REQUIRED) if (a[k] === undefined || a[k] === '' || (Array.isArray(a[k]) && a[k].length === 0)) problems.push(`${a.id}: missing ${k}`);
  const abs = path.resolve(LIB, a.relativePath);
  if (!abs.startsWith(LIB + path.sep)) problems.push(`${a.id}: path escapes library`);
  if (!fs.existsSync(abs)) problems.push(`${a.id}: file missing`);
  else {
    const buf = fs.readFileSync(abs);
    const ext = path.extname(abs).slice(1).toLowerCase();
    if (ext !== a.format && !(ext === 'jpg' && a.format === 'jpeg')) problems.push(`${a.id}: extension ${ext} != format ${a.format}`);
    if (a.format === 'svg' && !/<svg[\s>]/i.test(buf.toString('utf-8'))) problems.push(`${a.id}: not an SVG`);
    if (buf.length !== a.bytes) problems.push(`${a.id}: bytes ${buf.length} != manifest ${a.bytes}`);
  }
  if (!(a.width > 0 && a.height > 0)) problems.push(`${a.id}: invalid dimensions`);
  if (/https?:\/\//i.test(JSON.stringify(a)) && !/^WonderTech/.test(a.source)) problems.push(`${a.id}: external URL in record`);
  if (!licenses.some((l) => l.id === a.id && l.license === a.license)) problems.push(`${a.id}: license record mismatch`);
}
check('Every asset: unique id/path, file exists, format/bytes/dimensions/license metadata valid', problems.length === 0, problems.slice(0, 6).join('; '));
const externalRefs = manifest.filter((a) => a.format === 'svg').filter((a) => /(?:href|src)\s*=\s*["']\s*(?:https?:)?\/\//i.test(fs.readFileSync(path.resolve(LIB, a.relativePath), 'utf-8')));
check('No built-in asset loads anything from the network', externalRefs.length === 0, externalRefs.map((a) => a.id).join(', '));
const dataUri = va.getAssetDataUri(manifest[0].id);
check('Built-in assets resolve to self-contained data URIs for offline export', /^data:image\/svg\+xml;base64,/.test(dataUri || ''));
const categories = [...new Set(manifest.map((a) => a.category))];
console.log(`     library: ${manifest.length} assets across ${categories.length} categories (${categories.join(', ')})`);

// ============================================================================
console.log('\n=== 2. SVG sanitizer: malicious corpus ===\n');
const ATTACKS = {
  'script element': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="1" height="1"/></svg>',
  'nested script reassembly': '<svg><scr<script></script>ipt>alert(1)</script></svg>',
  'unclosed script': '<svg><script>alert(1)<rect/></svg>',
  'slash-separated onload': '<svg/onload=alert(1)><rect/></svg>',
  'event handler on child': '<svg><rect onclick="alert(1)" width="5"/></svg>',
  'upper-case handler': '<svg><rect ONMOUSEOVER="alert(1)"/></svg>',
  'javascript href': '<svg><a href="javascript:alert(1)"><rect/></a></svg>',
  'entity-encoded javascript': '<svg><use href="java&#x73;cript:alert(1)"/></svg>',
  'xlink external use': '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="https://evil.example/x.svg#a"/></svg>',
  'protocol-relative use': '<svg><use href="//evil.example/x.svg#a"/></svg>',
  'data URI image': '<svg><image href="data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+"/></svg>',
  'foreignObject html': '<svg><foreignObject><iframe src="javascript:alert(1)"></iframe></foreignObject></svg>',
  'style block import': '<svg><style>@import url(https://evil.example/x.css); rect{fill:red}</style><rect/></svg>',
  'style attr external url': '<svg><rect style="fill:url(https://evil.example/p.svg#g)"/></svg>',
  'fill external url': '<svg><rect fill="url(https://evil.example/p.svg#g)"/></svg>',
  'animate to javascript': '<svg><a><animate attributeName="href" to="javascript:alert(1)"/><rect/></a></svg>',
  'set onmouseover': '<svg><set attributeName="onmouseover" to="alert(1)"/></svg>',
  'CDATA hidden script': '<svg><![CDATA[<script>alert(1)</script>]]><rect/></svg>',
  'comment hidden handler': '<svg><!--><rect onload=alert(1)>--><rect/></svg>'
};
const DANGEROUS = /<\s*(script|style|foreignobject|iframe|image|animate|set|a)\b|\bon[a-z]+\s*=|javascript:|https?:|\/\/evil|data:/i;
const leaked = [];
for (const [label, svg] of Object.entries(ATTACKS)) {
  let out;
  try {
    out = va.sanitizeSvgMarkup(svg);
  } catch {
    continue; // rejected outright is also safe
  }
  if (DANGEROUS.test(out.replace(/xmlns(:xlink)?="http:\/\/www\.w3\.org\/[^"]*"/g, ''))) leaked.push(`${label}: ${out.slice(0, 90)}`);
}
check(`All ${Object.keys(ATTACKS).length} attack payloads are neutralised (no script, handler, external or data URL survives)`, leaked.length === 0, leaked.join(' | '));
check('DOCTYPE / ENTITY declarations are rejected (entity-expansion / XXE)', rejects(() => va.sanitizeSvgMarkup('<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>'), /DOCTYPE/));
check('Non-SVG root is rejected', rejects(() => va.sanitizeSvgMarkup('<html><svg></svg></html>'), /root element/));

let legitBroken = [];
for (const a of manifest.filter((m) => m.format === 'svg')) {
  const original = fs.readFileSync(path.resolve(LIB, a.relativePath), 'utf-8');
  const cleaned = va.sanitizeSvgMarkup(original);
  const countEls = (s) => (s.match(/<(path|rect|circle|ellipse|line|polyline|polygon|text|g|stop|linearGradient|radialGradient|pattern)\b/gi) || []).length;
  if (countEls(cleaned) !== countEls(original)) legitBroken.push(`${a.id}: ${countEls(original)} -> ${countEls(cleaned)} drawing elements`);
}
check('Every built-in SVG survives sanitization with all drawing elements intact (no over-blocking)', legitBroken.length === 0, legitBroken.slice(0, 4).join('; '));
const gradient = va.sanitizeSvgMarkup('<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect fill="url(#g)" width="10" height="10"/><use href="#g"/></svg>');
check('Local references (url(#id), href="#id") are kept', /fill="url\(#g\)"/.test(gradient) && /href="#g"/.test(gradient), gradient);

// ============================================================================
console.log('\n=== 3. Uploads: signatures, real dimensions, pixel bombs, isolation ===\n');
store.data.workspaces.push({ id: 'ws_a', name: 'A', clientName: 'a', createdAt: '', updatedAt: '' }, { id: 'ws_b', name: 'B', clientName: 'b', createdAt: '', updatedAt: '' });
function png(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crcBuf = Buffer.concat([Buffer.from(type), data]);
    let c = ~0;
    for (const b of crcBuf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE((~c) >>> 0);
    return Buffer.concat([len, crcBuf, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * Math.min(height, 2));
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const okPng = va.uploadCustomWorkspaceAsset('ws_a', { name: 'logo', originalFilename: 'logo.png', buffer: png(320, 120) });
check('PNG upload records its real dimensions (not a fixed 1200x600)', okPng.width === 320 && okPng.height === 120, `${okPng.width}x${okPng.height}`);
check('A 100000x100000 PNG header (pixel bomb) is refused', rejects(() => va.uploadCustomWorkspaceAsset('ws_a', { name: 'bomb', originalFilename: 'b.png', buffer: png(100000, 100000) }), /maximum/));
check('A file with an image extension but wrong content is refused', rejects(() => va.uploadCustomWorkspaceAsset('ws_a', { name: 'x', originalFilename: 'x.png', buffer: Buffer.from('MZ\x90\x00 executable') }), /signature/));
const svgUp = va.uploadCustomWorkspaceAsset('ws_a', { name: 'svg', originalFilename: 'a.svg', buffer: Buffer.from('<svg width="40" height="20"><rect onload="alert(1)" width="4" height="4"/><script>alert(2)</script></svg>') });
const storedSvg = va.readVisualAssetBuffer(svgUp.id, 'ws_a').buffer.toString('utf-8');
check('Uploaded SVG is stored sanitised, with its real dimensions', !/onload|script/i.test(storedSvg) && svgUp.width === 40 && svgUp.height === 20, storedSvg);
check('Workspace B cannot read workspace A\'s uploaded asset', va.readVisualAssetBuffer(okPng.id, 'ws_b') === null && va.getAssetDataUri(okPng.id, 'ws_b') === null);
check('Workspace B cannot delete workspace A\'s uploaded asset', va.deleteCustomWorkspaceAsset('ws_b', okPng.id) === false && va.readVisualAssetBuffer(okPng.id, 'ws_a') !== null);
check('Invalid workspace ids cannot escape the asset folder', rejects(() => va.uploadCustomWorkspaceAsset('../../etc', { name: 'x', originalFilename: 'x.png', buffer: png(4, 4) })));

const failed = results.filter((r) => !r.ok);
console.log(`\n=== Summary: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed ===\n`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  // ignore
}
process.exit(failed.length ? 1 : 0);
