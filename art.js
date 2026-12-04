'use strict';
/* ============================================================
   HEARTHLIGHT — pixel art
   Every sprite here is drawn a pixel at a time, the way 16-bit sprites were:
   a dark, coloured outline; three or four tones per material, lit from the upper
   left (shadows lean cool, highlights lean warm); Bayer dithering where tones meet;
   and a handful of honest animation frames. Nothing is filtered to look pixelated —
   each sprite is built at its true size, then cached once per light level (the old
   console trick of palette-darkening) the first time the game asks for it.
   Pure: no game state and no screen context. ui.js decides what to draw and where.
   ============================================================ */

/* ---------- colour ---------- */
const ART_INK = [11, 14, 19];                       // what a colour becomes where no light reaches
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x, y) => (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
// colours are '#rrggbb' or '#rrggbbaa'; a leading '*' marks a colour that makes its own light
function rgbaOf(c) {
  if (c[0] === '*') c = c.slice(1);
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16), c.length > 7 ? parseInt(c.slice(7, 9), 16) : 255];
}
const hx2 = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
const hexOf = (r, g, b, a) => '#' + hx2(r) + hx2(g) + hx2(b) + (a != null && a < 255 ? hx2(a) : '');
function mixHex(a, b, t) {
  const p = rgbaOf(a), q = rgbaOf(b);
  return hexOf(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t, p[3] + (q[3] - p[3]) * t);
}
const withAlpha = (c, a) => { const p = rgbaOf(c); return hexOf(p[0], p[1], p[2], a); };
const glow = c => '*' + c;                          // emissive: untouched by the dark
/* a material's tones, darkest to lightest — shadows cooler, highlights warmer, as painters do */
function ramp(c) {
  const [r, g, b] = rgbaOf(c);
  const sh = (f, cool) => hexOf(r * f * (1 - cool) + 34 * cool, g * f * (1 - cool) + 32 * cool, b * f * (1 - cool) + 64 * cool);
  const hi = (f, warm) => hexOf(Math.min(255, r * f + 30 * warm), Math.min(255, g * f + 22 * warm), Math.min(255, b * f + 4 * warm));
  return { o: sh(0.3, 0.3), d2: sh(0.56, 0.2), d: sh(0.78, 0.1), b: c, l: hi(1.14, 0.5), l2: hi(1.3, 1) };
}

/* ---------- a sprite under construction ---------- */
class PB {
  constructor(w, h) { this.w = w; this.h = h; this.p = new Array(w * h).fill(null); }
  set(x, y, c) { x = Math.round(x); y = Math.round(y); if (c && x >= 0 && y >= 0 && x < this.w && y < this.h) this.p[y * this.w + x] = c; }
  get(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h ? this.p[y * this.w + x] : null; }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); }
  line(x0, y0, x1, y1, c) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let e = dx + dy;
    for (;;) {
      this.set(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * e;
      if (e2 >= dy) { e += dy; x0 += sx; }
      if (e2 <= dx) { e += dx; y0 += sy; }
    }
  }
  ellipse(cx, cy, rx, ry, c) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const u = (x + 0.5 - cx) / rx, v = (y + 0.5 - cy) / ry;
      if (u * u + v * v <= 1) this.set(x, y, typeof c === 'function' ? c(x, y, u, v) : c);
    }
  }
  disc(cx, cy, r, c) { this.ellipse(cx, cy, r, r, c); }
  /* a lit round: light from the upper left, `tones` dark→light, dithered where they meet */
  ball(cx, cy, rx, ry, tones, bias) {
    this.ellipse(cx, cy, rx, ry, (x, y, u, v) => {
      const l = 0.52 + (bias || 0) - (u * 0.5 + v * 0.75) * 0.5;
      return tones[Math.max(0, Math.min(tones.length - 1, Math.floor(l * tones.length + bayer(x, y) - 0.5)))];
    });
  }
  /* wrap the shape in a one-pixel outline — the line every 16-bit sprite reads by */
  outline(c, skip) {
    const q = this.p.slice();
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.p[y * this.w + x]) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = this.get(x + dx, y + dy);
        if (n && !(skip && skip(n))) { q[y * this.w + x] = c; break; }
      }
    }
    this.p = q;
  }
  /* shift a band of rows sideways (wind in a canopy, the sway of a banner) */
  shiftRows(y0, y1, dx) {
    if (!dx) return;
    for (let y = Math.max(0, y0); y <= Math.min(this.h - 1, y1); y++) {
      const row = this.p.slice(y * this.w, (y + 1) * this.w);
      for (let x = 0; x < this.w; x++) this.p[y * this.w + x] = row[x - dx] || null;
    }
  }
  clone() { const b = new PB(this.w, this.h); b.p = this.p.slice(); return b; }
  /* bake to a canvas at a light level (0 = ink … 3 = full colour); emissive pixels keep their own light */
  toCanvas(level) {
    const f = [0.2, 0.46, 0.73, 1][level];
    const cv = document.createElement('canvas'); cv.width = this.w; cv.height = this.h;
    const g = cv.getContext('2d'), img = g.createImageData(this.w, this.h), d = img.data;
    for (let i = 0; i < this.p.length; i++) {
      const c = this.p[i];
      if (!c) continue;
      let [r, gg, b, a] = rgbaOf(c);
      if (c[0] !== '*' && f < 1) {
        r = ART_INK[0] + (r - ART_INK[0]) * f; gg = ART_INK[1] + (gg - ART_INK[1]) * f; b = ART_INK[2] + (b - ART_INK[2]) * f;
      }
      d[i * 4] = r; d[i * 4 + 1] = gg; d[i * 4 + 2] = b; d[i * 4 + 3] = a;
    }
    g.putImageData(img, 0, 0);
    return cv;
  }
}

/* ---------- the sprite cache ---------- */
const SPRITES = new Map();
/* build(): { pb, ax, ay } — the anchor is the pixel that sits on the thing's place in the world */
function spr(key, build) {
  let s = SPRITES.get(key);
  if (!s) { s = build(); s.cv = []; SPRITES.set(key, s); }
  return s;
}
const lightLevel = det => det >= 0.62 ? 3 : det >= 0.38 ? 2 : det >= 0.15 ? 1 : 0;
function blit(g, s, level, x, y, flip) {
  const cv = s.cv[level] || (s.cv[level] = s.pb.toCanvas(level));
  x = Math.round(x); y = Math.round(y);
  if (!flip) { g.drawImage(cv, x - s.ax, y - s.ay); return; }
  g.save(); g.translate(x, y); g.scale(-1, 1); g.drawImage(cv, -s.ax, -s.ay); g.restore();
}
const srand = key => { let a = 2166136261 >>> 0; for (let i = 0; i < key.length; i++) { a ^= key.charCodeAt(i); a = Math.imul(a, 16777619); } return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };

/* ---------- small shared shapes ---------- */
const SHADOWS = [];
function shadowSprite(w) {
  return SHADOWS[w] || (SHADOWS[w] = spr('shadow' + w, () => {
    const pb = new PB(w + 2, 5);
    pb.ellipse((w + 2) / 2, 2.5, w / 2, 2, (x, y) => (x + y) % 2 === 0 || Math.abs(y - 2) < 1 ? '#05080b5a' : '#05080b38');
    return { pb, ax: Math.floor((w + 2) / 2), ay: 2 };
  }));
}

/* ============================================================
   THE WILD
   ============================================================ */
const LEAF_SETS = [                                  // spring, summer, autumn — a few hues each, per tree
  ['#5f9440', '#6aa046', '#558a3a'],
  ['#3f7034', '#477a36', '#3a6830'],
  ['#c07a2a', '#b0502a', '#c8a03a', '#9a6a2a'],
];
const BARK = '#6b4a2e';
/* wind in a crown: a slow lean with the breeze and a small recoil, in half-steps. The tip moves
   first; the middle of the crown follows only at the height of a gust, so the tree bends, not slides */
