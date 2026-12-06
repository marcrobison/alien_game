// Procedural PBR texture sets (albedo + normal + roughness [+ metalness, emissive]).
// Everything is generated on canvases at load: no image assets.
import * as THREE from 'three';

// ------------------------------------------------------------------ noise
function rng(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
// Tileable fractal value noise in [0,1]
export function fbm(size, period, oct = 5, seed = 1, gain = 0.5) {
  const out = new Float32Array(size * size);
  const R = rng(seed);
  let amp = 1, tot = 0;
  for (let o = 0; o < oct; o++) {
    const p = period << o;
    const g = new Float32Array(p * p);
    for (let i = 0; i < g.length; i++) g[i] = R();
    const sc = p / size;
    for (let y = 0; y < size; y++) {
      const fy = y * sc, yi = Math.floor(fy), yf = fy - yi, v = yf * yf * (3 - 2 * yf);
      const y0 = (yi % p) * p, y1 = ((yi + 1) % p) * p;
      for (let x = 0; x < size; x++) {
        const fx = x * sc, xi = Math.floor(fx), xf = fx - xi, u = xf * xf * (3 - 2 * xf);
        const x0 = xi % p, x1 = (xi + 1) % p;
        const a = g[y0 + x0], b = g[y0 + x1], c = g[y1 + x0], d = g[y1 + x1];
        const top = a + (b - a) * u, bot = c + (d - c) * u;
        out[y * size + x] += amp * (top + (bot - top) * v);
      }
    }
    tot += amp; amp *= gain;
  }
  for (let i = 0; i < out.length; i++) out[i] /= tot;
  return out;
}

// ------------------------------------------------------------------ canvas helpers
function canvas(size, h = size) {
  const c = document.createElement('canvas');
  c.width = size; c.height = h;
  return c;
}
const ctx = (c) => c.getContext('2d', { willReadFrequently: true });

function tex(c, srgb, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

// Convert a grayscale height canvas to a tangent-space normal map (wraps at edges).
export function normalFromHeight(hc, strength = 2) {
  const w = hc.width, h = hc.height;
  const src = ctx(hc).getImageData(0, 0, w, h).data;
  const out = canvas(w, h), og = ctx(out), od = og.createImageData(w, h);
  const H = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (H(x + 1, y - 1) + 2 * H(x + 1, y) + H(x + 1, y + 1)) - (H(x - 1, y - 1) + 2 * H(x - 1, y) + H(x - 1, y + 1));
    const dy = (H(x - 1, y + 1) + 2 * H(x, y + 1) + H(x + 1, y + 1)) - (H(x - 1, y - 1) + 2 * H(x, y - 1) + H(x + 1, y - 1));
    let nx = -dx * strength, ny = dy * strength, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const k = (y * w + x) * 4;
    od.data[k] = (nx * 0.5 + 0.5) * 255; od.data[k + 1] = (ny * 0.5 + 0.5) * 255; od.data[k + 2] = (nz * 0.5 + 0.5) * 255; od.data[k + 3] = 255;
  }
  og.putImageData(od, 0, 0);
  return out;
}

// Add per-pixel noise to a canvas (grayscale or tinted), mul in [-amt, amt]
function grain(c, field, amt, mode = 'add') {
  const g = ctx(c), d = g.getImageData(0, 0, c.width, c.height);
  const n = c.width;
  for (let i = 0, p = 0; i < d.data.length; i += 4, p++) {
    const f = field[p % field.length] * 2 - 1;
    const m = mode === 'mul' ? 1 + f * amt : 0;
    for (let k = 0; k < 3; k++) d.data[i + k] = mode === 'mul' ? d.data[i + k] * m : d.data[i + k] + f * amt * 255;
  }
  g.putImageData(d, 0, 0);
}
function speckle(g, size, n, colors, rMin, rMax, alpha = 1) {
  for (let i = 0; i < n; i++) {
    g.globalAlpha = alpha * (0.4 + Math.random() * 0.6);
    g.fillStyle = colors[(Math.random() * colors.length) | 0];
    const r = rMin + Math.random() * (rMax - rMin);
    g.beginPath(); g.arc(Math.random() * size, Math.random() * size, r, 0, 6.283); g.fill();
  }
  g.globalAlpha = 1;
}
function crackPath(gs, size, x, y, len, w) {
  let a = Math.random() * 6.28;
  for (const g of gs) { g.beginPath(); g.moveTo(x, y); }
  const pts = [[x, y]];
  for (let k = 0; k < len; k++) {
    a += (Math.random() - 0.5) * 0.9;
    x += Math.cos(a) * 6; y += Math.sin(a) * 6;
    pts.push([x, y]);
  }
  for (const g of gs) {
    g.lineWidth = w; g.lineCap = 'round';
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts) g.lineTo(p[0], p[1]);
    g.stroke();
  }
}
function wrapDraw(size, fn) { for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) fn(ox, oy); }

