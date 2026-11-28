// news-image-20261127 — "THE WORLD TODAY", Friday 27 November 2026.
//
// A one-page newspaper front page drawn entirely in code and written out
// as a 1024x1024 PNG. Node 22+ (type stripping), standard library only,
// no network access at runtime. Text is set from the vector outlines in
// glyphs.json (DejaVu, regular + bold); every shape on the page — the
// masthead rules, the lead illustration, the columns, the markets strip —
// is drawn with the small raster primitives in this file. The PNG itself
// is encoded by hand: raw scanlines, zlib deflate, IHDR/IDAT/IEND chunks
// with CRC-32. The run is deterministic: the same input files always
// produce the same bytes.
//
// Usage:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
// Output: $MAKEFUN_OUTPUT_DIR/entry.png

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// Page geometry and palette
// ---------------------------------------------------------------------------

const PAGE_W = 1024;
const PAGE_H = 1024;
const MARGIN = 36; // outer paper margin, all sides
const COL_W = PAGE_W - MARGIN * 2;

type Rgb = [number, number, number];

const INK: Rgb = [24, 22, 18]; // near-black warm ink
const PAPER: Rgb = [247, 242, 231]; // newsprint cream
const PAPER_DARK: Rgb = [238, 231, 214];
const RED: Rgb = [178, 34, 28]; // kicker / accent red
const NAVY: Rgb = [18, 38, 66]; // markets band + sea deep
const SEA_DEEP: Rgb = [16, 54, 84];
const SEA_MID: Rgb = [28, 96, 138];
const SEA_LIGHT: Rgb = [74, 148, 184];
const SKY_TOP: Rgb = [232, 178, 110]; // dusk amber
const SKY_MID: Rgb = [238, 205, 150];
const SKY_LOW: Rgb = [246, 226, 182];
const SUN: Rgb = [232, 116, 44];
const HULL: Rgb = [52, 58, 66];
const HULL_DARK: Rgb = [34, 38, 46];
const DECK: Rgb = [214, 196, 158];
const WHITE: Rgb = [252, 250, 244];
const GREY: Rgb = [110, 104, 92];
const BLAST: Rgb = [255, 196, 66];
const BLAST_CORE: Rgb = [255, 238, 170];
const SMOKE: Rgb = [96, 92, 86];

// ---------------------------------------------------------------------------
// Glyph data
// ---------------------------------------------------------------------------

interface Glyph {
  adv: number;
  c: number[][][];
}

interface GlyphFile {
  unitsPerEm: number;
  regular: Record<string, Glyph>;
  bold: Record<string, Glyph>;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const GLYPHS: GlyphFile = JSON.parse(
  readFileSync(join(HERE, "glyphs.json"), "utf8"),
) as GlyphFile;
const UPM = GLYPHS.unitsPerEm;

function glyphFor(ch: string, bold: boolean): Glyph | null {
  const table = bold ? GLYPHS.bold : GLYPHS.regular;
  const g = table[ch];
  if (g) return g;
  // Fall back to the other weight, then to a blank advance.
  const other = bold ? GLYPHS.regular[ch] : GLYPHS.bold[ch];
  if (other) return other;
  return null;
}

// ---------------------------------------------------------------------------
// CRC-32 (PNG chunk checksums) and the hand-rolled PNG encoder
// ---------------------------------------------------------------------------

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** Encode an RGB raster (row-major, 3 bytes per pixel) as a PNG buffer. */
function encodePng(width: number, height: number, rgb: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type 2 = truecolour RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // One filter byte (0 = none) at the head of every scanline.
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const dst = y * (1 + width * 3);
    raw[dst] = 0;
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), dst + 1);
  }
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Raster canvas: a flat RGB buffer with small drawing primitives
// ---------------------------------------------------------------------------

type Pt = [number, number];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(lerp(a[0], b[0], t)),
    Math.round(lerp(a[1], b[1], t)),
    Math.round(lerp(a[2], b[2], t)),
  ];
}

class Canvas {
  readonly w: number;
  readonly h: number;
  readonly px: Uint8Array; // 3 bytes per pixel, row-major

