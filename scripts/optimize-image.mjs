#!/usr/bin/env node

// Resize and compress images for the web, and update the pages that use them.
//
// Usage:
//   node scripts/optimize-image.mjs <file>... [--max 1200] [--text] [--webp] [--quality N]
//                                   [--no-html] [--dry-run]
//
//   --max N      longest side in px (default 1200; use 1600 for Interviews)
//   --text       image is mostly text (poster, press clipping): save as WebP
//                at higher quality so small text stays crisp
//   --webp       save a photo as WebP instead of JPEG. Use it when a detailed
//                photo (fine patterns, foliage) stays too big as JPEG
//   --quality N  override the starting quality (JPEG 80, WebP 82, --text 88),
//                on the usual 0–100 scale of most image tools
//   --no-html    don't edit the pages; only print what to change
//   --dry-run    show what would happen; write nothing
//
// What it does to each file:
//   - shrinks it to --max px on the long side (never enlarges)
//   - photos stay/become JPEG; WebP stays WebP; --text and PNGs with
//     transparency become WebP; opaque PNGs become JPEG
//   - strips EXIF/camera metadata, keeps the color profile
//   - never makes a file bigger, and leaves a file alone if it's already the
//     right size and format and re-encoding would save under 25%
//   - if the extension changes, writes the new file and deletes the old one
//   - updates every root *.html that uses it: the <img> src, its width/height,
//     and JSON-LD / og:image URLs (unless --no-html)
//
// Needs macOS `sips` (built in) and, for WebP, `cwebp` (brew install webp).
// Afterwards, run: node scripts/check-images.mjs

import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { imageInfo, stripJpegMetadata } from './lib/image-info.mjs';
import { resolveRef } from './lib/asset-refs.mjs';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const VALUE_OPTS = new Set(['--max', '--quality']);
const files = args.filter((a, i) => !a.startsWith('--') && !VALUE_OPTS.has(args[i - 1]));

const MAX = Number(opt('max', 1200));
const TEXT = flag('text');
const WEBP = flag('webp');
const DRY = flag('dry-run');
const HTML = !flag('no-html');
const QUALITY = opt('quality', null);

if (!files.length || !Number.isFinite(MAX)) {
  console.error('Usage: node scripts/optimize-image.mjs <file>... [--max 1200] [--text] [--webp] [--quality N] [--no-html] [--dry-run]');
  process.exit(2);
}

function findTool(name, extra = []) {
  for (const dir of [...(process.env.PATH || '').split(':'), ...extra]) {
    const p = path.join(dir, name);
    if (dir && fs.existsSync(p)) return p;
  }
  return null;
}
const SIPS = findTool('sips', ['/usr/bin']);
const CWEBP = findTool('cwebp', ['/opt/homebrew/bin', '/usr/local/bin']);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'optimize-image-'));
process.on('exit', () => fs.rmSync(tmpDir, { recursive: true, force: true }));

// sips (Apple ImageIO) uses its own quality scale: its 55 gives about the
// same file size and PSNR as quality 80 in libjpeg-based tools (measured on
// this site's photos, #212). Convert so --quality means the usual thing.
const SIPS_OFFSET = 25;

function encodeJpeg(input, size, q) {
  if (!SIPS) throw new Error('sips not found (it ships with macOS)');
  q = Math.max(1, q - SIPS_OFFSET);
  const out = path.join(tmpDir, `out-${q}.jpg`);
  const resize = size ? ['-z', String(size.height), String(size.width)] : [];
  execFileSync(SIPS, [...resize, '-s', 'format', 'jpeg', '-s', 'formatOptions', String(q), input, '--out', out], { stdio: 'pipe' });
  return stripJpegMetadata(fs.readFileSync(out));
}

function encodeWebp(input, size, q) {
  if (!CWEBP) throw new Error('cwebp not found. Install it with: brew install webp');
  const out = path.join(tmpDir, `out-${q}.webp`);
  const resize = size ? ['-resize', String(size.width), String(size.height)] : [];
  execFileSync(CWEBP, ['-quiet', '-q', String(q), '-m', '6', '-metadata', 'icc', ...resize, input, '-o', out], { stdio: 'pipe' });
  return fs.readFileSync(out);
}

const kb = (n) => `${Math.round(n / 1024)} KB`;
const results = [];
let failed = 0;