const SWAY = [0, 1, 2, 1, 0, 0, -1, 0];
function bend(pb, yTip, yMid, frame) {
  const s = SWAY[frame % SWAY.length], d = Math.sign(s);
  if (Math.abs(s) >= 1) pb.shiftRows(0, yTip, d);
  if (Math.abs(s) >= 2) pb.shiftRows(yTip + 1, yMid, d);
}
/* broadleaf: a cluster of leaf-clumps, each lit on its own; season 0-2, size 0-2, shape 0-2, frame 0-7 sway */
function treeSprite(season, size, shape, frame) {
  return spr(`tree${season}.${size}.${shape}.${frame}`, () => {
    const W = 24, H = 28, cx = 12, base = 26, pb = new PB(W, H), rnd = srand('tree' + shape + size);
    const R = [3.4, 4.8, 6.3][size], trunk = [4, 6, 8][size];
    const bark = ramp(BARK);
    for (let y = base - trunk; y <= base; y++) { pb.set(cx - 1, y, bark.l); pb.set(cx, y, bark.b); if (size) pb.set(cx + 1, y, bark.d); }
    pb.set(cx - 2, base, bark.d); pb.set(cx + 2, base, bark.d2); if (size === 2) { pb.set(cx - 2, base - 1, bark.d); pb.set(cx + 1, base - trunk + 1, bark.d2); }
    const leaf = ramp(LEAF_SETS[season][shape % LEAF_SETS[season].length]);
    const tones = [leaf.d2, leaf.d, leaf.b, leaf.l, leaf.l2];
    const cy = base - trunk - R * 0.55;
    const puffs = [[0, 0.15, 1], [-0.72, 0.38, 0.7], [0.72, 0.32, 0.72], [-0.34, -0.5, 0.66], [0.4, -0.42, 0.62], [0, -0.85, 0.5]]
      .map(([dx, dy, r]) => [cx + dx * R + (rnd() - 0.5) * 1.4, cy + dy * R + (rnd() - 0.5) * 1.2, r * R]);
    puffs.sort((a, b) => b[1] - a[1]);                // lower clumps first, upper ones overlap them
    for (const [px, py, r] of puffs) pb.ball(px, py, r * 1.05, r, tones, 0.02);
    // leaf texture: a few bright flecks in the light, dark gaps in the shade
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const c = pb.get(x, y);
      if (c === leaf.l && rnd() < 0.12) pb.set(x, y, leaf.l2);
      else if (c === leaf.d && rnd() < 0.1) pb.set(x, y, leaf.d2);
    }
    pb.outline(leaf.o);
    bend(pb, Math.floor(cy - R * 0.45), Math.floor(cy), frame);      // the wind takes the crown, not the trunk
    return { pb, ax: cx, ay: base };
  });
}
/* winter: bare limbs — the shape of a tree, and the reader supplies the rest */
function bareSprite(size, shape, snow) {
  return spr(`bare${size}.${shape}.${snow}`, () => {
    const W = 24, H = 28, cx = 12, base = 26, pb = new PB(W, H), rnd = srand('bare' + shape + size);
    const bark = ramp('#5a4634'), R = [4, 5.5, 7][size], trunk = [5, 7, 9][size];
    for (let y = base - trunk; y <= base; y++) { pb.set(cx, y, bark.b); if (size) pb.set(cx - 1, y, bark.l); }
    const limb = (x, y, a, len, depth) => {
      const ex = x + Math.cos(a) * len, ey = y + Math.sin(a) * len;
      pb.line(x, y, ex, ey, depth ? bark.d : bark.b);
      if (depth < 2) { limb(ex, ey, a - 0.45 - rnd() * 0.2, len * 0.6, depth + 1); limb(ex, ey, a + 0.45 + rnd() * 0.2, len * 0.6, depth + 1); }
    };
    const top = base - trunk;
    limb(cx, top, -Math.PI / 2 - 0.5 - rnd() * 0.2, R * 0.75, 0);
    limb(cx, top, -Math.PI / 2 + 0.5 + rnd() * 0.2, R * 0.75, 0);
    limb(cx, top + 1, -Math.PI / 2 + (rnd() - 0.5) * 0.3, R * 0.9, 0);
    if (snow) for (let y = 1; y < H; y++) for (let x = 0; x < W; x++) if (pb.get(x, y) && !pb.get(x, y - 1) && rnd() < 0.55) pb.set(x, y - 1, '#e8eef4');
    pb.outline(withAlpha(bark.o, 160));
    return { pb, ax: cx, ay: base };
  });
}
/* pines: stacked tiers, ragged at the edge, lit from the left */
function pineSprite(size, shape, snow, frame) {
  return spr(`pine${size}.${shape}.${snow}.${frame}`, () => {
    const W = 20, H = 32, cx = 10, base = 30, pb = new PB(W, H), rnd = srand('pine' + shape + size);
    const bark = ramp('#5a3e26');
    const tiers = [2, 3, 4][size], hw = [3.6, 5, 6.4][size], th = [5, 6, 7][size];
    for (let y = base - 3; y <= base; y++) { pb.set(cx, y, bark.b); pb.set(cx - 1, y, bark.l); }
    const nd = ramp(['#2e5a3a', '#335e3c', '#2a5236'][shape % 3]);
    let apex = base - 3 - tiers * (th - 2) - 2;
    for (let i = 0; i < tiers; i++) {
      const ay = apex + i * (th - 2), w0 = hw * (0.55 + i / tiers * 0.45);
      for (let r = 0; r < th; r++) {
        const y = ay + r, half = Math.max(0.6, (r + 1) / th * w0) + (r === th - 1 ? 0 : (rnd() < 0.35 ? -0.8 : 0));
        for (let x = Math.round(cx - half); x <= Math.round(cx + half); x++) {
          const u = (x - cx) / (half + 0.5);
          const l = 0.62 - u * 0.42 - r / th * 0.3;
          const tones = [nd.d2, nd.d, nd.b, nd.l];
          let c = tones[Math.max(0, Math.min(3, Math.floor(l * 4 + bayer(x, y) - 0.5)))];
          if (snow && (r < 2 || (r === th - 1 && rnd() < 0.5)) && rnd() < 0.8) c = r === 0 ? '#f0f4f8' : '#d8e2ec';
          pb.set(x, y, c);
        }
      }
    }
    pb.outline(nd.o);
    bend(pb, apex + 2, -1, frame);                                  // a pine is stiff: only its tip gives
    return { pb, ax: cx, ay: base };
  });
}
/* the ancient trees: old giants, dark as the wood — but lit from inside, so never only ink */
function ancientSprite(frame) {
  return spr('ancient' + frame, () => {
    const W = 28, H = 30, cx = 14, base = 28, pb = new PB(W, H), rnd = srand('ancient');
    const bark = ramp('#3e3428');
    for (let y = base - 9; y <= base; y++) { pb.rect(cx - 2, y, 4, 1, bark.b); pb.set(cx - 2, y, bark.l); pb.set(cx + 1, y, bark.d); }
    pb.rect(cx - 4, base, 8, 1, bark.d); pb.set(cx - 3, base - 1, bark.d); pb.set(cx + 3, base - 1, bark.d2);
    const lf = ramp('#24504a'), tones = [lf.d2, lf.d, lf.b, lf.l];
    for (const [dx, dy, r] of [[0, -1, 8], [-6, 2, 5.5], [6, 2, 5.8], [-3, -6, 5], [4, -6, 5], [0, -10, 4]]) pb.ball(cx + dx, base - 13 + dy, r * 1.05, r, tones);
    pb.outline(lf.o);
    // motes of old light in the leaves, twinkling in turn
    const motes = [[-5, -14], [3, -17], [6, -10], [-2, -9], [1, -21], [-7, -8], [8, -14]];
    motes.forEach(([dx, dy], i) => {
      const on = (i + frame) % 3 !== 0;
      pb.set(cx + dx, base + dy, on ? glow('#a8ffe0') : glow('#4ac8a0'));
      if (on && i % 2 === frame % 2) { pb.set(cx + dx + 1, base + dy, glow('#5ad8b0')); pb.set(cx + dx, base + dy - 1, glow('#5ad8b0')); }
    });
    // a faint seam of light down the trunk
    for (let y = base - 8; y < base - 1; y += 2) pb.set(cx, y, glow(frame % 2 ? '#3aa888' : '#2a8870'));
    return { pb, ax: cx, ay: base };
  });
}
function bushSprite(shape, berries, winter) {
  return spr(`bush${shape}.${berries}.${winter}`, () => {
    const pb = new PB(16, 13), cx = 8, rnd = srand('bush' + shape);
    const lf = ramp(winter ? '#5a5a3a' : ['#3e6a32', '#467234', '#3a6230'][shape]), tones = [lf.d2, lf.d, lf.b, lf.l];
    for (const [dx, dy, r] of [[-3, 1, 3.4], [3, 1, 3.4], [0, -1, 4]]) pb.ball(cx + dx + (rnd() - 0.5), 8 + dy, r, r * 0.85, tones);
    if (winter) for (let i = 0; i < 6; i++) { const x = 3 + Math.floor(rnd() * 10), y = 3 + Math.floor(rnd() * 3); if (pb.get(x, y)) pb.set(x, y - 1, '#e8eef4'); }
    pb.outline(lf.o);
    if (berries && !winter) for (const [x, y] of [[5, 6], [9, 5], [11, 8], [7, 9], [4, 9], [10, 10]].slice(0, berries)) {
      pb.set(x, y, '#c8384a'); pb.set(x + 1, y, '#8a2032'); pb.set(x, y - 1, '#f07080');
    }
    return { pb, ax: cx, ay: 11 };
  });
}
/* stone outcrops: two or three boulders with lit faces, cracks and moss */
function rockSprite(shape) {
  return spr('rock' + shape, () => {
    const pb = new PB(18, 16), rnd = srand('rock' + shape), st = ramp(['#7c8088', '#767a80', '#82868c'][shape]);
    const tones = [st.d2, st.d, st.b, st.l, st.l2];
    const boulders = [[[5, 10, 4.5, 4], [12, 9, 4.6, 5], [8.5, 5.5, 3.6, 3.4]], [[6, 9, 5, 5], [13, 11, 3.6, 3.2]], [[9, 9, 6.4, 5.4], [4, 12, 2.8, 2.4], [14, 12, 2.6, 2.2]]][shape];
    for (const [x, y, rx, ry] of boulders) pb.ball(x, y, rx, ry, tones, 0.06);
    for (let i = 0; i < 3; i++) { const x = 4 + Math.floor(rnd() * 10), y = 6 + Math.floor(rnd() * 6); if (pb.get(x, y)) { pb.set(x, y, st.o); pb.set(x + 1, y + 1, st.d2); } }
    for (let i = 0; i < 5; i++) { const x = 3 + Math.floor(rnd() * 12), y = 4 + Math.floor(rnd() * 4); if (pb.get(x, y) && !pb.get(x, y - 1)) pb.set(x, y, '#5a7a3a'); }
    pb.outline(st.o);
    return { pb, ax: 9, ay: 14 };
  });
}
function ruinSprite(frame) {
  return spr('ruin' + frame, () => {
    const pb = new PB(18, 20), st = ramp('#8c8798'), tones = [st.d2, st.d, st.b, st.l];
    const pillar = (x, top) => { for (let y = top; y <= 17; y++) { pb.set(x, y, st.l); pb.set(x + 1, y, st.b); pb.set(x + 2, y, st.d); } pb.rect(x - 1, 17, 5, 1, st.d2); };
    pillar(3, 6); pillar(12, 9);
    pb.rect(2, 5, 7, 2, st.b); pb.rect(2, 5, 7, 1, st.l); pb.set(8, 6, st.d2);           // a fallen lintel resting crooked
    pb.ball(9, 16, 2.4, 1.6, tones); pb.ball(15, 17, 1.6, 1.2, tones);
    for (const [x, y] of [[4, 10], [13, 12], [5, 14]]) pb.set(x, y, '#5a7a3a');
    pb.outline(st.o);
    // under the stones, something faintly warm breathes
    pb.set(8, 13, glow(frame ? '#f0a843' : '#b87028')); pb.set(9, 13, glow(frame ? '#c88030' : '#f0a843'));
    return { pb, ax: 9, ay: 18 };
  });
}