  constructor(w: number, h: number, bg: Rgb) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      this.px[i * 3] = bg[0];
      this.px[i * 3 + 1] = bg[1];
      this.px[i * 3 + 2] = bg[2];
    }
  }

  set(x: number, y: number, c: Rgb): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    const o = (iy * this.w + ix) * 3;
    this.px[o] = c[0];
    this.px[o + 1] = c[1];
    this.px[o + 2] = c[2];
  }

  /** Solid rectangle, x/y/w/h in pixels (fractions are rounded outward). */
  rect(x: number, y: number, w: number, h: number, c: Rgb): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w));
    const y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      let o = (yy * this.w + x0) * 3;
      for (let xx = x0; xx < x1; xx++) {
        this.px[o] = c[0];
        this.px[o + 1] = c[1];
        this.px[o + 2] = c[2];
        o += 3;
      }
    }
  }

  /** Horizontal band blended from colour `a` at the top to `b` at the bottom. */
  vband(x: number, y: number, w: number, h: number, a: Rgb, b: Rgb): void {
    const y0 = Math.max(0, Math.floor(y));
    const y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      const t = h <= 1 ? 0 : (yy - y) / h;
      this.rect(x, yy, w, 1, mixRgb(a, b, clamp(t, 0, 1)));
    }
  }

  /** Filled circle. */
  disc(cx: number, cy: number, r: number, c: Rgb): void {
    this.ellipse(cx, cy, r, r, c);
  }

  /** Filled ellipse, radii in pixels. */
  ellipse(cx: number, cy: number, rx: number, ry: number, c: Rgb): void {
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + ry));
    for (let yy = y0; yy <= y1; yy++) {
      const dy = (yy + 0.5 - cy) / ry;
      if (Math.abs(dy) > 1) continue;
      const half = rx * Math.sqrt(1 - dy * dy);
      const x0 = Math.max(0, Math.ceil(cx - half));
      const x1 = Math.min(this.w - 1, Math.floor(cx + half));
      let o = (yy * this.w + x0) * 3;
      for (let xx = x0; xx <= x1; xx++) {
        this.px[o] = c[0];
        this.px[o + 1] = c[1];
        this.px[o + 2] = c[2];
        o += 3;
      }
    }
  }

  /** Ring (outline of a circle) drawn as a thick stroked disc edge. */
  ring(cx: number, cy: number, r: number, thick: number, c: Rgb): void {
    const y0 = Math.max(0, Math.floor(cy - r - thick));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + r + thick));
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = Math.max(0, Math.floor(cx - r - thick)); xx <= Math.min(this.w - 1, Math.ceil(cx + r + thick)); xx++) {
        const d = Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy);
        if (Math.abs(d - r) <= thick / 2) this.set(xx, yy, c);
      }
    }
  }

  /**
   * Even-odd scanline fill of one or more closed polygons. Intersections
   * from every polygon are pooled per scanline, sorted, and filled in
   * pairs — so a glyph's inner contour (the counter of an "O", "D", "a")
   * cuts a hole instead of being painted solid. A single polygon is
   * just the one-element case. Points are in pixel space; polygons need
   * not be convex.
   */
  fillPolys(polys: Pt[][], c: Rgb): void {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const points of polys) {
      for (const [, y] of points) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minY)) return;
    const yStart = Math.max(0, Math.floor(minY));
    const yEnd = Math.min(this.h - 1, Math.ceil(maxY));
    const xs: number[] = [];
    for (let yy = yStart; yy <= yEnd; yy++) {
      const yc = yy + 0.5;
      xs.length = 0;
      for (const points of polys) {
        if (points.length < 3) continue;
        for (let i = 0; i < points.length; i++) {
          const [x1, y1] = points[i];
          const [x2, y2] = points[(i + 1) % points.length];
          if ((y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc)) {
            xs.push(x1 + ((yc - y1) * (x2 - x1)) / (y2 - y1));
          }
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, Math.ceil(xs[k]));
        const x1 = Math.min(this.w - 1, Math.floor(xs[k + 1]));
        let o = (yy * this.w + x0) * 3;
        for (let xx = x0; xx <= x1; xx++) {
          this.px[o] = c[0];
          this.px[o + 1] = c[1];
          this.px[o + 2] = c[2];
          o += 3;
        }
      }
    }
  }

  /** Even-odd scanline fill of a single closed polygon. */
  fillPoly(points: Pt[], c: Rgb): void {
    this.fillPolys([points], c);
  }

  /** Thick straight line, drawn by stamping discs along the segment. */
  line(x1: number, y1: number, x2: number, y2: number, thick: number, c: Rgb): void {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(1, Math.ceil(dist * 2));
    const r = thick / 2;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.disc(lerp(x1, x2, t), lerp(y1, y2, t), r, c);
    }
  }

  /** Dashed straight line: `dash` px on, `gap` px off. */
  dashed(x1: number, y1: number, x2: number, y2: number, thick: number, dash: number, gap: number, c: Rgb): void {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    if (dist === 0) return;
    const ux = (x2 - x1) / dist;
    const uy = (y2 - y1) / dist;
    let d = 0;
    while (d < dist) {
      const end = Math.min(d + dash, dist);
      this.line(x1 + ux * d, y1 + uy * d, x1 + ux * end, y1 + uy * end, thick, c);
      d = end + gap;
    }
  }
}

