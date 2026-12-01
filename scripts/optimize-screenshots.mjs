#!/usr/bin/env node
/**
 * 截图压缩：PNG（真彩/RGBA）→ 调色板 PNG（≤256 色），无损丢元数据。
 *
 *   node scripts/optimize-screenshots.mjs                    # 压 docs/pic 下全部 png
 *   node scripts/optimize-screenshots.mjs --dry              # 只报能压多少，不写盘
 *   node scripts/optimize-screenshots.mjs --dir docs/pic --max-colors 128
 *
 * 为什么自己写：打包机没有 ImageMagick / pngquant / sharp，也不该为一次压图
 * 引入依赖（零 npm 依赖是本仓的约束）。调色板化对界面截图收益最大 —— UI 的
 * 颜色本来就集中在几百个值上，`< 256` 色的直接无损，多出来的只是抗锯齿过渡色。
 *
 * 三个原则：
 *   1. **尺寸不变**：只换编码，不改分辨率（README 里 width=400 是显示宽度，
 *      用户点开看的是原图细节，缩放会丢证据）。
 *   2. **不 dither**：抖动会给文字边缘加噪点，压缩率更差、截图更不像截图。
 *   3. **不会变大**：压完比原文件大就保留原文件（报告里写 skip）。
 *
 * 压完自检：用同一个解码器把新旧两张都解开，逐像素比，打印最大/平均色差与
 * 超标像素占比 —— 不是「看起来没变」，是算出来的。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const has = (n) => argv.includes(n);
const DIR = path.resolve(ROOT, arg('--dir', 'docs/pic'));
const MAXC = Number(arg('--max-colors', '256'));
const DRY = has('--dry');
// 省不到 5% 就别换了：换编码会让 git 里每个 PNG 都变一次，不值这个 diff
const MIN_GAIN = Number(arg('--min-gain', '0.05'));

// ---------------------------------------------------------------- PNG 解码

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** 解成 { w, h, rgb: Uint8Array(w*h*3) }；不支持的形态直接抛，由调用方跳过 */
function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('不是 PNG');
  let p = 8;
  let ihdr = null;
  let plte = null;
  const idat = [];
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      ihdr = {
        w: data.readUInt32BE(0),
        h: data.readUInt32BE(4),
        depth: data[8],
        color: data[9],
        interlace: data[12],
      };
    } else if (type === 'PLTE') plte = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (!ihdr) throw new Error('缺 IHDR');
  if (ihdr.depth !== 8) throw new Error(`bitDepth=${ihdr.depth} 不支持`);
  if (ihdr.interlace !== 0) throw new Error('interlace=1 不支持');
  const CH = { 0: 1, 2: 3, 3: 1, 4: 1, 6: 4 }[ihdr.color];
  if (!CH) throw new Error(`colorType=${ihdr.color} 不支持`);
  if (ihdr.color === 3 && !plte) throw new Error('调色板图缺 PLTE');

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const { w, h } = ihdr;
  const stride = w * CH;
  const out = Buffer.alloc(stride * h);
  let src = 0;
  for (let y = 0; y < h; y++) {
    const ft = raw[src++];
    const row = raw.subarray(src, src + stride);
    src += stride;
    const dst = out.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= CH ? dst[i - CH] : 0;
      const b = up ? up[i] : 0;
      const c = up && i >= CH ? up[i - CH] : 0;
      let v;
      switch (ft) {
        case 0: v = row[i]; break;
        case 1: v = row[i] + a; break;
        case 2: v = row[i] + b; break;
        case 3: v = row[i] + ((a + b) >> 1); break;
        case 4: v = row[i] + paeth(a, b, c); break;
        default: throw new Error(`未知 filter=${ft}`);
      }
      dst[i] = v & 0xff;
    }
  }

  const rgb = new Uint8Array(w * h * 3);
  let alphaUneven = false;
  if (ihdr.color === 6) {
    for (let i = 0, j = 0, k = 0; i < w * h; i++, j += 4, k += 3) {
      rgb[k] = out[j];
      rgb[k + 1] = out[j + 1];
      rgb[k + 2] = out[j + 2];
      if (out[j + 3] !== 255) alphaUneven = true;
    }
  } else if (ihdr.color === 2) {
    for (let i = 0, j = 0, k = 0; i < w * h; i++, j += 3, k += 3) {
      rgb[k] = out[j];
      rgb[k + 1] = out[j + 1];
      rgb[k + 2] = out[j + 2];
    }
  } else if (ihdr.color === 3) {
    for (let i = 0, k = 0; i < w * h; i++, k += 3) {
      const idx = out[i] * 3;
      rgb[k] = plte[idx];
      rgb[k + 1] = plte[idx + 1];
      rgb[k + 2] = plte[idx + 2];
    }
  } else if (ihdr.color === 0) {
    for (let i = 0, k = 0; i < w * h; i++, k += 3) {
      rgb[k] = rgb[k + 1] = rgb[k + 2] = out[i];
    }
  } else if (ihdr.color === 4) {
    for (let i = 0, j = 0, k = 0; i < w * h; i++, j += 2, k += 3) {
      rgb[k] = rgb[k + 1] = rgb[k + 2] = out[j];
      if (out[j + 1] !== 255) alphaUneven = true;
    }
  }
  if (alphaUneven) throw new Error('含半透明像素（调色板化会丢 alpha），跳过');
  return { w, h, rgb };
}

