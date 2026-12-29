/**
 * Zero-dependency ISO/IEC 18004 Byte-mode QR Code generator (ECC Level M, Versions 1–10).
 * Supports URLs up to 213 UTF-8 bytes and renders crisp inline SVG / matrix data.
 */

// [totalCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCodewords, group2Blocks, group2DataCodewords]
const VERSION_M_SPECS: ReadonlyArray<
  readonly [number, number, number, number, number, number]
> = [
  [0, 0, 0, 0, 0, 0],
  [26, 10, 1, 16, 0, 0],
  [44, 16, 1, 28, 0, 0],
  [70, 26, 1, 44, 0, 0],
  [100, 18, 2, 32, 0, 0],
  [134, 24, 2, 43, 0, 0],
  [172, 16, 4, 27, 0, 0],
  [196, 18, 4, 31, 0, 0],
  [242, 22, 2, 38, 2, 39],
  [292, 22, 3, 36, 2, 37],
  [346, 26, 4, 43, 1, 44],
];

const ALIGNMENT_CENTERS: ReadonlyArray<readonly number[]> = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

function u8(arr: Uint8Array, index: number): number {
  return arr[index] ?? 0;
}

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = u8(GF_EXP, i - 255);
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return u8(GF_EXP, u8(GF_LOG, a) + u8(GF_LOG, b));
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = u8(GF_EXP, i);
    for (let j = 0; j < poly.length; j++) {
      const val = u8(poly, j);
      next[j] = u8(next, j) ^ val;
      next[j + 1] = u8(next, j + 1) ^ gfMul(val, root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ u8(rem, 0);
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] = u8(rem, j) ^ gfMul(u8(gen, j + 1), factor);
      }
    }
  }
  return rem;
}

function appendBits(out: number[], value: number, bitLength: number): void {
  for (let i = bitLength - 1; i >= 0; i--) {
    out.push((value >>> i) & 1);
  }
}

function buildCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const spec = VERSION_M_SPECS[version];
  if (!spec) throw new Error("Unsupported QR version.");
  const [, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = spec;
  const totalDataBytes = g1Blocks * g1Data + g2Blocks * g2Data;
  const bits: number[] = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) {
    appendBits(bits, b, 8);
  }
  const capacityBits = totalDataBytes * 8;
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(totalDataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | (bits[i * 8 + b] ?? 0);
    }
    data[i] = val;
  }
  for (let i = bits.length / 8, p = 0; i < totalDataBytes; i++, p ^= 1) {
    data[i] = p === 0 ? 0xec : 0x11;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < g1Blocks; i++) {
    const block = data.subarray(offset, offset + g1Data);
    offset += g1Data;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeRemainder(block, ecPerBlock));
  }
  for (let i = 0; i < g2Blocks; i++) {
    const block = data.subarray(offset, offset + g2Data);
    offset += g2Data;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeRemainder(block, ecPerBlock));
  }

  const maxDataLen = Math.max(g1Data, g2Data);
  const result: number[] = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(u8(block, i));
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of ecBlocks) {
      result.push(u8(block, i));
    }
  }
  return new Uint8Array(result);
}

class BitGrid {
  readonly data: Uint8Array;
  constructor(readonly size: number) {
    this.data = new Uint8Array(size * size);
  }
  get(r: number, c: number): number {
    return u8(this.data, r * this.size + c);
  }
  set(r: number, c: number, val: number): void {
    this.data[r * this.size + c] = val;
  }
  clone(): BitGrid {
    const copy = new BitGrid(this.size);
    copy.data.set(this.data);
    return copy;
  }
}

function drawFinder(
  modules: BitGrid,
  isFunc: BitGrid,
  r0: number,
  c0: number,
): void {
  const size = modules.size;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dark =
        inOuter &&
        (dr === 0 ||
          dr === 6 ||
          dc === 0 ||
          dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      modules.set(r, c, dark ? 1 : 0);
      isFunc.set(r, c, 1);
    }
  }
}

function drawAlignment(
  modules: BitGrid,
  isFunc: BitGrid,
  cr: number,
  cc: number,
): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      modules.set(cr + dr, cc + dc, dist === 2 || dist === 0 ? 1 : 0);
      isFunc.set(cr + dr, cc + dc, 1);
    }
  }
}

function drawVersionInfo(
  modules: BitGrid,
  isFunc: BitGrid,
  version: number,
): void {
  if (version < 7) return;
  const size = modules.size;
  let rem = version;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  }
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const bit = (bits >>> i) & 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    modules.set(a, b, bit);
    isFunc.set(a, b, 1);
    modules.set(b, a, bit);
    isFunc.set(b, a, 1);
  }
}