// ------------------------------------------------------------------ ASPHALT (20 m tile)
export function asphaltSet(size = 1024) {
  const col = canvas(size), hgt = canvas(size), rgh = canvas(size);
  const cg = ctx(col), hg = ctx(hgt), rg = ctx(rgh);
  const big = fbm(size, 4, 5, 11), fine = fbm(size, 64, 3, 12);
  const cd = cg.createImageData(size, size), hd = hg.createImageData(size, size), rd = rg.createImageData(size, size);
  const wet = fbm(size, 3, 4, 13);
  for (let i = 0; i < size * size; i++) {
    const b = big[i], f = fine[i];
    const puddle = Math.max(0, Math.min(1, (wet[i] - 0.62) * 9));
    const base = 40 + b * 22 + f * 14 - puddle * 12;
    cd.data[i * 4] = base; cd.data[i * 4 + 1] = base + 1; cd.data[i * 4 + 2] = base + 4; cd.data[i * 4 + 3] = 255;
    hd.data[i * 4] = hd.data[i * 4 + 1] = hd.data[i * 4 + 2] = 120 + f * 110 - puddle * 60; hd.data[i * 4 + 3] = 255;
    const r = (0.78 + f * 0.2 - b * 0.1) * (1 - puddle * 0.9);
    rd.data[i * 4] = rd.data[i * 4 + 1] = rd.data[i * 4 + 2] = Math.max(0.06, r) * 255; rd.data[i * 4 + 3] = 255;
  }
  cg.putImageData(cd, 0, 0); hg.putImageData(hd, 0, 0); rg.putImageData(rd, 0, 0);
  // aggregate stones
  speckle(cg, size, 9000, ['#5a5a5e', '#6d6b68', '#2a2a2c', '#77746e'], 0.6, 1.8, 0.7);
  speckle(hg, size, 9000, ['#ffffff', '#dddddd'], 0.6, 1.4, 0.2);
  // repair patches
  for (let k = 0; k < 5; k++) {
    const x = Math.random() * size, y = Math.random() * size, w = 60 + Math.random() * 200, h = 40 + Math.random() * 120;
    wrapDraw(size, (ox, oy) => {
      cg.fillStyle = 'rgba(20,20,22,0.18)'; cg.fillRect(x + ox, y + oy, w, h);
      cg.strokeStyle = 'rgba(10,10,10,0.25)'; cg.lineWidth = 1.5; cg.strokeRect(x + ox, y + oy, w, h);
      rg.fillStyle = 'rgba(160,160,160,0.5)'; rg.fillRect(x + ox, y + oy, w, h);
      hg.strokeStyle = 'rgba(60,60,60,0.5)'; hg.lineWidth = 2; hg.strokeRect(x + ox, y + oy, w, h);
    });
  }
  // cracks (sealed with tar: dark & glossy)
  for (let k = 0; k < 9; k++) {
    const x = Math.random() * size, y = Math.random() * size;
    cg.strokeStyle = 'rgba(14,14,16,0.55)'; hg.strokeStyle = 'rgba(0,0,0,0.7)'; rg.strokeStyle = 'rgba(90,90,90,0.7)';
    crackPath([cg, hg, rg], size, x, y, 10 + Math.random() * 25, 0.8 + Math.random() * 1.0);
  }
  // oil stains
  for (let k = 0; k < 10; k++) {
    const x = Math.random() * size, y = Math.random() * size, r = 10 + Math.random() * 40;
    const gr = cg.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(5,5,8,0.55)'); gr.addColorStop(1, 'rgba(5,5,8,0)');
    cg.fillStyle = gr; cg.fillRect(x - r, y - r, r * 2, r * 2);
    const rr = rg.createRadialGradient(x, y, 0, x, y, r);
    rr.addColorStop(0, 'rgba(60,60,60,0.8)'); rr.addColorStop(1, 'rgba(60,60,60,0)');
    rg.fillStyle = rr; rg.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // standing water is flat: flatten the height field inside puddles
  {
    const hdat = hg.getImageData(0, 0, size, size);
    for (let i = 0; i < size * size; i++) {
      const pd = Math.max(0, Math.min(1, (wet[i] - 0.6) * 7));
      if (pd > 0) { const v = hdat.data[i * 4]; const f = v + (110 - v) * pd; hdat.data[i * 4] = hdat.data[i * 4 + 1] = hdat.data[i * 4 + 2] = f; }
    }
    hg.putImageData(hdat, 0, 0);
  }
  return { map: tex(col, true), normalMap: tex(normalFromHeight(hgt, 3.5), false), roughnessMap: tex(rgh, false) };
}

// ------------------------------------------------------------------ SIDEWALK (4 m tile, 2 m slabs)
export function sidewalkSet(size = 512) {
  const col = canvas(size), hgt = canvas(size), rgh = canvas(size);
  const cg = ctx(col), hg = ctx(hgt), rg = ctx(rgh);
  const n = fbm(size, 4, 5, 21), f = fbm(size, 64, 2, 22);
  const cd = cg.createImageData(size, size), hd = hg.createImageData(size, size), rd = rg.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = 138 + n[i] * 40 + f[i] * 18;
    cd.data[i * 4] = v; cd.data[i * 4 + 1] = v - 2; cd.data[i * 4 + 2] = v - 6; cd.data[i * 4 + 3] = 255;
    hd.data[i * 4] = hd.data[i * 4 + 1] = hd.data[i * 4 + 2] = 180 + f[i] * 60; hd.data[i * 4 + 3] = 255;
    rd.data[i * 4] = rd.data[i * 4 + 1] = rd.data[i * 4 + 2] = (0.7 + n[i] * 0.25) * 255; rd.data[i * 4 + 3] = 255;
  }
  cg.putImageData(cd, 0, 0); hg.putImageData(hd, 0, 0); rg.putImageData(rd, 0, 0);
  // slab joints
  const half = size / 2;
  for (const g of [cg, hg]) {
    g.strokeStyle = g === cg ? 'rgba(60,58,55,0.8)' : 'rgba(30,30,30,1)';
    g.lineWidth = 4;
    for (const p of [0, half, size]) { g.beginPath(); g.moveTo(p, 0); g.lineTo(p, size); g.stroke(); g.beginPath(); g.moveTo(0, p); g.lineTo(size, p); g.stroke(); }
  }
  // gum spots & stains
  speckle(cg, size, 120, ['#5e5a55', '#3e3c3a', '#77736d'], 1.5, 4, 0.6);
  for (let k = 0; k < 6; k++) {
    const x = Math.random() * size, y = Math.random() * size, r = 20 + Math.random() * 60;
    const gr = cg.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(60,55,45,0.25)'); gr.addColorStop(1, 'rgba(60,55,45,0)');
    cg.fillStyle = gr; cg.fillRect(x - r, y - r, r * 2, r * 2);
  }
  for (let k = 0; k < 4; k++) {
    cg.strokeStyle = 'rgba(50,48,45,0.7)'; hg.strokeStyle = 'rgba(0,0,0,0.8)';
    crackPath([cg, hg], size, Math.random() * size, Math.random() * size, 8 + Math.random() * 12, 1.2);
  }
  return { map: tex(col, true), normalMap: tex(normalFromHeight(hgt, 3), false), roughnessMap: tex(rgh, false) };
}