// ---------------------------------------------------------------- 调色板

/**
 * 建调色板：**高频平色精确保留** + 剩余槽做中位切分。
 *
 * 为什么不是纯中位切分：界面截图里绝大多数像素属于几十个「平色」（页面背景、
 * 卡片、图表填充、正文黑），而唯一色可能有十万个 —— 几乎全来自文字抗锯齿的过渡色。
 * 纯按色域切会把某个平色和一堆过渡色塞进同一个盒子、取加权平均，平色反而被拉偏。
 * 实测后果：饼图那种 `133,49,49` 的深红被平均成 `31,21,11` 的近黑，一张图里
 * 26 万像素变色 —— 折线、饼图看着就「发黑」了。
 *
 * 所以分两步：先把覆盖 98% 像素的高频色原样占位，剩下的槽再分给过渡色。
 */
function buildPalette(rgb, maxColors) {
  const hist = new Map();
  for (let i = 0; i < rgb.length; i += 3) {
    const k = (rgb[i] << 16) | (rgb[i + 1] << 8) | rgb[i + 2];
    hist.set(k, (hist.get(k) || 0) + 1);
  }
  const uniq = [...hist.entries()].map(([k, c]) => ({
    r: (k >> 16) & 255,
    g: (k >> 8) & 255,
    b: k & 255,
    c,
  }));

  if (uniq.length <= maxColors) {
    // 本来就 ≤256 色 —— 逐个精确映射，真正无损
    const palette = uniq.map((e) => [e.r, e.g, e.b]);
    const lookup = new Map();
    uniq.forEach((e, i) => lookup.set((e.r << 16) | (e.g << 8) | e.b, i));
    return { palette, lookup, exact: true, uniqCount: uniq.length, kept: uniq.length };
  }

  // ① 高频平色精确保留
  const sorted = uniq.slice().sort((a, b) => b.c - a.c);
  const total = sorted.reduce((s, e) => s + e.c, 0);
  const reserve = Math.max(8, Math.round(maxColors * 0.15)); // 至少留 15% 槽给过渡色
  const keepCap = Math.max(1, maxColors - reserve);
  let cov = 0;
  let kept = 0;
  while (kept < keepCap && kept < sorted.length && cov < total * 0.98) {
    cov += sorted[kept].c;
    kept++;
  }
  const keep = sorted.slice(0, kept);
  const rest = sorted.slice(kept);

  const palette = keep.map((e) => [e.r, e.g, e.b]);
  const lookup = new Map();
  keep.forEach((e, i) => lookup.set((e.r << 16) | (e.g << 8) | e.b, i));

  // ② 剩下的槽：对非高频色做中位切分
  let boxes = rest.length ? [rest] : [];
  const slots = maxColors - palette.length;
  const boxRange = (box) => {
    let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0, n = 0;
    for (const e of box) {
      if (e.r < rmin) rmin = e.r;
      if (e.r > rmax) rmax = e.r;
      if (e.g < gmin) gmin = e.g;
      if (e.g > gmax) gmax = e.g;
      if (e.b < bmin) bmin = e.b;
      if (e.b > bmax) bmax = e.b;
      n += e.c;
    }
    const dr = rmax - rmin, dg = gmax - gmin, db = bmax - bmin;
    const axis = dr >= dg && dr >= db ? 'r' : dg >= db ? 'g' : 'b';
    return { axis, span: Math.max(dr, dg, db), n };
  };
  while (boxes.length < slots) {
    let best = -1, bestScore = -1, bestMeta = null;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].length < 2) continue;
      const meta = boxRange(boxes[i]);
      if (meta.span === 0) continue;
      // 「跨度 × log(像素数)」：大片渐变（跨度大但每色像素少）不会挤掉文字过渡色
      const score = meta.span * Math.log2(meta.n + 1);
      if (score > bestScore) {
        bestScore = score;
        best = i;
        bestMeta = meta;
      }
    }
    if (best < 0) break;
    const box = boxes[best].slice().sort((x, y) => x[bestMeta.axis] - y[bestMeta.axis]);
    const sum = box.reduce((s, e) => s + e.c, 0);
    let acc = 0, cut = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i].c;
      if (acc * 2 >= sum) { cut = i + 1; break; }
    }
    boxes.splice(best, 1, box.slice(0, cut), box.slice(cut));
  }
  for (const box of boxes) {
    let r = 0, g = 0, b = 0, n = 0;
    for (const e of box) {
      r += e.r * e.c;
      g += e.g * e.c;
      b += e.b * e.c;
      n += e.c;
    }
    palette.push([Math.round(r / n), Math.round(g / n), Math.round(b / n)]);
  }

  // ③ 非高频色 → 最近调色板项（每个唯一色只算一次，4.9M 像素也不慢）
  const nearest = (r, g, b) => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const dr = r - p[0], dg = g - p[1], db = b - p[2];
      const d = dr * dr * 3 + dg * dg * 6 + db * db; // 绿权重高些，贴合人眼
      if (d < bd) { bd = d; bi = i; }
    }
    return bi;
  };
  for (const e of rest) lookup.set((e.r << 16) | (e.g << 8) | e.b, nearest(e.r, e.g, e.b));
  return { palette, lookup, exact: false, uniqCount: uniq.length, kept: kept };
}