/* a red seam: grey boulders split open on rust, with a wet glint where the iron shows */
function ironSprite(shape, frame) {
  return spr('iron' + shape + '.' + frame, () => {
    const pb = new PB(18, 16), st = ramp('#74706e'), ru = ramp('#9a4a2a');
    const tones = [st.d2, st.d, st.b, st.l];
    const boulders = [[[5, 10, 4.5, 4], [12, 9, 4.6, 5]], [[9, 9, 6.4, 5.4], [4, 12, 2.8, 2.4]]][shape];
    for (const [x, y, rx, ry] of boulders) pb.ball(x, y, rx, ry, tones, 0.06);
    // the seam: a crooked rust vein through the rock
    for (const [x, y] of [[3, 11], [4, 10], [5, 10], [6, 9], [7, 9], [8, 8], [9, 8], [10, 9], [11, 8], [12, 7], [13, 7], [14, 8]]) {
      if (!pb.get(x, y)) continue;
      pb.set(x, y, ru.b); if (pb.get(x, y + 1)) pb.set(x, y + 1, ru.d);
      if (pb.get(x, y - 1) && (x % 3 === 0)) pb.set(x, y - 1, ru.l);
    }
    pb.set(9 + frame * 3, 8, ru.l2);                                    // a glint that moves as the light does
    for (const [x, y] of [[4, 13], [13, 12]]) pb.set(x, y, '#7a3a20');   // rust run down the stone
    pb.outline(st.o);
    return { pb, ax: 9, ay: 14 };
  });
}
/* the sites: each a small scene, read from a distance */
function siteSprite(kind, frame, done) {
  return spr(`site${kind}.${frame}.${done ? 1 : 0}`, () => {
    let pb, ax, ay;
    if (kind === 'camp') {
      pb = new PB(22, 16); ax = 11; ay = 14;
      const cl = ramp('#8a7a5a');
      for (let y = 4; y <= 13; y++) { const half = (y - 4) * 0.8; for (let x = Math.round(8 - half); x <= Math.round(8 + half); x++) pb.set(x, y, x < 8 - half * 0.2 ? cl.l : x > 8 + half * 0.5 ? cl.d : cl.b); }
      for (let y = 8; y <= 13; y++) { const half = (y - 8) * 0.45; for (let x = Math.round(8 - half); x <= Math.round(8 + half); x++) pb.set(x, y, '#2a2018'); }
      pb.line(8, 2, 8, 4, '#5a3e26');
      for (let x = 2; x <= 7; x++) if (x % 2 === frame) pb.set(x, 13, cl.d2);       // a torn flap, stirring
      // the cold fire ring, and a pack hung high on a pole
      for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; pb.set(17 + Math.round(Math.cos(a) * 2.4), 12 + Math.round(Math.sin(a) * 1.2), '#6a6a6e'); }
      pb.set(17, 12, '#2a2420');
      pb.line(20, 3, 20, 13, '#5a3e26'); pb.rect(18, 4, 3, 3, ramp('#7a6040').b); pb.set(18, 4, ramp('#7a6040').l);
      pb.outline(cl.o);
    } else if (kind === 'wreck') {
      pb = new PB(28, 14); ax = 14; ay = 12;
      const st = ramp('#6e7880');
      pb.ball(12, 8, 9, 3.6, [st.d2, st.d, st.b, st.l]);                       // the long body, lying down
      pb.ball(23, 7, 3.4, 3, [st.d2, st.d, st.b, st.l]);                       // the head
      pb.disc(24, 6.5, 1.2, done ? '#1a1c20' : glow(frame ? '#8ad0ff' : '#5a9ad0'));   // one eye, not quite dark
      for (const x of [5, 9, 13, 17]) pb.set(x, 6, st.d2);
      pb.line(3, 11, 0, 13, st.d); pb.line(8, 11, 6, 13, st.d);                // splayed legs
      if (done) { pb.rect(9, 6, 6, 3, '#1c1c22'); pb.set(10, 7, '#7a3a20'); }   // cut open
      for (const [x, y] of [[4, 9], [15, 10], [20, 9]]) pb.set(x, y, '#5a7a3a');
      pb.outline(st.o);
    } else if (kind === 'hermit') {
      pb = new PB(20, 18); ax = 10; ay = 16;
      const th = ramp('#6a6a44');
      pb.ball(7, 12, 6, 5, [th.d2, th.d, th.b, th.l]);
      pb.ellipse(7, 15, 1.6, 2.4, (x, y) => y >= 14 ? '#1e1610' : null);
      for (let y = 8; y <= 15; y += 2) for (let x = 2; x <= 12; x++) if (pb.get(x, y) && (x + y) % 3 === 0) pb.set(x, y, th.d);
      pb.outline(th.o);
      // a fire no bigger than a hat
      pb.set(15, 15, '#5a3e26'); pb.set(17, 15, '#5a3e26');
      pb.set(16, 14, glow(frame ? '#ffd070' : '#ff9a40')); pb.set(16, 13, glow(frame ? '#ff8030' : '#ffc050')); if (frame) pb.set(15, 13, glow('#ff7a30'));
    } else if (kind === 'graves') {
      pb = new PB(22, 16); ax = 11; ay = 14;
      const st = ramp('#7a7c80');
      for (const [cx, h] of [[5, 6], [11, 8], [17, 5]]) {
        for (let k = 0; k < h; k += 2) pb.ball(cx + ((k / 2) % 2 ? 0.5 : -0.5), 13 - k, 2.6 - k * 0.18, 1.3, [st.d, st.b, st.l]);
      }
      pb.outline(st.o);
      pb.set(11, 4, '#c8b070'); pb.set(12, 4, '#e0c050');                     // a flower someone left
      if (done) { pb.set(5, 7, '#d86a7a'); pb.set(17, 8, '#e0c050'); }
    } else if (kind === 'spring') {
      pb = new PB(22, 18); ax = 11; ay = 15;
      const st = ramp('#6a6e74'), wa = ramp('#5a9aa8');
      pb.ellipse(11, 13, 8.5, 3.4, st.b);
      pb.ellipse(11, 13, 7, 2.4, (x, y, u, v) => v < -0.3 ? wa.l : (x + y + frame) % 5 === 0 ? wa.l2 : wa.b);
      for (const [x, y] of [[3, 12], [19, 13], [6, 15], [16, 15]]) pb.set(x, y, '#5a8a3a');
      pb.outline(st.o);
      // steam, curling up
      for (let k = 0; k < 3; k++) {
        const bx = 7 + k * 4, ph = (frame + k) % 2;
        for (let y = 2; y <= 9; y++) if ((y + k) % 2 === 0) pb.set(bx + Math.round(Math.sin((y + ph * 2) * 0.9) * 1.2), y, withAlpha('#e8eef0', 70 + y * 8));
      }
    } else {                                           // the grey door
      pb = new PB(22, 18); ax = 11; ay = 16;
      const mound = ramp('#4e5a3a'), door = ramp(done ? '#3a3a40' : '#8a9098');
      pb.ball(11, 16, 11, 10, [mound.d2, mound.d, mound.b, mound.l]);
      pb.rect(7, 7, 8, 9, door.b); pb.rect(7, 7, 8, 1, door.l); pb.rect(14, 7, 1, 9, door.d);
      if (done) pb.rect(8, 8, 6, 8, '#141418');
      else { pb.rect(9, 9, 4, 2, door.d); pb.set(13, 12, '#c8a040'); }
      pb.set(7, 6, frame ? '#c83020' : '#5a1810');                             // a little red light above it
      pb.outline(mound.o);
      if (!done) pb.set(7, 6, glow(frame ? '#ff4030' : '#7a2018'));
    }
    if (!done) { for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) pb.set(1 + dx, 1 + dy, glow('#e8d8a0')); }   // a mark not yet searched
    return { pb, ax, ay };
  });
}

/* ---------- the old world, half-swallowed ---------- */
function landmarkSprite(kind, frame, awake, amt) {
  return spr(`lm${kind}.${frame}.${awake ? 1 : 0}.${amt > 0 ? 1 : 0}`, () => {
    const rust = ramp('#7a4e38'), steel = ramp('#7d868e'), st = ramp('#6a6e74');
    let pb, ax, ay;
    if (kind === 'pylon') {
      pb = new PB(20, 36); ax = 10; ay = 34;
      for (let y = 2; y <= 34; y++) { const w = 1 + (y - 2) * 0.2; pb.set(10 - w, y, rust.b); pb.set(10 + w, y, rust.d); }
      for (let y = 6; y <= 32; y += 5) { const w = 1 + (y - 2) * 0.2; pb.line(10 - w, y, 10 + w, y, rust.d); pb.line(10 - w, y, 10 + w + 1, y + 5, rust.d2); }
      pb.rect(4, 6, 12, 1, rust.b); pb.set(3, 7, rust.l); pb.set(16, 7, rust.l);
      pb.outline(withAlpha(rust.o, 200));
    } else if (kind === 'derrick') {
      pb = new PB(20, 30); ax = 10; ay = 28;
      pb.ellipse(10, 27, 7, 2, '#120e0c');
      for (let y = 2; y <= 27; y++) { const w = (y - 2) * 0.26; pb.set(10 - w, y, rust.b); pb.set(10 + w, y, rust.d); }
      for (let y = 8; y <= 26; y += 6) { const w = (y - 2) * 0.26; pb.line(10 - w, y, 10 + w, y, rust.d2); }
      pb.line(10, 4, 17, 10, rust.d); pb.rect(16, 10, 2, 3, rust.d2);
      pb.outline(withAlpha(rust.o, 200));
      if (amt > 0) { pb.set(9, 25, glow(frame ? '#ff9040' : '#c86028')); pb.set(10, 25, glow('#ff9040')); }
    } else if (kind === 'hulk') {
      pb = new PB(20, 14); ax = 10; ay = 12;
      const body = ramp('#7a5040'), tones = [body.d2, body.d, body.b, body.l];
      pb.ball(10, 8, 8.5, 3.6, tones); pb.ball(10, 5, 5, 2.6, tones, 0.05);
      pb.rect(6, 4, 3, 2, '#1c1c22'); pb.rect(11, 4, 3, 2, '#1c1c22');
      pb.disc(5, 11, 1.8, '#26262c'); pb.disc(15, 11, 1.8, '#26262c');
      for (const [x, y] of [[3, 8], [14, 6], [9, 10]]) pb.set(x, y, '#5a7a3a');
      pb.outline(body.o);
    } else if (kind === 'mast') {
      pb = new PB(22, 42); ax = 11; ay = 40;
      pb.line(11, 2, 1, 40, withAlpha('#8c96a0', 110)); pb.line(11, 2, 21, 40, withAlpha('#8c96a0', 110));
      for (let y = 2; y <= 40; y++) { pb.set(11, y, steel.b); pb.set(10, y, steel.l); }
      for (let y = 8; y <= 38; y += 6) pb.rect(9, y, 5, 1, steel.d);
      pb.outline(withAlpha(steel.o, 210));
      if (frame === 0) { pb.set(11, 0, glow('#ff4030')); pb.set(10, 1, glow('#ff6050')); pb.set(11, 1, glow('#ff3020')); }
      if (awake) { pb.set(15, 37, glow('#ffd27a')); pb.rect(14, 38, 3, 2, '#5a4028'); }
    } else if (kind === 'coldhearth') {
      pb = new PB(18, 14); ax = 9; ay = 12;
      pb.ellipse(9, 8, 4, 2.4, '#4a6a36');
      for (let i = 0; i < 9; i++) { const a = i / 9 * Math.PI * 2; pb.ball(9 + Math.cos(a) * 6, 8 + Math.sin(a) * 3.4, 1.5, 1.2, [st.d2, st.d, st.b]); }
      const pot = ramp('#8a5038'); pb.ball(15, 3.5, 2, 2.4, [pot.d, pot.b, pot.l]); pb.rect(13, 1, 4, 1, pot.d2);
      pb.outline(st.o);
      pb.set(9, 8, glow(frame ? '#7a3818' : '#9a4a20'));
    } else if (kind === 'vault') {
      pb = new PB(20, 18); ax = 10; ay = 16;
      const mound = ramp('#4e5a3a');
      pb.ball(10, 15, 10, 9, [mound.d2, mound.d, mound.b, mound.l]);
      pb.rect(6, 7, 8, 10, steel.b); pb.rect(6, 7, 8, 1, steel.l); pb.rect(13, 7, 1, 10, steel.d);
      pb.rect(7, 8, 6, 8, steel.d); pb.disc(10, 11.5, 1.8, steel.l2); pb.disc(10, 11.5, 0.8, steel.d2);
      pb.outline(mound.o);
      if (amt > 0) pb.rect(6, 16, 8, 1, glow(frame ? '#e07a30' : '#b05a20'));
    } else {                                           // the faceless statue
      pb = new PB(18, 28); ax = 9; ay = 26;
      const sv = ramp('#6e726c');
      pb.rect(3, 22, 12, 4, sv.b); pb.rect(3, 22, 12, 1, sv.l); pb.rect(14, 22, 1, 4, sv.d);
      for (let y = 9; y < 22; y++) { const w = 2 + (y - 9) * 0.16; for (let x = Math.round(9 - w); x <= Math.round(9 + w); x++) pb.set(x, y, x < 9 ? sv.l : x === Math.round(9 + w) ? sv.d : sv.b); }
      pb.ball(9, 6.5, 2.4, 2.6, [sv.d, sv.b, sv.l]);
      pb.line(10, 11, 15, 4, sv.b); pb.line(10, 12, 15, 5, sv.d);
      pb.rect(8, 6, 3, 2, sv.d2);                       // where the face was
      pb.outline(sv.o);
      if (awake) { pb.set(5, 25, '#e0c050'); pb.set(12, 25, '#d86a7a'); pb.set(6, 25, '#4a6a34'); }
    }
    return { pb, ax, ay };
  });
}