// ---------------------------------------------------------------------------
// Typesetting: glyph outlines -> filled letterforms
// ---------------------------------------------------------------------------

interface TextStyle {
  size: number; // em size in pixels
  bold: boolean;
  tracking: number; // extra px between glyphs
}

/** Width of `text` in pixels at the given style. Unknown glyphs count as a space. */
function textWidth(text: string, style: TextStyle): number {
  const scale = style.size / UPM;
  let w = 0;
  for (const ch of text) {
    const g = glyphFor(ch, style.bold);
    const adv = g ? g.adv : GLYPHS.regular[" "].adv;
    w += adv * scale + style.tracking;
  }
  return w - (text.length > 0 ? style.tracking : 0);
}

/**
 * Draw `text` with its baseline at (x, baselineY). Glyph outlines live
 * in a y-up coordinate system (baseline = 0, ascenders positive), so the
 * vertical axis is flipped when mapping into pixel space.
 */
function drawText(cv: Canvas, text: string, x: number, baselineY: number, style: TextStyle, color: Rgb): number {
  const scale = style.size / UPM;
  let pen = x;
  for (const ch of text) {
    const g = glyphFor(ch, style.bold);
    if (g) {
      // All contours of the glyph are filled in one even-odd pass, so
      // counters (the holes in O, D, a, e, 0, 8 ...) stay open.
      const polys: Pt[][] = g.c.map((contour) =>
        contour.map(([gx, gy]) => [pen + gx * scale, baselineY - gy * scale] as Pt),
      );
      cv.fillPolys(polys, color);
      pen += g.adv * scale + style.tracking;
    } else {
      pen += GLYPHS.regular[" "].adv * scale + style.tracking;
    }
  }
  return pen;
}

/** Draw `text` centred on `cx`, baseline at `baselineY`. */
function drawCentred(cv: Canvas, text: string, cx: number, baselineY: number, style: TextStyle, color: Rgb): void {
  drawText(cv, text, cx - textWidth(text, style) / 2, baselineY, style, color);
}

/** Draw `text` right-aligned so it ends at `rightX`. */
function drawRight(cv: Canvas, text: string, rightX: number, baselineY: number, style: TextStyle, color: Rgb): void {
  drawText(cv, text, rightX - textWidth(text, style), baselineY, style, color);
}

/** Greedy word wrap: split `text` into lines no wider than `maxW`. */
function wrapLines(text: string, maxW: number, style: TextStyle): string[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const trial = cur === "" ? word : cur + " " + word;
    if (textWidth(trial, style) <= maxW || cur === "") {
      cur = trial;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur !== "") lines.push(cur);
  return lines;
}

/**
 * Draw a left-aligned wrapped paragraph. Returns the y position just
 * below the last baseline + descent, so the caller can stack the next
 * block without measuring twice.
 */
function drawPara(cv: Canvas, text: string, x: number, topY: number, maxW: number, style: TextStyle, leading: number, color: Rgb): number {
  const lines = wrapLines(text, maxW, style);
  let y = topY;
  for (const line of lines) {
    drawText(cv, line, x, y + style.size * 0.82, style, color);
    y += leading;
  }
  return y;
}

