// 대표님이 주신 로고에서 왼쪽 인장만 잘라 정사각형 아이콘으로 만든다.
//
// 접힌 사이드바(56px)에는 가로로 긴 로고가 들어가지 않는다. 그래서 지금까지는 로고와
// 무관한 일반 방패 그림(icon-chiyu.png)을 썼는데, 그러면 접는 순간 사무소 정체성이 사라진다.
// 로고 원본에서 인장을 그대로 오려 쓰면 접어도 같은 표식이 남는다.
//
//   node scripts/crop-brand-seal.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const assets = path.join(path.resolve('.'), 'apps', 'desktop', 'assets');
const source = path.join(assets, 'brand-logo-chiyu-transparent.png');
const target = path.join(assets, 'brand-seal-chiyu.png');

function decodePng(file) {
  const buf = readFileSync(file);
  let p = 8, width = 0, height = 0, depth = 0, type = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const kind = buf.toString('ascii', p + 4, p + 8);
    if (kind === 'IHDR') { width = buf.readUInt32BE(p + 8); height = buf.readUInt32BE(p + 12); depth = buf[p + 16]; type = buf[p + 17]; }
    else if (kind === 'IDAT') idat.push(buf.subarray(p + 8, p + 8 + len));
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8) throw new Error(`8비트 이미지만 다룹니다 (지금 ${depth}비트)`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels) throw new Error(`다루지 않는 색 방식입니다 (${type})`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = channels, stride = width * bpp;
  const px = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const line = raw.subarray(pos, pos + stride); pos += stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[y * stride + x] = v & 255;
    }
  }
  return { width, height, channels, stride, px };
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;                                   // 필터 없음
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const chunk = (kind, body) => {
    const out = Buffer.alloc(body.length + 12);
    out.writeUInt32BE(body.length, 0);
    out.write(kind, 4, 'ascii');
    body.copy(out, 8);
    out.writeUInt32BE(crc(Buffer.concat([Buffer.from(kind, 'ascii'), body])) >>> 0, body.length + 8);
    return out;
  };
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  function crc(buf) { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;   // 8비트 RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]);
}

const image = decodePng(source);
const opaque = (x, y) => {
  const i = y * image.stride + x * image.channels;
  const alpha = image.channels === 4 || image.channels === 2 ? image.px[i + image.channels - 1] : 255;
  if (alpha < 80) return false;
  const [r, g, b] = image.channels >= 3 ? [image.px[i], image.px[i + 1], image.px[i + 2]] : [image.px[i], image.px[i], image.px[i]];
  return r < 215 || g < 215 || b < 215;
};

// 인장 다음에는 글자 앞 공백이 온다. 그 공백을 찾아 인장의 오른쪽 끝으로 삼는다.
let right = -1, blank = 0;
for (let x = 4; x < image.width; x++) {
  let ink = 0;
  for (let y = 0; y < image.height; y++) if (opaque(x, y)) ink++;
  if (ink === 0) { blank++; if (blank >= 5) { right = x - blank; break; } } else blank = 0;
}
if (right < 8) throw new Error('인장의 오른쪽 끝을 찾지 못했습니다');

let left = right, top = image.height, bottom = -1;
for (let x = 0; x <= right; x++) for (let y = 0; y < image.height; y++) {
  if (!opaque(x, y)) continue;
  if (x < left) left = x;
  if (y < top) top = y;
  if (y > bottom) bottom = y;
}

// 정사각형으로 맞춘다. 로고 안에서 인장은 정사각 도장이므로 긴 변을 기준으로 가운데를 잡는다.
const side = Math.max(right - left + 1, bottom - top + 1);
const cx = Math.round((left + right) / 2), cy = Math.round((top + bottom) / 2);
const x0 = Math.max(0, cx - Math.round(side / 2)), y0 = Math.max(0, cy - Math.round(side / 2));

const out = Buffer.alloc(side * side * 4);
for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
  const sx = x0 + x, sy = y0 + y, o = (y * side + x) * 4;
  if (sx >= image.width || sy >= image.height) { out[o + 3] = 0; continue; }
  const i = sy * image.stride + sx * image.channels;
  if (image.channels === 4) { out[o] = image.px[i]; out[o + 1] = image.px[i + 1]; out[o + 2] = image.px[i + 2]; out[o + 3] = image.px[i + 3]; }
  else { out[o] = image.px[i]; out[o + 1] = image.px[i + 1] ?? image.px[i]; out[o + 2] = image.px[i + 2] ?? image.px[i]; out[o + 3] = 255; }
}

writeFileSync(target, encodePng(side, side, out));
console.log(`인장을 잘랐습니다 — 원본 ${image.width}x${image.height} 에서 x${left}~${right}, y${top}~${bottom}`);
console.log(`  ${target}  ${side}x${side}`);