/* ============================================================
   PEOPLE — built from parts, so every trade, age and pose comes from one figure.
   Faces right; the UI mirrors it for left. Anchor: between the feet.
   pal: { tunic, hair, skin }  kind: 'adult' | 'child' | 'elder'
   pose: 'stand' (2) | 'walk' (4) | 'work' (3) | 'hold' (2) | 'gather' (2) | 'carry' (4) | 'sit' (1) | 'lie' (1)
   ============================================================ */
const SKIN = '#e6c29a';
function personSprite(pal, kind, female, pose, frame, tool) {
  const key = `p${pal.tunic}${pal.hair}${pal.skin || ''}.${kind}.${female ? 1 : 0}.${pose}.${frame}.${tool || ''}`;
  return spr(key, () => {
    const pb = new PB(20, 22), X = 8, child = kind === 'child', elder = kind === 'elder';
    const tu = ramp(pal.tunic), hr = ramp(pal.hair), sk = ramp(pal.skin || SKIN);
    const pants = ramp(mixHex(pal.tunic, '#3a3028', 0.6)), boot = '#2e2219', eye = '#241a14', belt = '#4a3424';
    if (pose === 'lie') {                               // asleep in the open, under a blanket
      pb.rect(5, 15, 10, 3, tu.b); pb.rect(5, 15, 10, 1, tu.l); pb.rect(5, 17, 10, 1, tu.d);
      pb.rect(2, 15, 3, 3, sk.b); pb.rect(2, 14, 3, 1, hr.b); pb.set(1, 15, hr.d); pb.set(1, 16, hr.d);
      pb.outline('#1e1610');
      return { pb, ax: 8, ay: 18 };
    }
    const walk = pose === 'walk' || pose === 'carry';
    const bob = walk ? [0, -1, 0, -1][frame] : pose === 'gather' && frame === 0 ? 1 : pose === 'sit' ? 2 : 0;
    const top = (child ? 8 : 4) + bob, stoop = elder ? 1 : 0;
    const hx = X + stoop;                               // head's left column
    // hair and head
    const hw = child ? 3 : 4;
    pb.rect(hx, top, hw, 1, hr.b); pb.rect(hx - 1, top + 1, hw + 1, 1, hr.b); pb.set(hx, top, hr.l);
    pb.rect(hx, top + 2, hw, child ? 2 : 3, sk.b); pb.set(hx + hw - 1, top + 4, sk.d);
    pb.set(hx - 1, top + 2, hr.d); pb.set(hx - 1, top + 3, hr.d);
    if (female && !child) { pb.set(hx - 1, top + 4, hr.d); pb.set(hx - 1, top + 5, hr.d2); pb.set(hx - 1, top + 6, hr.d2); }
    pb.set(hx + hw - 2, top + 3, eye);
    if (!child) pb.set(hx + hw, top + 3, sk.d);         // the nose, one pixel of profile
    // body
    const ty = top + (child ? 4 : 5), th = child ? 3 : 4, bx = X, bw = child ? 3 : 4;
    for (let y = ty; y < ty + th; y++) for (let x = bx; x < bx + bw; x++) pb.set(x, y, x === bx ? tu.l : x === bx + bw - 1 ? tu.d : tu.b);
    if (!child) pb.rect(bx, ty + th - 1, bw, 1, female ? tu.d : belt);
    // legs and feet
    const ly = ty + th;
    if (pose === 'sit') {
      pb.rect(bx + 1, ly, 4, 1, pants.b); pb.rect(bx + 1, ly + 1, 4, 1, pants.d); pb.set(bx + 5, ly + 1, boot); pb.set(bx + 5, ly, boot);
    } else {
      const legH = child ? 2 : 3;
      const sw = walk ? [[-1, 1], [0, 0], [1, -1], [0, 0]][frame] : pose === 'gather' && frame === 0 ? [-1, 1] : [0, 0];
      if (female && !child) {                           // a skirt to the shin
        for (let y = ly; y < ly + 2; y++) for (let x = bx - (y - ly); x < bx + bw + (y - ly); x++) pb.set(x, y, x <= bx ? tu.l : tu.d);
        pb.set(bx - 1 + sw[0], ly + 2, pants.d); pb.set(bx + bw - 1 + sw[1], ly + 2, pants.b);
        pb.set(bx - 1 + sw[0], ly + 3, boot); pb.set(bx + bw - 1 + sw[1], ly + 3, boot); pb.set(bx + bw + sw[1], ly + 3, boot);
      } else {
        for (let k = 0; k < legH; k++) {
          const lo = k >= legH - 2 ? 1 : 0;             // the knee down swings; the hip stays put
          pb.set(bx + sw[0] * lo, ly + k, pants.d); pb.set(bx + 1 + sw[0] * lo, ly + k, pants.d);
          pb.set(bx + bw - 2 + sw[1] * lo, ly + k, pants.b); pb.set(bx + bw - 1 + sw[1] * lo, ly + k, pants.b);
        }
        pb.set(bx + sw[0], ly + legH, boot); pb.set(bx + 1 + sw[0], ly + legH, boot);
        pb.set(bx + bw - 2 + sw[1], ly + legH, boot); pb.set(bx + bw - 1 + sw[1], ly + legH, boot); pb.set(bx + bw + sw[1], ly + legH, boot);
      }
    }
    // the back arm (behind the body), then the front arm with whatever it holds
    const sy = ty, armL = child ? 2 : 3;
    const swing = walk ? [1, 0, -1, 0][frame] : 0;
    pb.set(bx - 1 - (swing > 0 ? 0 : 0), sy, tu.d); for (let k = 1; k < armL; k++) pb.set(bx - 1 + (k === armL - 1 ? -swing : 0), sy + k, tu.d);
    pb.set(bx - 1 - swing, sy + armL, sk.d);
    const shoulder = [bx + bw, sy];
    let hand = [bx + bw + (walk ? swing : 0), sy + armL];
    const T = TOOLS[tool];
    if (pose === 'carry') hand = [bx + bw, sy + 1];
    if (pose === 'gather') hand = frame === 0 ? [bx + bw + 1, ly + 1] : [bx + bw, sy + armL];
    const toolPose = T && (pose === 'work' || pose === 'hold' || pose === 'walk');
    if (toolPose) hand = T.hand(pose === 'walk' ? 0 : frame, bx + bw, sy);
    pb.line(shoulder[0], shoulder[1], hand[0], hand[1] - 1, tu.b);
    pb.set(hand[0], hand[1], sk.b);
    if (pose === 'carry') { const g = ramp('#7a5a40'); pb.ball(bx + 1, ty - 1, 2.6, 1.6, [g.d, g.b, g.l]); }
    if (pose === 'gather' && frame === 0) { const bk = ramp('#9a7a48'); pb.rect(hand[0], hand[1] + 1, 3, 2, bk.b); pb.set(hand[0] + 1, hand[1] + 1, '#a83a4a'); }
    if (elder && !T && pose !== 'sit') pb.line(hand[0] + 1, hand[1], hand[0] + 2, ly + 3, '#6a4a2c');       // a stick to lean on
    pb.outline('#1e1610', c => c[0] === '*');
    if (toolPose) T.draw(pb, hand, pose === 'walk' ? frame % 2 : frame);           // tools sit over the outline
    return { pb, ax: X + 2, ay: (child ? 16 : 16) + (pose === 'sit' ? 0 : 0) };
  });
}
/* tools: where the hand goes on each frame, and what it holds */
const WOOD = '#7a5634', IRON = '#a8b0b8', IRON_D = '#6a727a';
const TOOLS = {
  axe: {
    hand: f => [[13, 6], [14, 9], [13, 12]][f].slice(), draw(pb, [hx, hy], f) {
      const tip = [[10, 1], [18, 6], [17, 15]][f];
      pb.line(hx, hy, tip[0], tip[1], WOOD);
      const d = [[1, 0], [0, 1], [0, 1]][f]; pb.rect(tip[0] - 1 + d[0], tip[1] - 1, 2, 2, IRON); pb.set(tip[0] - 1, tip[1] - 1, IRON_D);
    },
  },
  pick: {
    hand: f => [[13, 6], [14, 9], [13, 12]][f].slice(), draw(pb, [hx, hy], f) {
      const tip = [[10, 2], [18, 6], [17, 15]][f];
      pb.line(hx, hy, tip[0], tip[1], WOOD);
      pb.line(tip[0] - 2, tip[1] + (f ? 1 : 0), tip[0] + 2, tip[1] - (f ? 1 : 0), IRON); pb.set(tip[0] - 2, tip[1] + (f ? 1 : 0), IRON_D);
    },
  },
  hammer: {
    hand: f => [[13, 7], [14, 9], [13, 11]][f].slice(), draw(pb, [hx, hy], f) {
      const tip = [[12, 3], [17, 7], [16, 13]][f];
      pb.line(hx, hy, tip[0], tip[1], WOOD); pb.rect(tip[0] - 1, tip[1] - 1, 3, 2, IRON_D);
    },
  },
  hoe: {
    hand: f => [[13, 8], [14, 9], [13, 10]][f].slice(), draw(pb, [hx, hy], f) {
      const tip = [[17, 3], [19, 9], [18, 15]][f];
      pb.line(hx - 1, hy + 1, tip[0], tip[1], WOOD); pb.rect(tip[0] - 1, tip[1], 2, 2, IRON);
    },
  },
  rod: {
    hand: () => [13, 10], draw(pb, [hx, hy], f) {
      pb.line(hx, hy, 19, 2, '#8a6a42');
      pb.line(19, 3, 19, 13 + f, withAlpha('#d0dce6', 150)); pb.set(19, 14 + f, '#d04a3a');
    },
  },
  bow: {
    hand: () => [13, 9], draw(pb, [hx, hy], f) {
      for (let y = -4; y <= 4; y++) pb.set(hx + 1 + Math.round((1 - (y * y) / 16) * 1.6), hy + y, '#8a6a42');
      pb.line(hx + 1, hy - 4, hx - (f ? 2 : 0) + 1, hy, '#d8d0c0'); pb.line(hx - (f ? 2 : 0) + 1, hy, hx + 1, hy + 4, '#d8d0c0');
      if (f) pb.line(hx - 1, hy, hx + 5, hy, '#c8b890');
    },
  },
  spear: {
    hand: () => [12, 10], draw(pb, [hx, hy]) {
      pb.line(hx + 1, 1, hx + 1, 17, WOOD); pb.set(hx + 1, 0, IRON); pb.set(hx + 1, 1, IRON); pb.set(hx, 2, IRON_D); pb.set(hx + 2, 2, IRON_D);
    },
  },
  club: {
    hand: () => [12, 10], draw(pb, [hx, hy]) { pb.line(hx, hy, hx + 2, hy - 4, '#8a6a42'); pb.rect(hx + 2, hy - 6, 2, 3, '#6a4a2c'); },
  },
  torch: {
    hand: () => [12, 9], draw(pb, [hx, hy], f) {
      pb.line(hx, hy, hx + 1, hy - 5, '#5a3e26');
      pb.set(hx + 1, hy - 6, glow('#ffd070')); pb.set(hx + 1 + (f ? 1 : 0), hy - 7, glow('#ff9a40')); pb.set(hx + (f ? 0 : 1), hy - 8, glow('#ff7030'));
    },
  },
  lantern: {
    hand: () => [12, 10], draw(pb, [hx, hy], f) {
      pb.set(hx, hy + 1, '#3a3430'); pb.rect(hx - 1, hy + 2, 3, 3, '#3a3430');
      pb.set(hx, hy + 3, glow(f ? '#ffe090' : '#ffc860')); pb.set(hx, hy + 2, glow('#ffb050'));
    },
  },
};
TOOLS.sword = TOOLS.club;

