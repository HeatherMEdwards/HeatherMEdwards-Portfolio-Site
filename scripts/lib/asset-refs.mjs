// Shared helpers for finding asset references in pages: decode a src/href/url
// value the way a browser would and map it to a repo-relative path.

import path from 'path';

export const SITE = 'https://heathermedwards.com/';

export const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', dollar: '$',
  eacute: 'é', Eacute: 'É', iacute: 'í', aacute: 'á', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1));
    return ENTITIES[e] ?? m;
  });
}

function safeDecodeURI(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

// Turn a reference found in `fromFile` into a repo-relative path, or null if
// it doesn't point into this site's assets/.
export function resolveRef(raw, fromFile) {
  let u = decodeEntities(raw.trim()).replace(/^['"]|['"]$/g, '');
  if (!u || u.startsWith('#') || u.startsWith('data:') || /^(mailto|tel|javascript):/i.test(u)) return null;
  if (/^https?:\/\//i.test(u) || u.startsWith('//')) {
    if (!u.replace(/^https?:/i, '').startsWith('//heathermedwards.com/')) return null;
    u = new URL(u, SITE).pathname;
  }
  u = safeDecodeURI(u.split(/[?#]/)[0]);
  const rel = u.startsWith('/') ? u.slice(1) : path.posix.join(path.posix.dirname(fromFile), u);
  const norm = path.posix.normalize(rel);
  return norm.startsWith('assets/') ? norm.normalize('NFC') : null;
}