// ---------------------------------------------------------------- PNG 编码

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** 按给定 filter 编码索引行，返回 deflate 后的结果 */
function encodeIndices(idx, w, h, filterType) {
  const stride = w;
  const rows = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1);
    rows[o] = filterType;
    const cur = y * stride;
    const prev = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const v = idx[cur + x];
      if (filterType === 0) rows[o + 1 + x] = v;
      else if (filterType === 1) rows[o + 1 + x] = (v - (x > 0 ? idx[cur + x - 1] : 0)) & 0xff;
      else if (filterType === 2) rows[o + 1 + x] = (v - (y > 0 ? idx[prev + x] : 0)) & 0xff;
      else if (filterType === 3) {
        const a = x > 0 ? idx[cur + x - 1] : 0;
        const b = y > 0 ? idx[prev + x] : 0;
        rows[o + 1 + x] = (v - ((a + b) >> 1)) & 0xff;
      } else {
        const a = x > 0 ? idx[cur + x - 1] : 0;
        const b = y > 0 ? idx[prev + x] : 0;
        const c = x > 0 && y > 0 ? idx[prev + x - 1] : 0;
        rows[o + 1 + x] = (v - paeth(a, b, c)) & 0xff;
      }
    }
  }
  return zlib.deflateSync(rows, { level: 9, memLevel: 9 });
}