/* ---------- the things in the dark ---------- */
function monsterSprite(type, frame, flash) {
  return spr(`m${type}.${frame}.${flash ? 1 : 0}`, () => {
    const body = flash ? ramp('#e8e4f0') : ramp(type === 'hulk' ? '#2a1c34' : type === 'breaker' ? '#2e1828' : '#24182e');
    const mist = c => withAlpha(c, 150), tones = [body.d2, body.d, body.b, body.l];
    let pb, ax, ay, eyes;
    if (type === 'skitter') {
      pb = new PB(18, 12); ax = 9; ay = 10;
      for (let i = 0; i < 3; i++) {                     // six thin legs, scuttling in turn
        const lx = 5 + i * 3, up = (i + frame) % 2;
        pb.line(lx, 6, lx - 2, 10 - up, body.d); pb.line(lx + 1, 6, lx + 3, 10 - (1 - up), body.d);
      }
      pb.ball(9, 6, 5, 2.6, tones);
      eyes = [[11, 5], [13, 5]];
    } else if (type === 'breaker') {
      pb = new PB(20, 18); ax = 10; ay = 16;
      pb.ball(10, 9, 5.6, 4.6, tones);                  // hunched, built for breaking
      for (let i = 0; i < 4; i++) pb.line(5 + i * 3, 5 - (i % 2), 6 + i * 3, 2 - (i % 2) - frame, body.l);
      pb.line(14, 9, 16 + frame, 15, body.d); pb.line(15, 9, 17 + frame, 15, body.d);
      pb.line(6, 12, 5, 16 - frame, body.d2); pb.line(12, 12, 13, 16 - (1 - frame), body.d2);
      eyes = [[13, 7], [15, 7]];
    } else {
      pb = new PB(24, 30); ax = 12; ay = 28;
      pb.ball(12, 13, 7, 6, tones);                     // shoulders like a doorway
      pb.ball(12, 21, 5, 6, tones);
      pb.ball(13, 5, 3, 3, tones);
      const sway = frame ? 1 : 0;
      pb.line(5, 12, 3 + sway, 24, body.d); pb.line(6, 12, 4 + sway, 24, body.d);
      pb.line(19, 12, 20 - sway, 24, body.d); pb.line(18, 12, 19 - sway, 24, body.d);
      pb.line(9, 26, 9 - sway, 28, body.d2); pb.line(15, 26, 15 + sway, 28, body.d2);
      eyes = [[12, 5], [15, 5]];
    }
    // their edges are mist more than skin
    for (let i = 0; i < pb.p.length; i++) if (pb.p[i] && (i % pb.w + Math.floor(i / pb.w)) % 3 === 0) {
      const x = i % pb.w, y = Math.floor(i / pb.w);
      if (!pb.get(x - 1, y) || !pb.get(x + 1, y) || !pb.get(x, y - 1)) pb.p[i] = mist(pb.p[i]);
    }
    for (const [x, y] of eyes) pb.set(x, y, glow(type === 'hulk' ? '#ff3018' : '#ff5040'));
    return { pb, ax, ay };
  });
}

/* ---------- the village animal ---------- */
function petSprite(kind, c1, c2, pose, frame) {
  return spr(`pet${kind}${c1}${c2}.${pose}.${frame}`, () => {
    const pb = new PB(16, 12), a = ramp(c1), b = ramp(c2);
    const tones = [a.d, a.b, a.l];
    if (pose === 'sit') {
      pb.ball(7, 7, 3, 3.4, tones); pb.ball(9, 3.5, 2.2, 2, tones);
    } else {
      pb.ball(7, 7, 4.6, 2.4, tones);                   // the body
      pb.ball(12, 5, 2.2, 2, tones);                    // the head, held forward
      const leg = [[0, 1], [1, 0], [0, -1], [-1, 0]][frame];
      for (const [x, o] of [[4, leg[0]], [5, leg[1]], [9, leg[1]], [10, leg[0]]]) { pb.set(x + o, 9, a.d); pb.set(x + o, 10, a.d2); }
    }
    pb.ball(6, 6, 1.8, 1.2, [b.d, b.b, b.l]);           // the patch
    const hx = pose === 'sit' ? 9 : 12, hy = pose === 'sit' ? 3 : 5;
    if (kind === 'dog') { pb.set(hx - 1, hy - 2, b.d); pb.set(hx - 1, hy - 1, b.d); pb.set(hx + 2, hy + 1, '#1a1410'); }
    else { pb.set(hx - 1, hy - 2, a.b); pb.set(hx + 1, hy - 2, a.b); pb.set(hx - 1, hy - 3, a.l); pb.set(hx + 1, hy - 3, a.l); }
    pb.set(hx + 1, hy, '#1a1410');
    // the tail never lies
    const wag = kind === 'dog' ? [-2, -1, 0, -1][frame] : [-1, -1, 0, 0][frame];
    pb.line(2, 6, 0, 4 + wag, a.b); pb.set(0, 3 + wag, a.l);
    pb.outline('#1a1410');
    return { pb, ax: 7, ay: 10 };
  });
}

/* ---------- the trader: a covered wagon and a patient horse ---------- */
function wagonSprite(frame, moving) {
  return spr(`wagon${frame}.${moving ? 1 : 0}`, () => {
    const pb = new PB(36, 24), wood = ramp('#6e4f30'), cloth = ramp('#cbb48a'), horse = ramp('#7a5a3e');
    pb.rect(2, 12, 18, 5, wood.b); pb.rect(2, 12, 18, 1, wood.l); pb.rect(2, 16, 18, 1, wood.d);
    pb.ellipse(11, 12, 10, 8, (x, y, u, v) => v < 0 ? [cloth.d, cloth.b, cloth.l][Math.max(0, Math.min(2, Math.floor((0.6 - u * 0.4 - v * 0.3) * 3 + bayer(x, y) - 0.5)))] : null);
    for (const x of [6, 11, 16]) pb.line(x, 5, x, 11, cloth.d);
    for (const wx of [5, 16]) {                         // wheels, with spokes that turn
      pb.disc(wx, 18.5, 3, '#2c2017'); pb.disc(wx, 18.5, 2, wood.d);
      if (frame % 2 === 0 || !moving) { pb.set(wx, 17, wood.l); pb.set(wx, 20, wood.l); } else { pb.set(wx - 1, 18, wood.l); pb.set(wx + 1, 19, wood.l); }
      pb.set(wx, 18.5, '#2c2017');
    }
    pb.line(20, 14, 25, 14, wood.d);                    // the shafts
    // the horse, walking or standing and steaming
    pb.ball(28, 13, 4.6, 2.8, [horse.d, horse.b, horse.l]);
    pb.rect(31, 8, 2, 5, horse.b); pb.ball(33, 8, 2, 1.6, [horse.d, horse.b, horse.l]); pb.set(31, 7, horse.d);
    pb.line(25, 11, 24, 13, '#3a2a1e');                 // tail
    const lg = moving ? [[0, 1], [1, 0], [0, -1], [-1, 0]][frame] : [0, 0];
    for (const [x, o] of [[25, lg[0]], [26, lg[1]], [30, lg[1]], [31, lg[0]]]) { pb.line(x, 15, x + o, 19, horse.d); pb.set(x + o, 20, '#2a1e16'); }
    pb.outline('#1e1610');
    pb.set(34, 8, '#1a1410');
    pb.set(21, 9, glow(frame % 2 ? '#ffd27a' : '#ffc060')); pb.set(21, 10, glow('#ffb050'));   // the swinging lantern
    return { pb, ax: 18, ay: 21 };
  });
}
function critterSprite(frame) {
  return spr('rabbit' + frame, () => {
    const pb = new PB(8, 7), f = ramp('#8a7456');
    pb.ball(3.5, 4.5 - frame, 2.6, 1.8, [f.d, f.b, f.l]); pb.set(5, 2 - frame, f.b); pb.set(5, 1 - frame, f.l); pb.set(6, 3 - frame, '#1a1410'); pb.set(1, 4 - frame, '#e8e0d0');
    pb.outline('#2a2016');
    return { pb, ax: 4, ay: 6 };
  });
}

/* ============================================================
   BUILDINGS — 16 pixels of footprint, up to 10 more of roof and chimney above it.
   Anchor: the middle of the tile's bottom edge.
   ============================================================ */
const B_OUT = '#20160e';
function gable(pb, x0, x1, yTop, yEave, mat, style) {
  const R = ramp(mat), cx = (x0 + x1) / 2;
  for (let y = yTop; y <= yEave; y++) {
    const t = (y - yTop) / Math.max(1, yEave - yTop), half = 0.6 + t * (x1 - x0) / 2;
    for (let x = Math.round(cx - half); x <= Math.round(cx + half); x++) {
      let c = x <= cx ? R.l : R.b;
      if (style === 'thatch' && (y - yTop) % 2 === 1 && (x + y) % 3 === 0) c = x <= cx ? R.b : R.d;
      if (style === 'shingle' && ((x + (y % 2) * 2) % 4 === 0 || (y - yTop) % 2 === 0 && x % 2 === 0 && x > cx)) c = R.d;
      if (y === yTop) c = R.l2;
      if (y === yEave) c = R.d2;
      pb.set(x, y, c);
    }
  }
}
function logWall(pb, x0, x1, y0, y1, mat) {
  const R = ramp(mat);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) pb.set(x, y, (y - y0) % 2 ? R.d : x < (x0 + x1) / 2 ? R.l : R.b);
  for (let y = y0; y <= y1; y += 2) { pb.set(x0, y, R.l2); pb.set(x1, y, R.l); }      // log ends at the corners
}
function plankWall(pb, x0, x1, y0, y1, mat) {
  const R = ramp(mat);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) pb.set(x, y, (x - x0) % 3 === 2 ? R.d : x === x0 ? R.l : R.b);
  pb.rect(x0, y1, x1 - x0 + 1, 1, R.d2);
}
function stoneWall(pb, x0, x1, y0, y1, mat) {
  const R = ramp(mat);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const mortar = (y - y0) % 3 === 2 || (x + ((Math.floor((y - y0) / 3)) % 2) * 2) % 4 === 0;
    pb.set(x, y, mortar ? R.d : (x + y) % 5 === 0 ? R.l : x < (x0 + x1) / 2 ? R.b : mixHex(R.b, R.d, 0.4));
  }
}
function doorway(pb, x, y, w, h) { pb.rect(x, y, w, h, '#2a1c12'); pb.rect(x, y, w, 1, '#5a3e26'); pb.set(x + w - 1, y + Math.floor(h / 2), '#8a6a3a'); }
function windowPane(pb, x, y, lit, f) {
  if (lit) { pb.rect(x, y, 2, 2, glow(f ? '#ffd27a' : '#ffc860')); pb.set(x, y, glow('#ffe8a8')); }
  else { pb.rect(x, y, 2, 2, '#2a2420'); pb.set(x, y, '#4a4440'); }
}
function pennant(pb, x, y, color, f) {
  pb.line(x, y, x, y + 6, '#4a3424');
  const c = ramp(color);
  for (let k = 0; k < 4; k++) pb.set(x + 1 + k, y + (f && k > 1 ? 1 : 0), k < 2 ? c.l : c.b);
  for (let k = 0; k < 3; k++) pb.set(x + 1 + k, y + 1 + (f && k > 1 ? 1 : 0), c.d);
}