// ------------------------------------------------------------------ GRASS (6 m tile)
export function grassSet(size = 512) {
  const col = canvas(size), hgt = canvas(size);
  const cg = ctx(col), hg = ctx(hgt);
  const n = fbm(size, 4, 5, 31);
  const cd = cg.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = n[i];
    cd.data[i * 4] = 42 + v * 30; cd.data[i * 4 + 1] = 62 + v * 40; cd.data[i * 4 + 2] = 24 + v * 14; cd.data[i * 4 + 3] = 255;
  }
  cg.putImageData(cd, 0, 0);
  hg.fillStyle = '#404040'; hg.fillRect(0, 0, size, size);
  for (let i = 0; i < 26000; i++) {
    const x = Math.random() * size, y = Math.random() * size, l = 3 + Math.random() * 7, a = -Math.PI / 2 + (Math.random() - 0.5) * 1.2;
    const h = 0.24 + Math.random() * 0.12, s = 0.35 + Math.random() * 0.25, L = 0.18 + Math.random() * 0.22;
    cg.strokeStyle = `hsl(${h * 360},${s * 100}%,${L * 100}%)`;
    cg.lineWidth = 1 + Math.random();
    cg.beginPath(); cg.moveTo(x, y); cg.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); cg.stroke();
    hg.strokeStyle = `rgba(255,255,255,${0.3 + Math.random() * 0.5})`;
    hg.lineWidth = 1;
    hg.beginPath(); hg.moveTo(x, y); hg.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); hg.stroke();
  }
  // dirt patches
  for (let k = 0; k < 8; k++) {
    const x = Math.random() * size, y = Math.random() * size, r = 15 + Math.random() * 40;
    const gr = cg.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(80,62,40,0.5)'); gr.addColorStop(1, 'rgba(80,62,40,0)');
    cg.fillStyle = gr; cg.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return { map: tex(col, true), normalMap: tex(normalFromHeight(hgt, 2.5), false) };
}

