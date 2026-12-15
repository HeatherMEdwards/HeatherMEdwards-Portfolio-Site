#!/usr/bin/env node

// Check that every page's assets exist and that its images are web-sized.
//
// Usage:
//   node scripts/check-images.mjs            check; exit 1 on any error
//   node scripts/check-images.mjs --unused   also list files in assets/ that no page uses
//
// It scans every *.html in the repo root for references into assets/:
// src, srcset, href and content attributes, inline style url(...), JSON-LD /
// og:image URLs on heathermedwards.com, url(...) inside linked CSS (fonts),
// and image paths inside linked JS. Paths are decoded (HTML entities and URL
// encoding) before checking, since filenames like "Walt & Nancy Meyer.webp"
// and "Lane County $1M Grant for Blue River.jpg" exist.
//
// Errors (exit 1):
//   - a referenced file doesn't exist
//   - an image is over its page's pixel or file-size limit (see LIMITS)
// Warnings (exit 0):
//   - a PNG over 100 KB with no alpha channel (a photo that should be JPEG/WebP)
//   - an <img> whose width/height attributes don't match the file's shape
//
// To fix an oversized image, run scripts/optimize-image.mjs on it.
// See the Images section of AGENTS.md.

import fs from 'fs';
import path from 'path';
import { imageInfo } from './lib/image-info.mjs';
import { resolveRef } from './lib/asset-refs.mjs';

const ROOT = process.cwd();

// ---------------------------------------------------------------------------
// Limits. `px` is the long side, `kb` the file size.
// A file used on several pages must meet the strictest of their limits.
//
// 1200px covers full-width images on 3× phones (430px CSS). Interviews keeps
// 1600px: its lightbox shows images full-screen.
const LIMITS = {
  default: { px: 1200, kb: 200 },
  pages: {
    interviews: { px: 1600, kb: 400 },
  },
};

// Deliberate exceptions, by path, with a reason. Keep this short.
//   'assets/images/faith/hero.jpg': { px: 2000, kb: 350, reason: 'full-width hero, measured 1280px CSS' },
const EXCEPTIONS = {
  'assets/images/404/404-world-signpost.jpg': { px: 1600, kb: 200, reason: 'full-width on desktop (1246px CSS at 1280), #212' },
};

// Images whose <img> width/height deliberately differ from the file's shape
// because CSS crops them (object-fit: cover). Skips the shape warning.
const CROPPED = {
  'assets/images/index/heather-edwards-headshot.jpg': 'object-fit: cover in assets/css/home.css',
};

const PNG_PHOTO_KB = 100;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg|avif)$/i;
// ---------------------------------------------------------------------------

const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')).sort();

// path -> Set of pages that use it
const uses = new Map();
// path -> list of { page, width, height } from <img> attributes
const imgAttrs = new Map();
const missing = [];
// basenames mentioned in JS (e.g. icon names joined to a folder at runtime)
const jsNames = new Set();
const scannedCss = new Map();

function addUse(p, page, where) {
  if (!p) return;
  if (!uses.has(p)) uses.set(p, new Set());
  uses.get(p).add(page);
  if (!fs.existsSync(path.join(ROOT, p))) missing.push({ page, path: p, where });
}

function scanCss(cssPath, page) {
  if (!scannedCss.has(cssPath)) {
    const refs = [];
    const file = path.join(ROOT, cssPath);
    if (fs.existsSync(file)) {
      const css = fs.readFileSync(file, 'utf8');
      for (const m of css.matchAll(/url\(\s*([^)]+?)\s*\)/g)) refs.push(resolveRef(m[1], cssPath));
    }
    scannedCss.set(cssPath, refs);
  }
  for (const r of scannedCss.get(cssPath)) addUse(r, page, cssPath);
}