function buildingSprite(type, v) {
  const tall = type === 'lookout';
  return spr(`b${type}.${v.lit ? 1 : 0}.${v.lvl || 1}.${v.f || 0}.${v.phase || ''}`, () => {
    const pb = new PB(18, tall ? 40 : 28), f = v.f || 0, B = tall ? 12 : 0;   // B: extra rows above for tall ones
    const Y = y => y + B;
    switch (type) {
      case 'cabin': {
        logWall(pb, 2, 15, Y(17), Y(25), '#8a6240');
        gable(pb, 1, 16, Y(8), Y(17), v.lvl > 1 ? '#7a4a3a' : '#b08a4a', v.lvl > 1 ? 'shingle' : 'thatch');
        if (v.lvl > 1) { stoneWall(pb, 12, 13, Y(5), Y(10), '#8a8a8e'); }
        doorway(pb, 7, Y(20), 3, 6);
        windowPane(pb, 3, Y(19), v.lit, f); windowPane(pb, 12, Y(19), v.lit, f);
        if (v.lvl > 1) { pb.set(3, Y(21), '#c8384a'); pb.set(4, Y(21), '#e0c050'); pb.set(12, Y(21), '#e0c050'); pb.set(13, Y(21), '#c8384a'); }
        break;
      }
      case 'forager': {
        const th = ramp('#7a8a44');
        pb.ball(8.5, Y(19), 7.4, 6.6, [th.d2, th.d, th.b, th.l]);
        for (let y = Y(14); y <= Y(25); y += 2) for (let x = 2; x <= 15; x++) if (pb.get(x, y) && (x + y) % 4 === 0) pb.set(x, y, th.d);
        pb.ellipse(8.5, Y(24), 2.2, 3.4, (x, y) => y >= Y(21) ? '#2a1c12' : null);
        pb.set(7, Y(20), '#5a8a3a'); pb.set(10, Y(20), '#5a8a3a'); pb.set(8, Y(19), '#7aa04a');      // herbs drying over the door
        const bk = ramp('#9a7a48'); pb.rect(13, Y(23), 4, 3, bk.b); pb.rect(13, Y(23), 4, 1, bk.l); pb.set(14, Y(23), '#c8384a'); pb.set(15, Y(22), '#c8384a');
        break;
      }
      case 'woodcutter': {
        const w = ramp('#6a4a2c');
        pb.line(3, Y(14), 3, Y(25), w.d); pb.line(14, Y(16), 14, Y(25), w.d);
        for (let x = 2; x <= 15; x++) { const y = Y(13) + Math.round((x - 2) * 2 / 13); pb.set(x, y, w.l); pb.set(x, y + 1, w.b); pb.set(x, y + 2, w.d); }
        const log = ramp('#8a6440');
        for (const [x, y] of [[5, 24], [8, 24], [11, 24], [6.5, 21.5], [9.5, 21.5], [8, 19]]) { pb.disc(x, Y(y), 1.6, log.d); pb.set(x, Y(y) - 0.5, '#c8a068'); }
        pb.rect(13, Y(23), 3, 3, '#5a3e26'); pb.rect(13, Y(23), 3, 1, '#a07848');
        pb.line(15, Y(22), 16, Y(19), '#7a5634'); pb.rect(16, Y(18), 1, 2, IRON);
        break;
      }
      case 'fisher': {
        const pl = ramp('#7a5a3a');
        for (const x of [2, 7, 12, 15]) pb.line(x, Y(21), x, Y(25), pl.d2);
        for (let y = Y(16); y <= Y(20); y++) for (let x = 1; x <= 16; x++) pb.set(x, y, x % 3 === 0 ? pl.d : y === Y(16) ? pl.l : pl.b);
        for (let x = 3; x <= 13; x++) pb.set(x, Y(25), withAlpha('#9ac8e0', 120));           // water lapping under
        const hull = ramp('#6a4a30'); pb.ball(11, Y(23), 4.4, 1.6, [hull.d, hull.b, hull.l]);
        const br = ramp('#7a5434'); pb.rect(2, Y(12), 3, 4, br.b); pb.rect(2, Y(12), 3, 1, br.l); pb.rect(2, Y(14), 3, 1, '#3e3a36');
        pb.line(13, Y(16), 16, Y(8), '#8a6a42'); pb.line(16, Y(9), 16, Y(13), withAlpha('#d0dce6', 150));
        for (let x = 6; x <= 10; x++) for (let y = Y(14); y <= Y(15); y++) if ((x + y) % 2 === 0) pb.set(x, y, '#9a9488');
        break;
      }
      case 'hunter': {
        const hd = ramp('#a08262');
        for (let y = Y(11); y <= Y(25); y++) { const half = (y - Y(11)) * 0.48; for (let x = Math.round(8.5 - half); x <= Math.round(8.5 + half); x++) pb.set(x, y, x < 8.5 - half * 0.3 ? hd.l : x > 8.5 + half * 0.5 ? hd.d : hd.b); }
        pb.line(6, Y(7), 10, Y(12), '#5a3e26'); pb.line(11, Y(7), 7, Y(12), '#5a3e26');
        for (let y = Y(19); y <= Y(25); y++) { const half = (y - Y(19)) * 0.4; for (let x = Math.round(8.5 - half); x <= Math.round(8.5 + half); x++) pb.set(x, y, '#2a1c12'); }
        pb.line(13, Y(16), 13, Y(25), '#5a3e26'); pb.line(16, Y(16), 16, Y(25), '#5a3e26'); pb.line(13, Y(16), 16, Y(16), '#5a3e26');
        pb.ellipse(14.5, Y(19.5), 1.4, 2.6, '#8a6a4a');
        break;
      }
      case 'farm': {
        const soil = ramp(v.phase === 'frozen' ? '#6a6a6e' : '#5c4632');
        for (let y = Y(12); y <= Y(25); y++) for (let x = 1; x <= 16; x++) pb.set(x, y, (y - Y(12)) % 3 === 2 ? soil.d : (y - Y(12)) % 3 === 0 ? soil.l : soil.b);
        const ph = v.phase;
        for (let row = 0; row < 5; row++) {
          const fy = Y(12) + row * 3 + 1;
          for (let x = 2; x <= 15; x += 2) {
            const sway = (f && (x + row) % 4 < 2) ? 1 : 0;
            if (ph === 'till' && (x + row) % 5 === 0) pb.set(x, fy, soil.l2);
            else if (ph === 'sow') pb.set(x + (row % 2), fy, '#d8c488');
            else if (ph === 'fallow' && (x + row) % 3 === 0) pb.set(x, fy, '#b8a060');
            else if (ph === 'frozen') { pb.set(x, fy - 1, '#e8eef4'); pb.set(x + 1, fy - 1, '#d8e2ec'); }
            else if (ph && ph.startsWith('grow')) {
              const hgt = +ph.slice(4) + 1, g = ramp('#5a9a3c');
              for (let k = 0; k < hgt; k++) pb.set(x + (k === hgt - 1 ? sway : 0), fy - k, k === hgt - 1 ? g.l : g.b);
            } else if (ph === 'harvest') {
              const w = ramp('#d8b545');
              pb.set(x, fy, w.d); pb.set(x, fy - 1, w.b); pb.set(x + sway, fy - 2, w.l); pb.set(x + sway, fy - 3, w.l2);
            }
          }
        }
        // a scarecrow keeping the corner
        pb.line(14, Y(4), 14, Y(13), '#5a3e26'); pb.line(11, Y(7) + (f ? 1 : 0), 17, Y(7) - (f ? 1 : 0), '#5a3e26');
        pb.rect(13, Y(6), 3, 4, '#a84a3a'); pb.disc(14.5, Y(3.5), 1.6, '#d8c070'); pb.rect(12, Y(1), 5, 1, '#5a4028'); pb.rect(13, Y(0), 3, 1, '#5a4028');
        break;
      }
      case 'storehouse': {
        plankWall(pb, 2, 15, Y(15), Y(25), '#7a5444');
        gable(pb, 1, 16, Y(6), Y(15), '#5e5a66', 'shingle');
        pb.rect(6, Y(18), 6, 8, '#4a3424'); pb.line(6, Y(18), 11, Y(25), '#a07848'); pb.line(11, Y(18), 6, Y(25), '#a07848');
        pb.rect(6, Y(18), 6, 1, '#a07848'); pb.line(8, Y(18), 8, Y(25), '#2a1c12');
        pb.rect(7, Y(10), 4, 3, '#3a2a1c'); pb.set(8, Y(11), '#c8a048');                  // a wisp of hay at the loft door
        break;
      }
      case 'delver': {
        pb.ellipse(8, Y(22), 5.4, 2.8, (x, y, u, v2) => v2 < -0.3 ? '#3a3028' : '#0c0a08');
        pb.line(6, Y(13), 6, Y(21), '#8a6a42'); pb.line(9, Y(13), 9, Y(21), '#8a6a42');
        for (let y = Y(14); y <= Y(20); y += 2) pb.line(6, y, 9, y, '#6a4a2c');
        pb.line(2, Y(25), 7, Y(10), '#5a3e26'); pb.line(13, Y(25), 8, Y(10), '#5a3e26'); pb.line(5, Y(10), 10, Y(10), '#5a3e26');
        pb.line(8, Y(10), 8, Y(20), withAlpha('#c8b890', 170));
        pb.line(15, Y(10), 15, Y(25), '#4a3424');
        pb.rect(14, Y(10), 3, 3, '#3a3430'); pb.set(15, Y(11), glow(f ? '#ffd27a' : '#ffb050'));
        const cr = ramp('#7a5a38'); pb.rect(1, Y(22), 3, 3, cr.b); pb.rect(1, Y(22), 3, 1, cr.l);
        break;
      }
      case 'lookout': {
        const w = ramp('#6a6048');
        pb.line(4, Y(25), 5, Y(-2), w.d); pb.line(13, Y(25), 12, Y(-2), w.d);
        for (let y = Y(22); y > Y(-2); y -= 6) { pb.line(5, y, 12, y - 5, w.d2); pb.line(12, y, 5, y - 5, w.d2); }
        for (let y = Y(24); y > Y(0); y -= 3) pb.line(8, y, 9, y, w.l);
        pb.rect(2, Y(-4), 14, 3, w.b); pb.rect(2, Y(-4), 14, 1, w.l); pb.rect(2, Y(-2), 14, 1, w.d2);
        pb.line(2, Y(-7), 2, Y(-4), w.d); pb.line(15, Y(-7), 15, Y(-4), w.d); pb.line(2, Y(-7), 15, Y(-7), w.b);
        gable(pb, 2, 15, Y(-12), Y(-8), '#5a5444', 'thatch');
        pennant(pb, 9, 0, '#c8a040', f);
        break;
      }
      case 'muster': {
        const tr = ramp('#8a7050'); pb.ellipse(8.5, Y(22), 8, 3.4, (x, y) => (x + y) % 2 ? withAlpha(tr.b, 120) : withAlpha(tr.d, 120));
        pb.line(6, Y(11), 6, Y(25), '#5a3e26'); pb.line(3, Y(15), 9, Y(15), '#5a3e26');
        const st = ramp('#c8a860'); pb.ball(6, Y(18), 2.4, 3, [st.d, st.b, st.l]); pb.disc(6, Y(11.5), 1.6, st.b);
        pb.line(11, Y(17), 16, Y(17), '#6a4a2c'); pb.line(11, Y(17), 11, Y(25), '#5a3e26'); pb.line(16, Y(17), 16, Y(25), '#5a3e26');
        for (const x of [12, 14]) { pb.line(x, Y(18), x + 1, Y(24), '#8a6a42'); pb.rect(x, Y(18), 2, 2, '#6a4a2c'); }
        break;
      }
      case 'quarry': {
        const s = ramp('#868a92');
        const block = (x, y, w, h) => { pb.rect(x, y, w, h, s.b); pb.rect(x, y, w, 1, s.l2); pb.rect(x, y + 1, 1, h - 1, s.l); pb.rect(x + w - 1, y + 1, 1, h - 1, s.d); pb.rect(x, y + h - 1, w, 1, s.d2); };
        block(2, Y(20), 6, 6); block(8, Y(21), 7, 5); block(4, Y(15), 6, 5); block(10, Y(16), 4, 5);
        pb.line(15, Y(14), 16, Y(24), '#7a5634'); pb.line(14, Y(14), 17, Y(13), IRON);
        for (const [x, y] of [[1, 25], [16, 25], [9, 20]]) pb.set(x, Y(y), s.d);
        break;
      }
      case 'watch': {
        stoneWall(pb, 3, 14, Y(19), Y(25), '#7a7a80');
        plankWall(pb, 4, 13, Y(11), Y(18), '#7a5434');
        for (let x = 4; x <= 13; x += 3) pb.rect(x, Y(9), 2, 2, '#8a8a90');
        doorway(pb, 7, Y(21), 3, 5);
        const bn = ramp('#a83a3a');
        for (let y = Y(12); y <= Y(16); y++) for (let x = 10; x <= 12; x++) pb.set(x + (f && y > Y(14) ? 1 : 0), y, x === 10 ? bn.l : bn.b);
        pb.line(15, Y(12), 15, Y(25), '#7a5634'); pb.set(15, Y(11), IRON); pb.line(16, Y(13), 16, Y(25), '#7a5634'); pb.set(16, Y(12), IRON);
        break;
      }
      case 'garrison': {
        stoneWall(pb, 1, 16, Y(12), Y(25), '#80777a');
        for (let x = 1; x <= 16; x += 3) pb.rect(x, Y(10), 2, 2, '#90878a');
        for (const x of [4, 12]) pb.rect(x, Y(14), 1, 3, '#16141a');
        pb.rect(7, Y(19), 4, 7, '#2a1c12'); pb.rect(8, Y(18), 2, 1, '#2a1c12'); pb.rect(7, Y(19), 4, 1, '#5a4a3a');
        pennant(pb, 8, Y(3), '#a83a3a', f);
        break;
      }
      case 'palisade': {
        const w = ramp('#6e5634');
        for (const x0 of [1, 5, 9, 13]) {
          for (let y = Y(12); y <= Y(25); y++) { pb.set(x0, y, w.l); pb.set(x0 + 1, y, w.b); pb.set(x0 + 2, y, w.d); }
          pb.set(x0 + 1, Y(10), w.l); pb.set(x0, Y(11), w.l); pb.set(x0 + 1, Y(11), w.b); pb.set(x0 + 2, Y(11), w.d);
        }
        for (let x = 1; x <= 15; x++) pb.set(x, Y(18), '#b8a070');
        break;
      }
      case 'kiln': {
        const br = ramp('#9a4a30');
        pb.ball(8.5, Y(20), 7.2, 7.4, [br.d2, br.d, br.b, br.l]);
        for (let y = Y(15); y <= Y(25); y += 3) for (let x = 2; x <= 15; x++) if (pb.get(x, y) && (x + y) % 3 === 0) pb.set(x, y, br.d2);
        stoneWall(pb, 12, 13, Y(9), Y(14), '#7a4030');
        pb.ellipse(8.5, Y(25), 3, 3.6, (x, y) => y >= Y(22) ? glow((x + y + f) % 2 ? '#ff8a30' : '#ffc050') : null);
        pb.set(8, Y(24), glow(f ? '#fff0b0' : '#ffd070'));
        const log = ramp('#7a5634'); pb.rect(0, Y(24), 3, 2, log.b); pb.set(0, Y(24), '#c8a068');
        break;
      }
      case 'forge': {
        // a stone forge under a lean-to: bellows, anvil, a quench barrel; it glows while worked
        stoneWall(pb, 2, 9, Y(14), Y(25), '#7a7470');
        const roof = ramp('#5a4a3a');
        for (let x = 1; x <= 16; x++) { const y = Y(11) + Math.round((x - 1) * 3 / 15); pb.set(x, y, roof.l); pb.set(x, y + 1, roof.b); pb.set(x, y + 2, roof.d); }
        pb.line(15, Y(14), 15, Y(25), '#5a3e26');
        stoneWall(pb, 4, 7, Y(4), Y(11), '#6a6460');                                   // the chimney
        pb.rect(4, Y(19), 5, 4, v.lit ? glow((f % 2) ? '#ff8a30' : '#ffb050') : '#2a2020');
        if (v.lit) { pb.set(5, Y(20), glow('#fff0b0')); pb.set(6, Y(3), withAlpha('#b0a8a0', 120)); pb.set(5 + (f % 2), Y(2), withAlpha('#b0a8a0', 80)); }
        const anvil = ramp('#4a4e56');
        pb.rect(10, Y(21), 5, 2, anvil.b); pb.rect(10, Y(21), 5, 1, anvil.l); pb.rect(11, Y(23), 3, 3, anvil.d);
        if (v.lit && f % 2) pb.set(12, Y(20), glow('#ffe090'));                         // a spark off the hammer
        const bar = ramp('#6a4a2c'); pb.rect(15, Y(22), 3, 4, bar.b); pb.rect(15, Y(22), 3, 1, '#3a5a6a');
        break;
      }
      case 'shrine': {
        const s = ramp('#6e6e7a');
        const stele = (x, top, w) => { for (let y = top; y <= Y(25); y++) for (let k = 0; k < w; k++) pb.set(x + k, y, k === 0 ? s.l : k === w - 1 ? s.d : s.b); pb.rect(x, top, w, 1, s.l2); };
        stele(2, Y(16), 3); stele(7, Y(12), 4); stele(13, Y(17), 3);
        for (const [x, y, o] of [[3, 15, 0], [8, 11, 1], [14, 16, 2]]) {
          pb.set(x, Y(y), '#e8e0c8');
          pb.set(x, Y(y) - 1, glow((f + o) % 2 ? '#ffe090' : '#ffb850')); if ((f + o) % 3) pb.set(x, Y(y) - 2, glow('#ff9040'));
        }
        pb.set(10, Y(24), '#c8384a'); pb.set(11, Y(24), '#e0c050');            // offerings
        break;
      }
      case 'lamplighter': {
        const log = ramp('#8a6440');
        for (const [x, y] of [[2, 24], [5, 24], [3.5, 21.5]]) { pb.disc(x, Y(y), 1.5, log.d); pb.set(x, Y(y) - 0.5, '#c8a068'); }
        pb.line(11, Y(4), 11, Y(25), '#5a3e26'); pb.line(11, Y(4), 15, Y(4), '#5a3e26'); pb.set(15, Y(5), '#3a3430');
        pb.rect(14, Y(6), 3, 4, '#3a3430'); pb.set(15, Y(7), glow(f ? '#ffe090' : '#ffc050')); pb.set(15, Y(8), glow('#ffb050'));
        break;
      }
      case 'scaffold': {
        const w = ramp('#a08458'), stage = v.phase || 0;
        const wallTop = Y(25) - stage * 3;
        if (stage > 0) plankWall(pb, 3, 14, wallTop, Y(25), '#8a6a42');
        pb.line(2, Y(12), 2, Y(25), w.d); pb.line(15, Y(12), 15, Y(25), w.d);
        pb.line(2, Y(12), 15, Y(12), w.b); pb.line(2, Y(19), 15, Y(19), w.b); pb.line(2, Y(12), 15, Y(25), w.d2);
        for (let y = Y(14); y <= Y(24); y += 2) pb.set(16, y, w.l); pb.line(16, Y(13), 16, Y(25), w.d2);
        pb.rect(4, Y(24), 6, 1, w.l); pb.rect(5, Y(23), 5, 1, w.b);
        break;
      }
      case 'rubble': {
        pb.ellipse(8.5, Y(23), 7, 3.2, (x, y) => (x + y) % 3 ? '#3a3430' : '#2a2622');
        pb.line(2, Y(18), 12, Y(24), '#2e2218'); pb.line(3, Y(18), 13, Y(24), '#3e2e20');
        pb.line(14, Y(17), 6, Y(24), '#2e2218'); pb.line(15, Y(17), 7, Y(24), '#4a3826');
        for (const [x, y, o] of [[6, 22, 0], [10, 23, 1], [12, 21, 2]]) pb.set(x, Y(y), glow((f + o) % 3 ? '#ff7a30' : '#c84a20'));
        break;
      }
    }
    if (v.lvl > 1 && type !== 'cabin' && type !== 'lookout' && type !== 'garrison') pennant(pb, 15, Y(type === 'farm' ? 10 : 6), '#e0b040', f);
    pb.outline(B_OUT, c => c[0] === '*' || c.length > 7);
    return { pb, ax: 9, ay: Y(26) };
  });
}