function buildPng(w, h, palette, idx) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;   // bitDepth
  ihdr[9] = 3;   // colorType = palette
  ihdr[10] = 0;  // compression
  ihdr[11] = 0;  // filter
  ihdr[12] = 0;  // interlace
  const plte = Buffer.alloc(palette.length * 3);
  palette.forEach((p, i) => {
    plte[i * 3] = p[0];
    plte[i * 3 + 1] = p[1];
    plte[i * 3 + 2] = p[2];
  });
  // filter 0 / 1 / 2 / 3 各试一遍取最小（调色板图上同一张图差异可达 10%）
  let best = null;
  for (const ft of [0, 1, 2, 3]) {
    const z = encodeIndices(idx, w, h, ft);
    if (!best || z.length < best.z.length) best = { z, ft };
  }
  return {
    buf: Buffer.concat([
      SIG,
      chunk('IHDR', ihdr),
      chunk('PLTE', plte),
      chunk('IDAT', best.z),
      chunk('IEND', Buffer.alloc(0)),
    ]),
    filter: best.ft,
  };
}

// ---------------------------------------------------------------- 主流程

const files = fs
  .readdirSync(DIR)
  .filter((f) => f.toLowerCase().endsWith('.png'))
  .sort((a, b) => a.localeCompare(b, 'zh'));

if (!files.length) {
  console.error(`没有 png：${DIR}`);
  process.exit(1);
}

console.log(`目录    ${path.relative(ROOT, DIR)}   ${files.length} 个 png，最多 ${MAXC} 色${DRY ? '（dry-run，不写盘）' : ''}\n`);
console.log('文件                 尺寸           原大小     新大小   省下   调色板(平色)    最大色差  平均色差  >30 的像素');

let before = 0, after = 0, changed = 0, skipped = 0;
for (const name of files) {
  const abs = path.join(DIR, name);
  const oldBuf = fs.readFileSync(abs);
  before += oldBuf.length;
  const pad = (s, n) => String(s).padEnd(n);
  try {
    const { w, h, rgb } = decodePng(oldBuf);
    const { palette, lookup, exact, uniqCount, kept } = buildPalette(rgb, MAXC);
    const idx = new Uint8Array(w * h);
    for (let i = 0, k = 0; i < w * h; i++, k += 3) {
      idx[i] = lookup.get((rgb[k] << 16) | (rgb[k + 1] << 8) | rgb[k + 2]);
    }
    const { buf: newBuf, filter } = buildPng(w, h, palette, idx);

    // 自检：解回来逐像素比
    const back = decodePng(newBuf);
    if (back.w !== w || back.h !== h) throw new Error('尺寸不一致');
    let maxD = 0, sumD = 0, over = 0;
    for (let i = 0; i < rgb.length; i += 3) {
      const dr = Math.abs(rgb[i] - back.rgb[i]);
      const dg = Math.abs(rgb[i + 1] - back.rgb[i + 1]);
      const db = Math.abs(rgb[i + 2] - back.rgb[i + 2]);
      const d = Math.max(dr, dg, db);
      if (d > maxD) maxD = d;
      if (d > 30) over++;
      sumD += d;
    }
    const avgD = sumD / (w * h);
    const gain = 1 - newBuf.length / oldBuf.length;
    const keep = gain >= MIN_GAIN && newBuf.length < oldBuf.length;
    if (keep) {
      if (!DRY) fs.writeFileSync(abs, newBuf);
      after += newBuf.length;
      changed++;
    } else {
      after += oldBuf.length;
      skipped++;
    }
    console.log(
      pad(name, 20) +
        pad(`${w}x${h}`, 14) +
        pad((oldBuf.length / 1024).toFixed(0) + 'K', 10) +
        pad((newBuf.length / 1024).toFixed(0) + 'K', 8) +
        pad(keep ? '-' + (gain * 100).toFixed(0) + '%' : 'skip', 8) +
        pad(exact ? '无损' + uniqCount : palette.length + '(平色' + kept + ')', 14) +
        pad(maxD, 10) +
        pad(avgD.toFixed(2), 9) +
        pad(((over / (w * h)) * 100).toFixed(2) + '%', 10) +
        ` f=${filter}`
    );
  } catch (e) {
    after += oldBuf.length;
    skipped++;
    console.log(pad(name, 20) + '跳过：' + e.message);
  }
}

console.log(
  `\n合计 ${(before / 1048576).toFixed(2)} MB → ${(after / 1048576).toFixed(2)} MB` +
    `（省 ${((1 - after / before) * 100).toFixed(1)}%）  处理 ${changed} / 跳过 ${skipped}`
);
if (DRY) console.log('dry-run：没有写盘。去掉 --dry 才真正覆盖。');