function scanJs(jsPath) {
  const file = path.join(ROOT, jsPath);
  if (!fs.existsSync(file)) return;
  const js = fs.readFileSync(file, 'utf8');
  for (const m of js.matchAll(/["'`/]([^"'`/\s${}]+\.(?:png|jpe?g|webp|gif|svg))["'`]/gi)) jsNames.add(m[1]);
}

for (const pageFile of pages) {
  const page = pageFile.replace(/\.html$/, '');
  const html = fs.readFileSync(path.join(ROOT, pageFile), 'utf8');

  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = tag.match(/\ssrc="([^"]*)"/i)?.[1];
    const p = src && resolveRef(src, pageFile);
    if (!p) continue;
    const w = tag.match(/\swidth="(\d+)"/i)?.[1];
    const h = tag.match(/\sheight="(\d+)"/i)?.[1];
    if (w && h) {
      if (!imgAttrs.has(p)) imgAttrs.set(p, []);
      imgAttrs.get(p).push({ page, width: +w, height: +h });
    }
  }

  for (const m of html.matchAll(/\s(src|href|content|poster|data-src)="([^"]*)"/gi)) {
    const p = resolveRef(m[2], pageFile);
    addUse(p, page, m[1]);
    if (p?.endsWith('.css')) scanCss(p, page);
    if (p?.endsWith('.js')) scanJs(p);
  }
  for (const m of html.matchAll(/\ssrcset="([^"]*)"/gi)) {
    for (const part of m[1].split(',')) addUse(resolveRef(part.trim().split(/\s+/)[0], pageFile), page, 'srcset');
  }
  for (const m of html.matchAll(/url\(\s*([^)]+?)\s*\)/g)) addUse(resolveRef(m[1], pageFile), page, 'style');
  // JSON-LD and other absolute URLs to this site, outside attributes.
  for (const m of html.matchAll(/"(https:\/\/heathermedwards\.com\/[^"]+)"/g)) {
    const p = resolveRef(m[1], pageFile);
    if (p && IMAGE_EXT.test(p)) addUse(p, page, 'url');
  }
}

// --- check sizes ------------------------------------------------------------
const errors = [];
const warnings = [];
let imagesChecked = 0;
let totalBytes = 0;

for (const [p, pageSet] of [...uses].sort()) {
  const file = path.join(ROOT, p);
  if (!IMAGE_EXT.test(p) || !fs.existsSync(file) || p.endsWith('.svg')) continue;
  const info = imageInfo(file);
  const bytes = fs.statSync(file).size;
  imagesChecked++;
  totalBytes += bytes;
  const list = [...pageSet].sort().join(', ');
  if (!info) { warnings.push(`${p}: couldn't read image header (${list})`); continue; }

  const strictest = [...pageSet].map((pg) => LIMITS.pages[pg] ?? LIMITS.default)
    .reduce((a, l) => ({ px: Math.min(a.px, l.px), kb: Math.min(a.kb, l.kb) }));
  const limit = EXCEPTIONS[p] ?? strictest;
  const long = Math.max(info.width, info.height);
  const kb = Math.round(bytes / 1024);
  const problems = [];
  if (long > limit.px) problems.push(`${info.width}×${info.height}px (limit ${limit.px}px)`);
  if (kb > limit.kb) problems.push(`${kb} KB (limit ${limit.kb} KB)`);
  if (problems.length) errors.push(`${p}: ${problems.join(', ')}  [${list}]`);

  if (info.format === 'png' && !info.alpha && kb > PNG_PHOTO_KB) {
    warnings.push(`${p}: ${kb} KB PNG with no transparency; probably a photo that should be JPEG or WebP  [${list}]`);
  }
  for (const a of CROPPED[p] ? [] : imgAttrs.get(p) ?? []) {
    if (Math.abs(a.width / a.height - info.width / info.height) > 0.02 * (info.width / info.height)) {
      warnings.push(`${a.page}.html: <img> width/height ${a.width}×${a.height} doesn't match the shape of ${p} (${info.width}×${info.height})`);
    }
  }
}

// --- report -----------------------------------------------------------------
for (const m of missing) errors.unshift(`missing: ${m.path}  [${m.page}, ${m.where}]`);

console.log(`Checked ${pages.length} pages, ${uses.size} asset references, ${imagesChecked} images (${(totalBytes / 1e6).toFixed(1)} MB).`);
if (warnings.length) {
  console.log(`\n${warnings.length} warning(s):`);
  for (const w of warnings) console.log(`  ! ${w}`);
}

if (process.argv.includes('--unused')) {
  const unused = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, e.name);
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) walk(rel);
      else if (!uses.has(rel.normalize('NFC')) && !jsNames.has(e.name)) unused.push(rel);
    }
  };
  walk('assets');
  console.log(`\n${unused.length} file(s) in assets/ not used by any page:`);
  for (const u of unused.sort()) console.log(`  - ${u}  (${Math.round(fs.statSync(path.join(ROOT, u)).size / 1024)} KB)`);
}

if (errors.length) {
  console.log(`\n${errors.length} error(s):`);
  for (const e of errors) console.log(`  ✗ ${e}`);
  console.log('\nFix oversized images with: node scripts/optimize-image.mjs <file> --max <px>');
  console.log('See the Images section of AGENTS.md.');
  process.exit(1);
}
console.log('\nAll assets exist and all images are within limits.');