/* ============================================================
   FIRE — drawn pixel by pixel from a moving noise field: each frame a different blaze.
   ============================================================ */
function vnoise(x, y) {
  const h = (a, b) => { let n = Math.imul(a, 374761393) + Math.imul(b, 668265263); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
function flame(pb, cx, base, hgt, wid, frame, seed) {
  for (let y = Math.floor(base - hgt - 2); y <= base; y++) for (let x = Math.floor(cx - wid - 2); x <= Math.ceil(cx + wid + 2); x++) {
    const up = (base - y) / hgt;                        // 0 at the coals, 1 at the tip
    if (up < 0 || up > 1.15) continue;
    const half = wid * (1 - up * up * 0.85) * (up < 0.15 ? 0.7 + up * 2 : 1);
    const edge = 1 - Math.abs(x + 0.5 - cx) / Math.max(0.5, half);
    const n = vnoise(x * 0.55 + seed, y * 0.45 + frame * 1.7 + seed) - 0.5;
    const v = edge * (1 - up * 0.7) + n * 0.55 - up * 0.15;
    if (v > 0.62) pb.set(x, y, glow('#fff3c4'));
    else if (v > 0.42) pb.set(x, y, glow('#ffd050'));
    else if (v > 0.24) pb.set(x, y, glow('#ff8a28'));
    else if (v > 0.1) pb.set(x, y, glow('#d8401c'));
  }
}
function hearthSprite(power, frame, lit) {
  return spr(`hearth${power}.${frame}.${lit ? 1 : 0}`, () => {
    const pb = new PB(30, 34), cx = 15, base = 28;
    const log = ramp('#5a3e26');
    pb.line(7, base + 2, 22, base - 1, log.d); pb.line(7, base + 1, 22, base - 2, log.b); pb.line(8, base, 21, base - 3, log.l);
    pb.line(8, base - 2, 23, base + 1, log.d); pb.line(8, base - 3, 23, base, log.b);
    for (const [x, y] of [[7, base + 1], [23, base]]) { pb.set(x, y, '#c8a068'); pb.set(x, y - 1, '#a07848'); }
    if (lit) {
      pb.ellipse(cx, base, 6, 1.8, (x, y) => glow((x + y + frame) % 3 ? '#ff6a20' : '#ffb040'));
      flame(pb, cx, base, [8, 12, 16][power], [4, 5.4, 6.8][power], frame, 3.3);
    } else {
      pb.ellipse(cx, base, 6, 1.8, (x, y) => (x + y) % 2 ? '#4a4644' : '#5a5654');
      if (frame % 4 === 0) pb.set(cx + 1, base - 1, glow('#8a3a18'));          // one stubborn coal
    }
    return { pb, ax: cx, ay: base + 2 };
  });
}
function hearthRing(count) {
  return spr('ring' + count, () => {
    const pb = new PB(40, 22), cx = 20, cy = 11, st = ramp('#6a6662');
    const rx = 12 + Math.min(6, (count - 8) * 0.8), ry = rx * 0.5;
    for (let i = 0; i < count; i++) {
      const a = i / count * Math.PI * 2, x = cx + Math.cos(a) * rx, y = cy + Math.sin(a) * ry;
      pb.ball(x, y, 2, 1.4, [st.d2, st.d, st.b, st.l]);
    }
    pb.outline(st.o);
    return { pb, ax: cx, ay: cy };
  });
}
function brazierSprite(power, frame, eternal) {
  return spr(`brazier${power}.${frame}.${eternal ? 1 : 0}`, () => {
    const pb = new PB(16, 26), cx = 8, base = 24, iron = ramp('#4a4440');
    if (eternal) { const st = ramp('#5a5652'); for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; pb.ball(cx + Math.cos(a) * 6, base - 1 + Math.sin(a) * 1.8, 1.4, 1, [st.d, st.b, st.l]); } }
    pb.line(cx, base - 10, cx - 4, base, iron.d); pb.line(cx, base - 10, cx + 4, base, iron.d); pb.line(cx, base - 10, cx, base + 1, iron.b);
    pb.ellipse(cx, base - 11, 5, 3, (x, y, u, v) => v > -0.2 ? (u < -0.3 ? iron.l : u > 0.4 ? iron.d2 : iron.b) : null);
    pb.outline(iron.o);
    if (power >= 0) {
      pb.rect(cx - 4, base - 12, 9, 1, glow('#ffb850'));
      flame(pb, cx, base - 12, [4, 6, 8][power], [2.4, 3, 3.6][power], frame, 7.1 + cx);
    } else pb.rect(cx - 3, base - 12, 7, 1, '#4a4644');
    return { pb, ax: cx, ay: base };
  });
}
/* the logs round the fire: where everyone sits */
function benchLog(dir) {
  return spr('benchlog' + dir, () => {
    const pb = new PB(14, 10), w = ramp('#5e4028');
    const [dx, dy] = [[1, 0], [1, 0.5], [0.5, 1], [0, 1]][dir], len = dir === 3 ? 3 : 4.5;    // seen end-on it looks shorter
    for (let t = -len; t <= len; t += 0.5) { const x = 7 + dx * t, y = 5 + dy * t; pb.set(x, y, w.b); pb.set(x - (dy ? 1 : 0), y - (dy ? 0 : 1), w.l); pb.set(x + (dy ? 1 : 0), y + (dy ? 0 : 1), w.d); }
    // the cut end facing us: a pale round with a ring in it, so it reads as a log lying down
    const ex = Math.round(7 + dx * len), ey = Math.round(5 + dy * len);
    pb.rect(ex - (dy ? 1 : 0), ey, dy ? 3 : 1, dy ? 2 : 1, '#c8a068'); if (dy) pb.set(ex, ey, '#a07848');
    pb.set(Math.round(7 - dx * len), Math.round(5 - dy * len), '#a07848');
    pb.outline(w.o);
    return { pb, ax: 7, ay: 6 };
  });
}

/* ============================================================
   COURTYARD PROPS — the furniture of a lived-in place
   ============================================================ */
function propSprite(kind, frame, night, winter) {
  return spr(`prop${kind}.${frame}.${night ? 1 : 0}.${winter ? 1 : 0}`, () => {
    const pb = new PB(16, 14), cx = 8, by = 12;
    const wood = ramp('#7a5634'), tones = r => [r.d, r.b, r.l];
    switch (kind) {
      case 'crates': { const c = ramp('#8a6a42'); pb.rect(3, 6, 6, 6, c.b); pb.rect(3, 6, 6, 1, c.l); pb.line(3, 6, 8, 11, c.d); pb.rect(9, 8, 5, 4, c.b); pb.rect(9, 8, 5, 1, c.l); pb.rect(13, 8, 1, 4, c.d); break; }
      case 'barrels': for (const x of [5, 10]) { const b = ramp('#7a5434'); pb.rect(x - 2, 6, 5, 6, b.b); pb.rect(x - 2, 6, 1, 6, b.l); pb.rect(x + 2, 6, 1, 6, b.d); pb.rect(x - 2, 7, 5, 1, '#3e3a36'); pb.rect(x - 2, 10, 5, 1, '#3e3a36'); pb.ellipse(x + 0.5, 6, 2.5, 1, b.l); } break;
      case 'woodpile': { const l = ramp('#7a5634'); for (const [x, y] of [[4, 10], [7, 10], [10, 10], [5.5, 7.5], [8.5, 7.5], [7, 5]]) { pb.disc(x, y, 1.5, l.d); pb.set(x, y - 0.5, '#c8a068'); } break; }
      case 'block': pb.rect(5, 8, 6, 4, wood.b); pb.ellipse(8, 8, 3, 1.2, '#b08a5a'); pb.line(9, 7, 12, 3, '#8a7a5a'); pb.rect(8, 6, 2, 1, IRON); break;
      case 'hay': { const h = ramp('#c8a848'); pb.ball(8, 8, 5, 3.6, tones(h)); for (let x = 4; x <= 12; x += 2) pb.set(x, 8, h.d); break; }
      case 'cart': pb.rect(2, 5, 9, 4, wood.b); pb.rect(2, 5, 9, 1, wood.l); pb.line(11, 7, 15, 9, wood.d); pb.disc(5, 10, 2, '#3a2e24'); pb.set(5, 10, wood.l); break;
      case 'rack': pb.line(3, 12, 3, 3, wood.d); pb.line(13, 12, 13, 3, wood.d); pb.line(3, 3, 13, 3, wood.b); for (let k = 0; k < 4; k++) { pb.rect(5 + k * 2, 4, 1, 4 + (k % 2), '#9ab0bc'); pb.set(5 + k * 2, 4, '#c8d8e0'); } break;
      case 'laundry': {
        pb.line(2, 12, 2, 2, wood.d); pb.line(14, 12, 14, 2, wood.d); pb.line(2, 3, 14, 3, '#c8c0b0');
        const cl = ['#b85a4a', '#d8d0c0', '#5a7a9a'];
        cl.forEach((c, k) => { const r = ramp(c), x = 4 + k * 3 + (frame && k !== 1 ? 1 : 0); pb.rect(x, 4, 2, 3 + (k % 2), r.b); pb.set(x, 4, r.l); });
        break;
      }
      case 'flowers': { const g = ramp('#4a6a34'); pb.ellipse(8, 10, 5, 2.4, g.b); if (!winter) for (const [x, y, c] of [[5, 9, '#e0c050'], [8, 8, '#d86a7a'], [11, 9, '#e8e0f0'], [7, 10, '#a888d8'], [10, 10, '#e0c050']]) { pb.set(x, y, c); pb.set(x, y - 1, mixHex(c, '#ffffff', 0.35)); } break; }
      case 'bench': pb.rect(2, 8, 12, 2, wood.b); pb.rect(2, 8, 12, 1, wood.l); pb.rect(3, 10, 1, 2, wood.d); pb.rect(12, 10, 1, 2, wood.d); break;
      case 'hide': pb.line(3, 12, 3, 2, wood.d); pb.line(13, 12, 13, 2, wood.d); pb.line(3, 2, 13, 2, wood.d); pb.line(3, 11, 13, 11, wood.d); { const h = ramp('#a08060'); pb.ball(8, 6.5, 4, 3.6, tones(h)); } break;
      case 'stones': { const s = ramp('#7a7e84'); pb.rect(2, 8, 5, 4, s.b); pb.rect(2, 8, 5, 1, s.l); pb.rect(8, 9, 5, 3, s.b); pb.rect(8, 9, 5, 1, s.l); pb.rect(5, 5, 5, 3, s.b); pb.rect(5, 5, 5, 1, s.l2); break; }
      case 'baskets': { const b = ramp('#9a7a48'); pb.rect(4, 8, 8, 4, b.b); for (let x = 4; x < 12; x += 2) pb.set(x, 9, b.d); pb.ellipse(8, 8, 4, 1.4, winter ? '#6a5a40' : '#a83a4a'); break; }
      case 'lantern': {
        pb.line(7, 12, 7, 2, '#3a3430'); pb.line(7, 2, 10, 2, '#3a3430');
        pb.rect(9, 3, 3, 3, '#3a3430');
        if (night) { pb.set(10, 4, glow(frame ? '#ffe090' : '#ffc860')); pb.set(10, 5, glow('#ffb050')); } else pb.set(10, 4, '#8a8070');
        break;
      }
    }
    pb.outline('#1e1610', c => c[0] === '*');
    return { pb, ax: cx, ay: by };
  });
}

/* ---------- what the fire becomes: the Hall, the Keep, the Temple ---------- */
function formSprite(id, tier) {
  return spr(`form${id}.${tier}`, () => {
    const pb = new PB(46, 40), cx = 23, base = 36, big = tier > 1;
    if (id === 'hall') {                                 // a long roof on posts, open to the fire
      const w = ramp('#6a4a2c');
      for (const x of [9, 37]) { pb.line(x, base, x, base - 18, w.b); pb.line(x + 1, base, x + 1, base - 18, w.d); }
      gable(pb, 4, 42, base - (big ? 32 : 28), base - 18, big ? '#8a5a3a' : '#9a7a44', big ? 'shingle' : 'thatch');
      if (big) { pennant(pb, 5, base - 26, '#c8a040', 0); pennant(pb, 39, base - 26, '#c8a040', 0); }
    } else if (id === 'keep') {                          // stone raised around the flame
      for (const x0 of [3, 35]) {
        stoneWall(pb, x0, x0 + 7, base - (big ? 22 : 15), base, '#7a7a80');
        for (let x = x0; x <= x0 + 7; x += 3) pb.rect(x, base - (big ? 24 : 17), 2, 2, '#8a8a90');
        pb.rect(x0 + 3, base - (big ? 16 : 10), 1, 3, '#16141a');
      }
      if (big) pennant(pb, 6, base - 31, '#a83a3a', 0);
    } else {                                             // an arch of worship over the fire
      const s = ramp(big ? '#c8a050' : '#8c8478');
      for (const x of [6, 38]) for (let y = base - 18; y <= base; y++) { pb.set(x, y, s.l); pb.set(x + 1, y, s.b); pb.set(x + 2, y, s.d); }
      for (let a = 0; a <= Math.PI; a += 0.02) { const x = cx + Math.cos(a) * 16.5, y = base - 18 - Math.sin(a) * 12; pb.set(x, y, s.l); pb.set(x, y + 1, s.b); pb.set(x, y + 2, s.d); }
      if (big) for (const x of [7, 39]) pb.set(x, base - 20, glow('#ffe090'));
    }
    pb.outline(B_OUT, c => c[0] === '*' || c.length > 7);
    return { pb, ax: cx, ay: base };
  });
}