function drawFormatBits(modules: BitGrid, isFunc: BitGrid, mask: number): void {
  const size = modules.size;
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) {
    modules.set(8, i, (bits >>> i) & 1);
    isFunc.set(8, i, 1);
  }
  modules.set(8, 7, (bits >>> 6) & 1);
  isFunc.set(8, 7, 1);
  modules.set(8, 8, (bits >>> 7) & 1);
  isFunc.set(8, 8, 1);
  modules.set(7, 8, (bits >>> 8) & 1);
  isFunc.set(7, 8, 1);
  for (let i = 9; i < 15; i++) {
    modules.set(14 - i, 8, (bits >>> i) & 1);
    isFunc.set(14 - i, 8, 1);
  }
  for (let i = 0; i < 8; i++) {
    modules.set(size - 1 - i, 8, (bits >>> i) & 1);
    isFunc.set(size - 1 - i, 8, 1);
  }
  for (let i = 8; i < 15; i++) {
    modules.set(8, size - 15 + i, (bits >>> i) & 1);
    isFunc.set(8, size - 15 + i, 1);
  }
  modules.set(size - 8, 8, 1);
  isFunc.set(size - 8, 8, 1);
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penaltyScore(modules: BitGrid): number {
  const size = modules.size;
  let score = 0;
  for (let r = 0; r < size; r++) {
    let runColor = modules.get(r, 0);
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const val = modules.get(r, c);
      if (val === runColor) {
        runLen += 1;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = val;
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules.get(0, c);
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const val = modules.get(r, c);
      if (val === runColor) {
        runLen += 1;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = val;
        runLen = 1;
      }
    }
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules.get(r, c);
      if (
        v === modules.get(r, c + 1) &&
        v === modules.get(r + 1, c) &&
        v === modules.get(r + 1, c + 1)
      ) {
        score += 3;
      }
    }
  }
  return score;
}

export function encodeQrMatrix(text: string): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  let version = 0;
  for (let v = 1; v < VERSION_M_SPECS.length; v++) {
    const spec = VERSION_M_SPECS[v];
    if (!spec) continue;
    const [, , g1b, g1d, g2b, g2d] = spec;
    const dataBits = (g1b * g1d + g2b * g2d) * 8;
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (headerBits + bytes.length * 8 <= dataBits) {
      version = v;
      break;
    }
  }
  if (version === 0) {
    throw new Error("QR payload exceeds maximum supported length (213 bytes).");
  }

  const size = version * 4 + 17;
  const base = new BitGrid(size);
  const isFunc = new BitGrid(size);

  for (let i = 0; i < size; i++) {
    const dark = i % 2 === 0 ? 1 : 0;
    base.set(6, i, dark);
    isFunc.set(6, i, 1);
    base.set(i, 6, dark);
    isFunc.set(i, 6, 1);
  }
  drawFinder(base, isFunc, 0, 0);
  drawFinder(base, isFunc, 0, size - 7);
  drawFinder(base, isFunc, size - 7, 0);

  const centers = ALIGNMENT_CENTERS[version] ?? [];
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      const cr = centers[i];
      const cc = centers[j];
      if (cr !== undefined && cc !== undefined) {
        drawAlignment(base, isFunc, cr, cc);
      }
    }
  }

  drawFormatBits(base, isFunc, 0);
  drawVersionInfo(base, isFunc, version);

  const codewords = buildCodewords(bytes, version);
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc.get(r, c)) continue;
        let dark = 0;
        if (bitIdx < codewords.length * 8) {
          dark = (u8(codewords, bitIdx >>> 3) >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        base.set(r, c, dark);
      }
    }
    upward = !upward;
  }

  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid = base;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.clone();
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc.get(r, c) && maskBit(mask, r, c)) {
          candidate.set(r, c, candidate.get(r, c) ^ 1);
        }
      }
    }
    drawFormatBits(candidate, isFunc, mask);
    const s = penaltyScore(candidate);
    if (s < bestScore) {
      bestScore = s;
      bestGrid = candidate;
    }
  }

  return Array.from({ length: size }, (_, r) =>
    bestGrid.data.slice(r * size, (r + 1) * size),
  );
}

export function renderQrSvg(text: string, quietZone = 4): string {
  const matrix = encodeQrMatrix(text);
  const size = matrix.length;
  const total = size + quietZone * 2;
  const paths: string[] = [];
  for (let r = 0; r < size; r++) {
    const row = matrix[r];
    if (!row) continue;
    for (let c = 0; c < size; c++) {
      if (row[c]) {
        paths.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="邀请激活二维码"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${paths.join("")}" fill="#111827"/></svg>`;
}