// ------------------------------------------------------------------ FACADES (16 m tile, 4 m bays)
// styles: brick | concrete | glass | stone
export function facadeSet(style, seed = 1, size = 1024) {
  const col = canvas(size), hgt = canvas(size), rgh = canvas(size), met = canvas(size), emi = canvas(size);
  const cg = ctx(col), hg = ctx(hgt), rg = ctx(rgh), mg = ctx(met), eg = ctx(emi);
  const R = rng(seed * 7 + 3);
  const ppm = size / 16; // px per metre
  const n = fbm(size, 4, 5, seed * 13 + 1), fine = fbm(size, 128, 2, seed * 13 + 2);
  const palettes = {
    brick: { wall: [118, 62, 46], var: 26, rough: 0.85 },
    concrete: { wall: [150, 146, 138], var: 22, rough: 0.8 },
    glass: { wall: [60, 66, 74], var: 10, rough: 0.35 },
    stone: { wall: [176, 160, 132], var: 22, rough: 0.75 },
  };
  const P = palettes[style];
  const tint = [R() * 14 - 7, R() * 10 - 5, R() * 10 - 5];
  // base wall
  const cd = cg.createImageData(size, size), hd = hg.createImageData(size, size), rd = rg.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = (n[i] - 0.5) * P.var + (fine[i] - 0.5) * 10;
    cd.data[i * 4] = P.wall[0] + v + tint[0]; cd.data[i * 4 + 1] = P.wall[1] + v + tint[1]; cd.data[i * 4 + 2] = P.wall[2] + v + tint[2]; cd.data[i * 4 + 3] = 255;
    hd.data[i * 4] = hd.data[i * 4 + 1] = hd.data[i * 4 + 2] = 150 + fine[i] * 40; hd.data[i * 4 + 3] = 255;
    rd.data[i * 4] = rd.data[i * 4 + 1] = rd.data[i * 4 + 2] = (P.rough + (fine[i] - 0.5) * 0.15) * 255; rd.data[i * 4 + 3] = 255;
  }
  cg.putImageData(cd, 0, 0); hg.putImageData(hd, 0, 0); rg.putImageData(rd, 0, 0);
  mg.fillStyle = '#000'; mg.fillRect(0, 0, size, size);
  eg.fillStyle = '#000'; eg.fillRect(0, 0, size, size);

  // masonry pattern
  if (style === 'brick') {
    const bw = 0.24 * ppm, bh = 0.075 * ppm;
    for (let row = 0, y = 0; y < size; row++, y += bh) {
      const off = row % 2 ? bw / 2 : 0;
      for (let x = -bw; x < size; x += bw) {
        const s = (R() - 0.5) * 34;
        cg.fillStyle = `rgba(${P.wall[0] + s + 10},${P.wall[1] + s * 0.6},${P.wall[2] + s * 0.5},0.55)`;
        cg.fillRect(x + off + 1, y + 1, bw - 2, bh - 2);
      }
      cg.fillStyle = 'rgba(170,160,150,0.55)'; cg.fillRect(0, y, size, 1.2);
      hg.fillStyle = 'rgba(40,40,40,0.9)'; hg.fillRect(0, y, size, 1.4);
      for (let x = -bw; x < size; x += bw) { cg.fillRect(x + off, y, 1.2, bh); hg.fillRect(x + off, y, 1.4, bh); }
    }
  } else if (style === 'stone') {
    const bw = 1.0 * ppm, bh = 0.5 * ppm;
    hg.fillStyle = 'rgba(40,40,40,1)';
    for (let row = 0, y = 0; y < size; row++, y += bh) {
      const off = row % 2 ? bw / 2 : 0;
      hg.fillRect(0, y, size, 3);
      for (let x = -bw; x < size; x += bw) {
        hg.fillRect(x + off, y, 3, bh);
        const s = (R() - 0.5) * 18;
        cg.fillStyle = `rgba(${P.wall[0] + s},${P.wall[1] + s},${P.wall[2] + s},0.35)`;
        cg.fillRect(x + off + 2, y + 2, bw - 4, bh - 4);
      }
      cg.fillStyle = 'rgba(90,80,65,0.6)'; cg.fillRect(0, y, size, 2);
    }
  } else if (style === 'concrete') {
    hg.fillStyle = 'rgba(50,50,50,1)'; cg.fillStyle = 'rgba(90,88,84,0.6)';
    for (let p = 0; p < size; p += 2 * ppm) { hg.fillRect(p, 0, 3, size); hg.fillRect(0, p, size, 3); cg.fillRect(p, 0, 2, size); cg.fillRect(0, p, size, 2); }
    // form-tie holes
    for (let y = ppm; y < size; y += 2 * ppm) for (let x = ppm / 2; x < size; x += ppm) { cg.fillStyle = 'rgba(70,68,64,0.8)'; cg.beginPath(); cg.arc(x, y, 3, 0, 6.28); cg.fill(); }
  }

  // floors & windows: 4 bays x 4 floors (each 4 m)
  const bay = 4 * ppm;
  const lit = [];
  for (let fy = 0; fy < 4; fy++) for (let fx = 0; fx < 4; fx++) lit.push(R() < (style === 'glass' ? 0.12 : 0.3));
  for (let fy = 0; fy < 4; fy++) {
    const top = fy * bay;
    if (style === 'glass') {
      // spandrel band
      cg.fillStyle = 'rgba(34,38,44,1)'; cg.fillRect(0, top + bay - 0.9 * ppm, size, 0.9 * ppm);
      rg.fillStyle = 'rgba(80,80,80,1)'; rg.fillRect(0, top + bay - 0.9 * ppm, size, 0.9 * ppm);
    } else {
      // floor cornice band
      cg.fillStyle = 'rgba(0,0,0,0.12)'; cg.fillRect(0, top + bay - 0.18 * ppm, size, 0.18 * ppm);
      hg.fillStyle = 'rgba(220,220,220,1)'; hg.fillRect(0, top + bay - 0.16 * ppm, size, 0.12 * ppm);
    }
    for (let fx = 0; fx < 4; fx++) {
      const left = fx * bay;
      const ww = style === 'glass' ? bay - 0.12 * ppm : 1.9 * ppm, wh = style === 'glass' ? bay - 0.95 * ppm : 2.3 * ppm;
      const wx = left + (bay - ww) / 2, wy = top + (style === 'glass' ? 0.04 * ppm : 0.75 * ppm);
      const L = lit[fy * 4 + fx];
      // reveal / frame
      const fr = 0.1 * ppm;
      cg.fillStyle = style === 'glass' ? '#2a2e33' : '#3b3a38'; cg.fillRect(wx - fr, wy - fr, ww + 2 * fr, wh + 2 * fr);
      hg.fillStyle = '#2a2a2a'; hg.fillRect(wx - fr, wy - fr, ww + 2 * fr, wh + 2 * fr);
      mg.fillStyle = '#b0b0b0'; mg.fillRect(wx - fr, wy - fr, ww + 2 * fr, wh + 2 * fr);
      rg.fillStyle = '#707070'; rg.fillRect(wx - fr, wy - fr, ww + 2 * fr, wh + 2 * fr);
      // glass: dark, glossy, metallic-ish so it mirrors the sky
      const gl = cg.createLinearGradient(wx, wy, wx + ww, wy + wh);
      const gs2 = style === 'glass';
      gl.addColorStop(0, L && !gs2 ? '#6a5a44' : '#1c2530'); gl.addColorStop(1, L && !gs2 ? '#3a3028' : '#0f151c');
      cg.fillStyle = gl; cg.fillRect(wx, wy, ww, wh);
      hg.fillStyle = '#000'; hg.fillRect(wx, wy, ww, wh);
      mg.fillStyle = L ? '#404040' : '#d8d8d8'; mg.fillRect(wx, wy, ww, wh);
      rg.fillStyle = '#0c0c0c'; rg.fillRect(wx, wy, ww, wh);
      // mullions
      cg.fillStyle = '#2b2b2c'; hg.fillStyle = '#505050'; rg.fillStyle = '#606060';
      const mx = wx + ww / 2 - 0.04 * ppm;
      for (const g of [cg, hg, rg]) { g.fillRect(mx, wy, 0.08 * ppm, wh); g.fillRect(wx, wy + wh * 0.68, ww, 0.07 * ppm); }
      // lit interior: warm gradient, blinds, ceiling light
      if (L) {
        const warm = R() < 0.8;
        const ig = eg.createLinearGradient(0, wy, 0, wy + wh);
        const gs = style === 'glass';
        ig.addColorStop(0, gs ? '#c8c0a8' : warm ? '#ffe2b0' : '#bcd8ff'); ig.addColorStop(1, gs ? '#4a4438' : warm ? '#a8743c' : '#5a7090');
        eg.fillStyle = ig; eg.fillRect(wx, wy, ww, wh);
        const blinds = R() * 0.6;
        eg.fillStyle = 'rgba(0,0,0,0.55)';
        for (let b = 0; b < wh * blinds; b += 5) eg.fillRect(wx, wy + b, ww, 2.5);
        // silhouettes of furniture
        eg.fillStyle = 'rgba(0,0,0,0.6)';
        eg.fillRect(wx + R() * ww * 0.6, wy + wh * 0.62, ww * 0.3, wh * 0.38);
        eg.fillStyle = 'rgba(0,0,0,1)';
        eg.fillRect(mx, wy, 0.08 * ppm, wh); eg.fillRect(wx, wy + wh * 0.68, ww, 0.07 * ppm);
        if (style !== 'glass') { cg.fillStyle = 'rgba(255,220,170,0.35)'; cg.fillRect(wx, wy, ww, wh); }
      } else if (style !== 'glass' && R() < 0.3) {
        // closed curtains
        cg.fillStyle = `rgba(${120 + R() * 80},${100 + R() * 60},${80 + R() * 50},0.55)`; cg.fillRect(wx, wy, ww, wh);
        rg.fillStyle = '#b0b0b0'; rg.fillRect(wx, wy, ww, wh);
        mg.fillStyle = '#202020'; mg.fillRect(wx, wy, ww, wh);
      }
      if (style !== 'glass') {
        // sill & lintel
        cg.fillStyle = style === 'brick' ? '#a29a8c' : '#b8b2a6';
        cg.fillRect(wx - 0.18 * ppm, wy + wh + fr, ww + 0.36 * ppm, 0.12 * ppm);
        cg.fillRect(wx - 0.12 * ppm, wy - fr - 0.18 * ppm, ww + 0.24 * ppm, 0.16 * ppm);
        hg.fillStyle = '#ffffff';
        hg.fillRect(wx - 0.18 * ppm, wy + wh + fr, ww + 0.36 * ppm, 0.12 * ppm);
        hg.fillRect(wx - 0.12 * ppm, wy - fr - 0.18 * ppm, ww + 0.24 * ppm, 0.16 * ppm);
        // rain streaks under the sill
        const sg = cg.createLinearGradient(0, wy + wh, 0, wy + wh + 1.6 * ppm);
        sg.addColorStop(0, 'rgba(20,18,15,0.35)'); sg.addColorStop(1, 'rgba(20,18,15,0)');
        cg.fillStyle = sg;
        for (let s = 0; s < 6; s++) cg.fillRect(wx + R() * ww, wy + wh + fr, 2 + R() * 4, 0.6 * ppm + R() * 1.2 * ppm);
        // AC unit in some windows
        if (R() < 0.12) {
          const ax = wx + ww * 0.55, ay = wy + wh * 0.72;
          cg.fillStyle = '#c9c7c0'; cg.fillRect(ax, ay, ww * 0.38, wh * 0.22);
          cg.fillStyle = '#8d8b85'; for (let s = 0; s < 6; s++) cg.fillRect(ax + 3, ay + 4 + s * 4, ww * 0.38 - 6, 1.5);
          hg.fillStyle = '#ffffff'; hg.fillRect(ax, ay, ww * 0.38, wh * 0.22);
          mg.fillStyle = '#000'; mg.fillRect(ax, ay, ww * 0.38, wh * 0.22);
          rg.fillStyle = '#909090'; rg.fillRect(ax, ay, ww * 0.38, wh * 0.22);
          eg.fillStyle = '#000'; eg.fillRect(ax, ay, ww * 0.38, wh * 0.22);
        }
      }
    }
  }
  // grime: darker toward the bottom of each tile + soot noise
  grain(col, n, 0.18, 'mul');
  return {
    map: tex(col, true), normalMap: tex(normalFromHeight(hgt, style === 'brick' ? 2.5 : 2), false),
    roughnessMap: tex(rgh, false), metalnessMap: tex(met, false), emissiveMap: tex(emi, true),
  };
}