/** Centred wrapped paragraph; returns the y just below the last line. */
function drawParaCentred(cv: Canvas, text: string, cx: number, topY: number, maxW: number, style: TextStyle, leading: number, color: Rgb): number {
  const lines = wrapLines(text, maxW, style);
  let y = topY;
  for (const line of lines) {
    drawCentred(cv, line, cx, y + style.size * 0.82, style, color);
    y += leading;
  }
  return y;
}

// ---------------------------------------------------------------------------
// Lead illustration: a merchant ship stopped in the Gulf of Oman
// ---------------------------------------------------------------------------

/** A simple eight-point starburst, used for the munition flash at the stern. */
function starburst(cv: Canvas, cx: number, cy: number, rOuter: number, rInner: number, spikes: number, color: Rgb): void {
  const pts: Pt[] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = (Math.PI * i) / spikes - Math.PI / 2;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  cv.fillPoly(pts, color);
}

/** A little cartoon jet in the sky, nose pointing down-left toward the ship. */
function drawJet(cv: Canvas, cx: number, cy: number, s: number): void {
  const body: Pt[] = [
    [cx - 52 * s, cy + 2 * s],
    [cx - 30 * s, cy - 5 * s],
    [cx + 34 * s, cy - 12 * s],
    [cx + 56 * s, cy - 6 * s],
    [cx + 44 * s, cy + 2 * s],
    [cx + 30 * s, cy + 4 * s],
    [cx - 18 * s, cy + 8 * s],
  ];
  cv.fillPoly(body, HULL_DARK);
  // Swept main wing and tail fin.
  cv.fillPoly(
    [
      [cx - 6 * s, cy - 6 * s],
      [cx + 12 * s, cy - 30 * s],
      [cx + 22 * s, cy - 28 * s],
      [cx + 12 * s, cy - 2 * s],
    ],
    HULL_DARK,
  );
  cv.fillPoly(
    [
      [cx - 46 * s, cy - 2 * s],
      [cx - 38 * s, cy - 18 * s],
      [cx - 30 * s, cy - 16 * s],
      [cx - 32 * s, cy + 0 * s],
    ],
    HULL_DARK,
  );
  // Canopy glint and a thin contrail trailing behind.
  cv.fillPoly(
    [
      [cx + 22 * s, cy - 11 * s],
      [cx + 38 * s, cy - 9 * s],
      [cx + 30 * s, cy - 4 * s],
      [cx + 18 * s, cy - 6 * s],
    ],
    SEA_LIGHT,
  );
  cv.line(cx - 54 * s, cy + 4 * s, cx - 118 * s, cy + 16 * s, 2, WHITE);
}