for (const arg of files) {
  const rel = path.relative(ROOT, path.resolve(arg)).split(path.sep).join('/').normalize('NFC');
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) { console.error(`✗ ${arg}: not found`); failed++; continue; }
  const info = imageInfo(file);
  if (!info || info.format === 'gif') { console.error(`✗ ${rel}: not a PNG, JPEG or WebP`); failed++; continue; }
  if (info.orientation && info.orientation !== 1) {
    console.error(`✗ ${rel}: has an EXIF rotation flag (${info.orientation}). Rotate it upright first (e.g. in Preview), then rerun.`);
    failed++; continue;
  }

  const ext = path.extname(rel);
  let target;
  if (TEXT || WEBP || info.format === 'webp' || (info.format === 'png' && info.alpha)) target = 'webp';
  else target = 'jpeg';
  const newExt = target === 'webp' ? '.webp' : (info.format === 'jpeg' ? ext : '.jpg');
  const newRel = rel.slice(0, -ext.length) + newExt;

  const long = Math.max(info.width, info.height);
  const scale = Math.min(1, MAX / long);
  const size = scale < 1 ? { width: Math.round(info.width * scale), height: Math.round(info.height * scale) } : null;
  const finalW = size?.width ?? info.width;
  const finalH = size?.height ?? info.height;
  const oldBytes = fs.statSync(file).size;
  const changesFormat = newRel !== rel;

  // Start at the target quality, step down until the file is smaller than the
  // original (or quality 70). Resizing or a format change alone may already do it.
  const q0 = Number(QUALITY ?? (target === 'webp' ? (TEXT ? 88 : 82) : 80));
  let data, q;
  try {
    for (q = q0; q >= 70; q -= 3) {
      data = target === 'webp' ? encodeWebp(file, size, q) : encodeJpeg(file, size, q);
      if (data.length < oldBytes) break;
    }
  } catch (e) {
    console.error(`✗ ${rel}: ${e.message}`); failed++; continue;
  }

  // Already the right size and format: re-encoding a lossy file costs quality
  // every time, so only do it when it saves a lot (e.g. an uncompressed export).
  if (!size && !changesFormat && data.length > oldBytes * 0.75) {
    console.log(`= ${rel}: already ${info.width}×${info.height}, ${kb(oldBytes)}; re-encoding would save little. Left as is.`);
    continue;
  }
  if (data.length >= oldBytes) {
    console.log(`! ${rel}: the result (${kb(data.length)}) isn't smaller than the original (${kb(oldBytes)}). Left as is.`);
    continue;
  }

  if (!DRY) {
    fs.writeFileSync(path.join(ROOT, newRel), data);
    if (changesFormat) fs.rmSync(file);
  }
  console.log(`✓ ${rel}${changesFormat ? ` → ${path.basename(newRel)}` : ''}`);
  console.log(`    ${info.width}×${info.height} ${kb(oldBytes)} → ${finalW}×${finalH} ${kb(data.length)} (${target.toUpperCase()} q${q})`);
  results.push({ old: rel, new: newRel, width: finalW, height: finalH });
}

// --- update pages ------------------------------------------------------------
if (results.length) {
  const byOld = new Map(results.map((r) => [r.old, r]));
  const swapExt = (raw, r) => {
    const oldExt = path.extname(r.old);
    return r.new === r.old || !raw.endsWith(oldExt) ? raw : raw.slice(0, -oldExt.length) + path.extname(r.new);
  };
  console.log(HTML && !DRY ? '\nPages updated:' : '\nPages to update:');
  let touched = 0;
  for (const pageFile of fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')).sort()) {
    const before = fs.readFileSync(path.join(ROOT, pageFile), 'utf8');
    const notes = [];
    let html = before.replace(/<img\b[^>]*>/gi, (tag) => {
      const m = tag.match(/\ssrc="([^"]*)"/i);
      const r = m && byOld.get(resolveRef(m[1], pageFile));
      if (!r) return tag;
      let t = tag.replace(m[0], ` src="${swapExt(m[1], r)}"`);
      t = t.replace(/(\swidth=")\d+(")/i, `$1${r.width}$2`).replace(/(\sheight=")\d+(")/i, `$1${r.height}$2`);
      if (!/\swidth="/i.test(t)) notes.push(`${path.basename(r.new)}: <img> has no width/height; consider width="${r.width}" height="${r.height}"`);
      else if (t !== tag) notes.push(`${path.basename(r.new)}: ${r.new !== r.old ? 'src + ' : ''}width="${r.width}" height="${r.height}"`);
      return t;
    });
    html = html.replace(/"(https:\/\/heathermedwards\.com\/[^"]+)"/g, (whole, url) => {
      const r = byOld.get(resolveRef(url, pageFile));
      if (!r || r.new === r.old) return whole;
      notes.push(`${path.basename(r.new)}: absolute URL (JSON-LD / meta)`);
      return `"${swapExt(url, r)}"`;
    });
    if (html !== before || notes.length) {
      touched++;
      console.log(`  ${pageFile}`);
      for (const n of notes) console.log(`    - ${n}`);
      if (HTML && !DRY && html !== before) fs.writeFileSync(path.join(ROOT, pageFile), html);
    }
  }
  if (!touched) console.log('  (no changes needed)');

  // Anything else that still names a renamed file (CSS, JS, docs) must be fixed by hand.
  for (const r of results.filter((x) => x.new !== x.old)) {
    const base = path.basename(r.old);
    const hits = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const p = path.posix.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(css|js|mjs|json|xml|md)$/.test(e.name) && fs.readFileSync(path.join(ROOT, p), 'utf8').includes(base)) hits.push(p);
      }
    };
    walk('.');
    if (hits.length) console.log(`\n! ${base} is still named in: ${hits.join(', ')}. Update those by hand.`);
  }
}

console.log(DRY ? '\nDry run: nothing was written.' : '\nNext: node scripts/check-images.mjs');
process.exit(failed ? 1 : 0);