// ------------------------------------------------------------------ STOREFRONT (8 m x 4.5 m)
const SHOPS = ['CAFE', 'DELI', 'BOOKS', 'PHARMACY', 'PIZZA', 'LAUNDRY', 'HARDWARE', 'NOODLES', 'FLOWERS', 'BAKERY', 'GROCERY', 'DINER'];
export function storefrontSet(seed = 1) {
  const W = 512, H = 288;
  const col = canvas(W, H), hgt = canvas(W, H), rgh = canvas(W, H), met = canvas(W, H), emi = canvas(W, H);
  const cg = ctx(col), hg = ctx(hgt), rg = ctx(rgh), mg = ctx(met), eg = ctx(emi);
  const R = rng(seed * 31 + 5);
  const ppm = W / 8;
  const hue = Math.floor(R() * 360);
  cg.fillStyle = `hsl(${hue},18%,22%)`; cg.fillRect(0, 0, W, H);
  hg.fillStyle = '#808080'; hg.fillRect(0, 0, W, H);
  rg.fillStyle = '#909090'; rg.fillRect(0, 0, W, H);
  mg.fillStyle = '#000'; mg.fillRect(0, 0, W, H);
  eg.fillStyle = '#000'; eg.fillRect(0, 0, W, H);
  // sign band
  const sy = 0.25 * ppm, sh = 0.75 * ppm;
  cg.fillStyle = `hsl(${hue},45%,30%)`; cg.fillRect(0.3 * ppm, sy, W - 0.6 * ppm, sh);
  hg.fillStyle = '#c0c0c0'; hg.fillRect(0.3 * ppm, sy, W - 0.6 * ppm, sh);
  const name = SHOPS[Math.floor(R() * SHOPS.length)];
  for (const g of [cg, eg]) {
    g.font = `bold ${Math.round(sh * 0.62)}px Georgia, serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = g === cg ? '#f3e6c8' : `hsl(${(hue + 40) % 360},90%,72%)`;
    g.fillText(name, W / 2, sy + sh / 2 + 2);
  }
  // display windows
  const wy = 1.3 * ppm, wh = H - wy - 0.35 * ppm;
  const panes = [[0.3, 3.1], [4.6, 3.1]];
  for (const [x0, w] of panes) {
    const x = x0 * ppm, ww = w * ppm;
    cg.fillStyle = '#1b1b1d'; cg.fillRect(x - 4, wy - 4, ww + 8, wh + 8);
    mg.fillStyle = '#c0c0c0'; mg.fillRect(x - 4, wy - 4, ww + 8, wh + 8);
    const ig = eg.createLinearGradient(0, wy, 0, wy + wh);
    ig.addColorStop(0, '#fff1d0'); ig.addColorStop(1, '#b07a40');
    eg.fillStyle = ig; eg.fillRect(x, wy, ww, wh);
    // shelves / goods
    for (let s = 0; s < 3; s++) {
      eg.fillStyle = 'rgba(0,0,0,0.5)'; eg.fillRect(x + 6, wy + wh * (0.35 + s * 0.22), ww - 12, 3);
      for (let k = 0; k < 9; k++) { eg.fillStyle = `hsla(${R() * 360},60%,45%,0.8)`; eg.fillRect(x + 8 + k * (ww - 16) / 9, wy + wh * (0.35 + s * 0.22) - 12, (ww - 16) / 12, 11); }
    }
    cg.fillStyle = 'rgba(40,36,30,0.85)'; cg.fillRect(x, wy, ww, wh);
    rg.fillStyle = '#080808'; rg.fillRect(x, wy, ww, wh);
    mg.fillStyle = '#909090'; mg.fillRect(x, wy, ww, wh);
    hg.fillStyle = '#303030'; hg.fillRect(x, wy, ww, wh);
  }
  // door
  const dx = 3.55 * ppm, dw = 0.9 * ppm;
  cg.fillStyle = '#141414'; cg.fillRect(dx, wy - 0.2 * ppm, dw, H - wy + 0.2 * ppm);
  eg.fillStyle = '#6a5030'; eg.fillRect(dx + 6, wy, dw - 12, H - wy - 10);
  hg.fillStyle = '#202020'; hg.fillRect(dx, wy - 0.2 * ppm, dw, H);
  // kickplate
  cg.fillStyle = '#2a2a2a'; cg.fillRect(0, H - 0.35 * ppm, W, 0.35 * ppm);
  return {
    map: tex(col, true), normalMap: tex(normalFromHeight(hgt, 2), false), roughnessMap: tex(rgh, false),
    metalnessMap: tex(met, false), emissiveMap: tex(emi, true), hue,
  };
}

// ------------------------------------------------------------------ small detail normal maps
export function detailNormal(kind, size = 256) {
  const hgt = canvas(size), hg = ctx(hgt);
  const d = hg.createImageData(size, size);
  let f;
  if (kind === 'skin') { const a = fbm(size, 32, 3, 41), b = fbm(size, 4, 3, 42); f = (i) => a[i] * 0.6 + b[i] * 0.4; }
  else if (kind === 'knit') { const a = fbm(size, 64, 2, 43); f = (i) => { const x = i % size, y = (i / size) | 0; return 0.5 + 0.25 * Math.sin(x * 0.8) * Math.sin(y * 0.4 + (x % 8 < 4 ? 1.5 : 0)) + a[i] * 0.25; }; }
  else if (kind === 'denim') { const a = fbm(size, 64, 2, 44); f = (i) => { const x = i % size, y = (i / size) | 0; return 0.5 + 0.3 * Math.sin((x + y) * 0.9) + a[i] * 0.3; }; }
  else if (kind === 'metal') { const a = fbm(size, 8, 4, 45), s = fbm(size, 128, 1, 46); f = (i) => a[i] * 0.3 + s[i] * 0.15 + 0.4; }
  else if (kind === 'carapace') { const a = fbm(size, 8, 4, 47); f = (i) => a[i]; }
  else if (kind === 'hair') { const a = fbm(size, 4, 3, 48), b = fbm(size, 64, 2, 49); f = (i) => { const x = i % size, y = (i / size) | 0; return 0.5 + 0.35 * Math.sin(x * 1.7 + a[i] * 30 + b[i] * 4) * (0.6 + 0.4 * Math.sin(y * 0.05 + x * 0.2)); }; }
  for (let i = 0; i < size * size; i++) { const v = f(i) * 255; d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v; d.data[i * 4 + 3] = 255; }
  hg.putImageData(d, 0, 0);
  if (kind === 'metal') {
    // panel lines + scratches
    hg.strokeStyle = 'rgba(0,0,0,1)'; hg.lineWidth = 2;
    for (const p of [size * 0.33, size * 0.71]) { hg.beginPath(); hg.moveTo(0, p); hg.lineTo(size, p); hg.stroke(); }
    hg.beginPath(); hg.moveTo(size * 0.5, 0); hg.lineTo(size * 0.5, size * 0.33); hg.stroke();
    hg.strokeStyle = 'rgba(255,255,255,0.5)'; hg.lineWidth = 0.7;
    for (let k = 0; k < 40; k++) { const x = Math.random() * size, y = Math.random() * size, a = Math.random() * 6.28, l = 5 + Math.random() * 30; hg.beginPath(); hg.moveTo(x, y); hg.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); hg.stroke(); }
  }
  const strength = { skin: 1.2, knit: 3, denim: 2.5, metal: 2, carapace: 1.5, hair: 2.5 }[kind];
  return tex(normalFromHeight(hgt, strength), false);
}

// Roughness map for worn metal (scratches shiny, grime rough)
export function wornRoughness(size = 256, base = 0.4) {
  const c = canvas(size), g = ctx(c);
  const n = fbm(size, 4, 5, 51);
  const d = g.createImageData(size, size);
  for (let i = 0; i < size * size; i++) { const v = (base + (n[i] - 0.5) * 0.4) * 255; d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v; d.data[i * 4 + 3] = 255; }
  g.putImageData(d, 0, 0);
  g.strokeStyle = 'rgba(30,30,30,0.8)'; g.lineWidth = 0.8;
  for (let k = 0; k < 60; k++) { const x = Math.random() * size, y = Math.random() * size, a = Math.random() * 6.28, l = 5 + Math.random() * 30; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); }
  return tex(c, false);
}

// ------------------------------------------------------------------ foliage cards (alpha-tested)
// Leaf cluster: many small leaves on transparent; returns {map}
export function leafCard(seed = 1, size = 256) {
  const c = canvas(size), g = c.getContext('2d');
  const R = rng(seed * 13 + 7);
  g.clearRect(0, 0, size, size);
  // twigs
  g.strokeStyle = '#3a2a1c'; g.lineWidth = 2;
  for (let k = 0; k < 5; k++) { g.beginPath(); g.moveTo(size / 2, size / 2); g.lineTo(R() * size, R() * size); g.stroke(); }
  for (let i = 0; i < 260; i++) {
    const a = R() * 6.283, r = Math.sqrt(R()) * size * 0.46;
    const x = size / 2 + Math.cos(a) * r, y = size / 2 + Math.sin(a) * r;
    const l = 9 + R() * 9, w = l * 0.45;
    const h = 85 + R() * 35, sat = 35 + R() * 25, lt = 18 + R() * 22 + (1 - r / (size * 0.46)) * 6;
    g.save(); g.translate(x, y); g.rotate(R() * 6.283);
    g.fillStyle = `hsl(${h},${sat}%,${lt}%)`;
    g.beginPath(); g.ellipse(0, 0, l, w, 0, 0, 6.283); g.fill();
    g.strokeStyle = `hsla(${h},${sat}%,${lt + 12}%,0.6)`; g.lineWidth = 0.8;
    g.beginPath(); g.moveTo(-l, 0); g.lineTo(l, 0); g.stroke();
    g.restore();
  }
  const t = tex(c, true, false);
  return t;
}
// Grass blades on transparent (for crossed-quad clumps). White-ish so instanceColor tints it.
export function grassCard(size = 256) {
  const c = canvas(size), g = c.getContext('2d');
  const R = rng(99);
  g.clearRect(0, 0, size, size);
  for (let i = 0; i < 70; i++) {
    const x = size * (0.08 + R() * 0.84), h = size * (0.45 + R() * 0.55), w = 2.5 + R() * 3.5, bend = (R() - 0.5) * size * 0.3;
    const grd = g.createLinearGradient(0, size, 0, size - h);
    const v = 150 + R() * 90;
    grd.addColorStop(0, `rgb(${v * 0.45},${v * 0.5},${v * 0.4})`); grd.addColorStop(1, `rgb(${v},${v},${v * 0.85})`);
    g.fillStyle = grd;
    g.beginPath(); g.moveTo(x - w, size); g.quadraticCurveTo(x + bend * 0.4, size - h * 0.6, x + bend, size - h); g.quadraticCurveTo(x + bend * 0.4 + w * 0.3, size - h * 0.6, x + w, size); g.closePath(); g.fill();
  }
  return tex(c, true, false);
}
// Bark: vertical fissures
export function barkSet(size = 256) {
  const n = fbm(size, 4, 5, 61), v = fbm(size, 16, 3, 62);
  const col = canvas(size), hgt = canvas(size);
  const cg = ctx(col), hg = ctx(hgt);
  const cd = cg.createImageData(size, size), hd = hg.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    const f = Math.abs(Math.sin((x / size) * 6.283 * 9 + v[(y >> 2) * size + x] * 6)) ;
    const h = Math.pow(f, 0.5) * 0.7 + n[i] * 0.3;
    const k = i * 4;
    const b = 40 + h * 55;
    cd.data[k] = b * 1.05; cd.data[k + 1] = b * 0.85; cd.data[k + 2] = b * 0.68; cd.data[k + 3] = 255;
    hd.data[k] = hd.data[k + 1] = hd.data[k + 2] = h * 255; hd.data[k + 3] = 255;
  }
  cg.putImageData(cd, 0, 0); hg.putImageData(hd, 0, 0);
  return { map: tex(col, true), normalMap: tex(normalFromHeight(hgt, 3), false) };
}
// Water ripples normal map
export function waterNormal(size = 256) {
  const a = fbm(size, 8, 4, 71), b = fbm(size, 16, 3, 72);
  const hgt = canvas(size), hg = ctx(hgt), d = hg.createImageData(size, size);
  for (let i = 0; i < size * size; i++) { const v = (a[i] * 0.6 + b[i] * 0.4) * 255; d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v; d.data[i * 4 + 3] = 255; }
  hg.putImageData(d, 0, 0);
  return tex(normalFromHeight(hgt, 2), false);
}

// Eyeball texture: sclera with veins, iris, pupil (equirect: front of a SphereGeometry is u=0.25)
export function eyeTexture(irisHue = 28) {
  const W = 256, H = 128, c = canvas(W, H), g = c.getContext('2d');
  g.fillStyle = '#f1ece6'; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(190,60,60,0.25)'; g.lineWidth = 0.7;
  for (let k = 0; k < 14; k++) { g.beginPath(); let x = Math.random() * W, y = Math.random() * H; g.moveTo(x, y); for (let s = 0; s < 6; s++) { x += (Math.random() - 0.5) * 16; y += (Math.random() - 0.5) * 8; g.lineTo(x, y); } g.stroke(); }
  const cx = W * 0.25, cy = H / 2, r = 27;
  const ig = g.createRadialGradient(cx, cy, 2, cx, cy, r);
  ig.addColorStop(0, `hsl(${irisHue},55%,38%)`); ig.addColorStop(0.7, `hsl(${irisHue},50%,26%)`); ig.addColorStop(1, `hsl(${irisHue},40%,12%)`);
  g.fillStyle = ig; g.beginPath(); g.ellipse(cx, cy, r, r, 0, 0, 6.283); g.fill();
  g.strokeStyle = `hsla(${irisHue + 10},60%,55%,0.35)`; g.lineWidth = 0.8;
  for (let k = 0; k < 40; k++) { const a = (k / 40) * 6.283; g.beginPath(); g.moveTo(cx + Math.cos(a) * 10, cy + Math.sin(a) * 7); g.lineTo(cx + Math.cos(a) * (r - 2), cy + Math.sin(a) * (r - 2)); g.stroke(); }
  g.fillStyle = '#050505'; g.beginPath(); g.arc(cx, cy, 10, 0, 6.283); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.9)'; g.beginPath(); g.arc(cx - 4, cy - 4, 2.2, 0, 6.283); g.fill();
  return tex(c, true, false);
}