/** The merchant ship: hull, containers, bridge, funnel, mast and wake. */
function drawShip(cv: Canvas, bx: number, waterY: number, w: number): void {
  const deckY = waterY - 58;
  const hullTop = deckY;
  const hullBot = waterY + 26;
  const sternX = bx + 30;
  const bowX = bx + w - 40;

  // Hull: flat deck, raked bow, rounded stern, slightly deeper amidships.
  cv.fillPoly(
    [
      [sternX, hullTop],
      [bowX - 70, hullTop],
      [bowX, hullTop + 26],
      [bowX - 14, hullBot],
      [sternX + 26, hullBot],
      [sternX, hullBot - 18],
    ],
    HULL,
  );
  // Waterline stripe and a pale sheer line along the deck edge.
  cv.fillPoly(
    [
      [sternX + 4, hullTop + 10],
      [bowX - 66, hullTop + 10],
      [bowX - 52, hullTop + 22],
      [sternX + 4, hullTop + 22],
    ],
    RED,
  );
  cv.rect(sternX, hullTop - 3, bowX - 70 - sternX, 3, DECK);

  // Containers in three rows, alternating muted colours.
  const boxCols: Rgb[] = [
    [196, 84, 44],
    [52, 110, 84],
    [196, 150, 52],
    [74, 104, 150],
  ];
  const boxW = 62;
  const boxH = 24;
  let row = 0;
  for (let y = hullTop - boxH; y >= hullTop - boxH * 3; y -= boxH) {
    const count = row === 0 ? 5 : row === 1 ? 6 : 4;
    for (let i = 0; i < count; i++) {
      const x = sternX + 58 + i * (boxW + 3) + (row === 2 ? 30 : 0);
      cv.rect(x, y, boxW, boxH - 3, boxCols[(i + row) % boxCols.length]);
      cv.rect(x, y, boxW, 2, WHITE);
    }
    row++;
  }

  // Bridge tower near the bow and the funnel behind the containers.
  const bridgeX = bowX - 132;
  cv.rect(bridgeX, hullTop - 96, 52, 96, WHITE);
  cv.rect(bridgeX, hullTop - 96, 52, 10, HULL_DARK);
  for (let f = 0; f < 3; f++) {
    cv.rect(bridgeX + 5, hullTop - 84 + f * 16, 42, 8, NAVY);
  }
  cv.rect(sternX + 78, hullTop - 66, 26, 66, [214, 84, 44]);
  cv.rect(sternX + 78, hullTop - 66, 26, 8, HULL_DARK);

  // Mast with a small Palau-style flag: blue field, gold disc.
  cv.line(bowX - 106, hullTop - 96, bowX - 106, hullTop - 138, 3, HULL_DARK);
  cv.rect(bowX - 106, hullTop - 138, 34, 20, [0, 102, 179]);
  cv.disc(bowX - 89, hullTop - 128, 6, [255, 209, 0]);

  // Bow wave and a foam wake trailing from the stern.
  cv.fillPoly(
    [
      [bowX - 6, waterY + 4],
      [bowX + 44, waterY + 16],
      [bowX + 30, waterY + 26],
      [bowX - 10, waterY + 18],
    ],
    WHITE,
  );
  for (let i = 0; i < 4; i++) {
    cv.ellipse(sternX - 14 - i * 26, waterY + 10 + i * 3, 20 - i * 3, 4, WHITE);
  }
}

/** The whole lead picture inside the box (bx, by, bw, bh). */
function drawLeadPicture(cv: Canvas, bx: number, by: number, bw: number, bh: number): void {
  const horizonY = by + bh * 0.52;

  // Dusk sky in three bands, then the sea in two.
  cv.vband(bx, by, bw, horizonY - by, SKY_TOP, SKY_MID);
  cv.rect(bx, by + (horizonY - by) * 0.62, bw, (horizonY - by) * 0.38, SKY_LOW);
  cv.vband(bx, horizonY, bw, bh - (horizonY - by), SEA_MID, SEA_DEEP);
  cv.rect(bx, horizonY, bw, 3, SEA_LIGHT);

  // Low sun, half-hidden by a thin cloud bar.
  cv.disc(bx + bw * 0.74, by + bh * 0.3, 30, SUN);
  cv.disc(bx + bw * 0.74, by + bh * 0.3, 22, BLAST);
  cv.ellipse(bx + bw * 0.6, by + bh * 0.2, 92, 10, SKY_LOW);
  cv.ellipse(bx + bw * 0.34, by + bh * 0.13, 70, 8, SKY_MID);

  // Distant headland on the horizon, left side.
  cv.fillPoly(
    [
      [bx, horizonY],
      [bx + 90, horizonY - 26],
      [bx + 190, horizonY - 8],
      [bx + 230, horizonY],
    ],
    [122, 104, 82],
  );

  // The blockade line: a dashed marker running down the right third,
  // with two buoys riding the swell.
  const blockX = bx + bw * 0.82;
  cv.dashed(blockX, horizonY + 8, blockX, by + bh - 44, 3, 14, 10, WHITE);
  cv.disc(blockX, horizonY + 46, 8, RED);
  cv.disc(blockX, horizonY + 46, 4, WHITE);
  cv.disc(blockX, by + bh - 62, 8, RED);
  cv.disc(blockX, by + bh - 62, 4, WHITE);

  // The ship sits left of the blockade line, stern toward the viewer.
  drawShip(cv, bx + 40, horizonY + 46, bw * 0.62);

  // The strike: flash and smoke at the stern, where the munitions hit.
  const hitX = bx + 66;
  const hitY = horizonY + 30;
  starburst(cv, hitX, hitY - 18, 46, 18, 9, BLAST);
  starburst(cv, hitX, hitY - 18, 28, 12, 9, BLAST_CORE);
  cv.disc(hitX - 16, hitY - 52, 16, SMOKE);
  cv.disc(hitX + 8, hitY - 66, 20, SMOKE);
  cv.disc(hitX + 26, hitY - 48, 13, SMOKE);

  // The aircraft that fired, high on the right with a contrail.
  drawJet(cv, bx + bw * 0.68, by + bh * 0.2, 1.0);

  // Swell lines across the sea.
  for (let i = 0; i < 6; i++) {
    const wy = horizonY + 26 + i * 22;
    const wx = bx + 30 + (i % 2) * 120;
    cv.line(wx, wy, wx + 90, wy + 4, 2, SEA_LIGHT);
    cv.line(wx + 300, wy + 8, wx + 380, wy + 12, 2, SEA_LIGHT);
  }

  // Caption chip along the bottom edge of the picture.
  cv.rect(bx, by + bh - 34, bw, 34, NAVY);
  drawText(
    cv,
    "A US aircraft fires on the stern of a Palau-flagged merchant ship in the Gulf of Oman.",
    bx + 12,
    by + bh - 12,
    { size: 15, bold: false, tracking: 0 },
    WHITE,
  );
}

