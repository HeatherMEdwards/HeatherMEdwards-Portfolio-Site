// Read an image's format, pixel size and a few flags from its file header,
// with no dependencies. Used by check-images.mjs and optimize-image.mjs.
//
// Supports PNG, JPEG, WebP and GIF. Returns null for anything else.
//
//   { format, width, height, alpha, orientation }
//
// alpha: PNG/WebP only. true if the format *can* hold transparency (an alpha
// channel or a transparency chunk is present); it does not decode pixels, so
// a fully opaque alpha channel still reports true.
// orientation: JPEG EXIF orientation (1 = upright), when present.

import fs from 'fs';

export function imageInfo(file) {
  const b = fs.readFileSync(file);
  if (b.length < 32) return null;

  // PNG: 8-byte signature, then the IHDR chunk.
  if (b.readUInt32BE(0) === 0x89504e47) {
    const colorType = b[25];
    // 4 = grey + alpha, 6 = RGB + alpha; a tRNS chunk adds transparency to others.
    const alpha = colorType === 4 || colorType === 6 || b.includes('tRNS');
    return { format: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20), alpha };
  }

  // GIF
  if (b.toString('ascii', 0, 3) === 'GIF') {
    return { format: 'gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8), alpha: true };
  }

  // WebP: RIFF....WEBP, then a VP8 / VP8L / VP8X chunk.
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = b.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') {
      return { format: 'webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff, alpha: false };
    }
    if (chunk === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return { format: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, alpha: Boolean((bits >> 28) & 1) };
    }
    if (chunk === 'VP8X') {
      return {
        format: 'webp',
        width: b.readUIntLE(24, 3) + 1,
        height: b.readUIntLE(27, 3) + 1,
        alpha: Boolean(b[20] & 0x10),
      };
    }
    return null;
  }

  // JPEG: walk the marker segments until a start-of-frame.
  if (b[0] === 0xff && b[1] === 0xd8) {
    let orientation = 1;
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (marker === 0xe1 && b.toString('ascii', i + 4, i + 10) === 'Exif\0\0') {
        orientation = exifOrientation(b, i + 10, i + 2 + len) ?? 1;
      }
      // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { format: 'jpeg', width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5), alpha: false, orientation };
      }
      if (marker === 0xda) break; // start of scan: no frame header found
      i += 2 + len;
    }
    return null;
  }

  return null;
}

// Orientation tag (0x0112) from a TIFF/EXIF block spanning b[start, end).
function exifOrientation(b, start, end) {
  if (start + 8 > end) return null;
  const le = b.toString('ascii', start, start + 2) === 'II';
  const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const ifd = start + u32(start + 4);
  if (ifd + 2 > end) return null;
  const count = u16(ifd);
  for (let n = 0; n < count; n++) {
    const e = ifd + 2 + n * 12;
    if (e + 12 > end) return null;
    if (u16(e) === 0x0112) return u16(e + 8);
  }
  return null;
}

// Remove EXIF/XMP (APP1) and Photoshop/IPTC (APP13) segments from a JPEG,
// keeping everything else, including the ICC color profile (APP2).
// Returns a new Buffer.
export function stripJpegMetadata(buf) {
  if (!(buf[0] === 0xff && buf[1] === 0xd8)) return buf;
  const parts = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    if (marker === 0xda) break; // start of scan: the rest is image data
    const len = buf.readUInt16BE(i + 2);
    if (marker !== 0xe1 && marker !== 0xed) parts.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  parts.push(buf.subarray(i));
  return Buffer.concat(parts);
}