// ---------------------------------------------------------------------------
// Page furniture: masthead, headline, briefs, markets, footer
// ---------------------------------------------------------------------------

interface Brief {
  kicker: string;
  head: string;
  body: string;
}

const BRIEFS: Brief[] = [
  {
    kicker: "EU BUDGET",
    head: "Brussels leaves $1.7 trillion budget undecided",
    body: "EU leaders ended their summit without agreement on the 2028\u20132034 budget, worth about $1.7 trillion. A Ukraine loan must wait until December.",
  },
  {
    kicker: "THANKSGIVING STORMS",
    head: "Storms cut power for hundreds of thousands",
    body: "Heavy storms cut power for hundreds of thousands of homes on both US coasts. Macy's 100th Thanksgiving parade moves to Saturday.",
  },
  {
    kicker: "SPAIN VOTES",
    head: "Spain votes on Sunday as conservatives lead",
    body: "Spain votes in a snap election on Sunday. The conservatives lead the polls, and Prime Minister Sanchez trails his rivals.",
  },
];

const LEAD_BODY =
  "A United States aircraft fired precision munitions at the stern of a " +
  "Palau-flagged merchant ship in the Gulf of Oman on Friday, disabling the " +
  "vessel after it pressed on toward Iranian waters despite repeated warnings. " +
  "The crew was unharmed; the ship's propulsion was knocked out. Iran said " +
  "the Strait of Hormuz would not reopen.";

const STANDFIRST =
  "Washington says the ship ignored repeated warnings before the strike; " +
  "Tehran insists the strait stays shut.";

function drawMasthead(cv: Canvas): void {
  // Top rule and dateline row.
  cv.rect(MARGIN, 26, COL_W, 2, INK);
  drawText(cv, "FRIDAY, 27 NOVEMBER 2026", MARGIN, 50, { size: 13, bold: true, tracking: 1 }, INK);
  drawRight(cv, "ONE PAGE  \u2022  ONE PICTURE", MARGIN + COL_W, 50, { size: 13, bold: true, tracking: 1 }, INK);

  // The nameplate.
  drawCentred(cv, "THE WORLD TODAY", PAGE_W / 2, 116, { size: 62, bold: true, tracking: 2 }, INK);
  drawCentred(
    cv,
    "SUMMING UP THE WORLD'S NEWS  \u2022  FRIDAY 27 NOVEMBER 2026",
    PAGE_W / 2,
    140,
    { size: 15, bold: false, tracking: 2 },
    GREY,
  );
  // Double rule under the nameplate.
  cv.rect(MARGIN, 150, COL_W, 3, INK);
  cv.rect(MARGIN, 156, COL_W, 1, INK);
}

function drawHeadline(cv: Canvas): void {
  drawCentred(cv, "US DISABLES SECOND SHIP", PAGE_W / 2, 512, { size: 46, bold: true, tracking: 1 }, INK);
  drawCentred(cv, "IN IRAN BLOCKADE", PAGE_W / 2, 560, { size: 46, bold: true, tracking: 1 }, INK);
  drawParaCentred(
    cv,
    STANDFIRST,
    PAGE_W / 2,
    574,
    780,
    { size: 18, bold: false, tracking: 0 },
    23,
    GREY,
  );
}

function drawBriefs(cv: Canvas, topY: number): void {
  const gap = 24;
  const colW = (COL_W - gap * 2) / 3;
  BRIEFS.forEach((brief, i) => {
    const x = MARGIN + i * (colW + gap);
    // Kicker with a short red rule above it.
    cv.rect(x, topY, 34, 3, RED);
    drawText(cv, brief.kicker, x, topY + 22, { size: 13, bold: true, tracking: 2 }, RED);
    // Headline, then body.
    const headStyle = { size: 20, bold: true, tracking: 0 };
    const headLines = wrapLines(brief.head, colW, headStyle);
    let y = topY + 34;
    for (const line of headLines) {
      drawText(cv, line, x, y + 16, headStyle, INK);
      y += 24;
    }
    drawPara(cv, brief.body, x, y + 4, colW, { size: 15, bold: false, tracking: 0 }, 18, INK);
  });
}

function drawMarkets(cv: Canvas, y: number, h: number): void {
  cv.rect(MARGIN, y, COL_W, h, NAVY);
  const line = "MARKETS:   SHANGHAI +3.7%   \u2022   WORLD STOCKS RISE   \u2022   OIL ON EDGE";
  drawCentred(cv, line, PAGE_W / 2, y + h / 2 + 6, { size: 16, bold: true, tracking: 0 }, WHITE);
}

function drawFooter(cv: Canvas): void {
  cv.rect(MARGIN, 984, COL_W, 1, GREY);
  drawCentred(
    cv,
    "Sources: CBS News  \u2022  Al Jazeera  \u2022  PBS NewsHour  \u2014  All stories reported 27 November 2026.",
    PAGE_W / 2,
    1006,
    { size: 12, bold: false, tracking: 0 },
    GREY,
  );
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function main(): void {
  const cv = new Canvas(PAGE_W, PAGE_H, PAPER);
  // A faint darker edge frames the sheet.
  cv.rect(0, 0, PAGE_W, 4, PAPER_DARK);
  cv.rect(0, PAGE_H - 4, PAGE_W, 4, PAPER_DARK);

  drawMasthead(cv);

  const picX = MARGIN;
  const picY = 166;
  const picW = COL_W;
  const picH = 300;
  cv.rect(picX - 2, picY - 2, picW + 4, picH + 4, INK);
  drawLeadPicture(cv, picX, picY, picW, picH);
  // Tag for the dashed blockade line, set on a paper chip in the sky.
  const blockX = picX + picW * 0.82;
  cv.rect(blockX - 40, picY + 128, 80, 18, PAPER);
  drawCentred(cv, "BLOCKADE", blockX, picY + 141, { size: 11, bold: true, tracking: 1 }, NAVY);

  drawHeadline(cv);

  // Lead story body, full width under a rule.
  cv.rect(MARGIN, 630, COL_W, 1, INK);
  const afterBody = drawPara(cv, LEAD_BODY, MARGIN, 642, COL_W, { size: 18, bold: false, tracking: 0 }, 24, INK);
  void afterBody;

  // Three brief columns, then the markets strip and the footer.
  cv.rect(MARGIN, 748, COL_W, 1, INK);
  drawBriefs(cv, 762);
  drawMarkets(cv, 936, 36);
  drawFooter(cv);

  const png = encodePng(PAGE_W, PAGE_H, cv.px);
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? join(HERE, "out");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "entry.png");
  writeFileSync(outPath, png);
  const sha = createHash("sha256").update(png).digest("hex");
  console.log(`wrote ${outPath} (${png.length} bytes) sha256=${sha}`);
}

main();
