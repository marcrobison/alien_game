import * as THREE from 'three';

export const V3 = THREE.Vector3;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const rand = (a = 0, b = 1) => a + Math.random() * (b - a);
export const randInt = (a, b) => Math.floor(rand(a, b + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
export const approach = (v, t, d) => (v < t ? Math.min(v + d, t) : Math.max(v - d, t));

export function wrapAngle(a) {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}
export function turnToward(a, b, maxStep) {
  const d = wrapAngle(b - a);
  if (Math.abs(d) <= maxStep) return b;
  return a + Math.sign(d) * maxStep;
}
export const dirFromYaw = (yaw, out = new V3()) => out.set(Math.sin(yaw), 0, Math.cos(yaw));
export const yawFromDir = (d) => Math.atan2(d.x, d.z);
export const dist2D = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function randUnit(out = new V3()) {
  const u = rand(-1, 1), t = rand(0, Math.PI * 2), s = Math.sqrt(1 - u * u);
  return out.set(s * Math.cos(t), u, s * Math.sin(t));
}

// Distance from point p to segment ab.
const _ab = new V3(), _ap = new V3();
export function pointSegDist(p, a, b) {
  _ab.subVectors(b, a);
  _ap.subVectors(p, a);
  const t = clamp(_ap.dot(_ab) / Math.max(_ab.lengthSq(), 1e-6), 0, 1);
  return _ap.sub(_ab.multiplyScalar(t)).length();
}

export function canvasTex(w, h, draw, { srgb = true, repeat = false } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// ---------- The hourglass emblem (white glyph on near-black, tint with material colour) ----------
export function drawHourglass(ctx, cx, cy, r, fg, bg) {
  ctx.fillStyle = bg;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = fg; ctx.lineWidth = r * 0.12;
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.86, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = fg;
  const w = r * 0.52, h = r * 0.6;
  ctx.beginPath();
  ctx.moveTo(cx - w, cy - h); ctx.lineTo(cx + w, cy - h); ctx.lineTo(cx, cy); ctx.closePath();
  ctx.moveTo(cx - w, cy + h); ctx.lineTo(cx + w, cy + h); ctx.lineTo(cx, cy); ctx.closePath();
  ctx.fill();
}
let _emblemTex = null;
export function emblemTexture() {
  if (_emblemTex) return _emblemTex;
  _emblemTex = canvasTex(128, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    drawHourglass(g, 64, 64, 62, '#ffffff', '#0b0d0c');
  });
  return _emblemTex;
}

// ---------- Cooling-magma rock texture: dark plates, glowing cracks (tileable Voronoi) ----------
export function magmaTextures(size = 256, cells = 26) {
  const pts = [];
  for (let i = 0; i < cells; i++) pts.push([Math.random() * size, Math.random() * size, Math.random()]);
  const col = document.createElement('canvas'); col.width = col.height = size;
  const emi = document.createElement('canvas'); emi.width = emi.height = size;
  const cg = col.getContext('2d'), eg = emi.getContext('2d');
  const cd = cg.createImageData(size, size), ed = eg.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let d1 = 1e9, d2 = 1e9, id = 0;
      for (let i = 0; i < cells; i++) {
        let dx = Math.abs(x - pts[i][0]); dx = Math.min(dx, size - dx);
        let dy = Math.abs(y - pts[i][1]); dy = Math.min(dy, size - dy);
        const d = dx * dx + dy * dy;
        if (d < d1) { d2 = d1; d1 = d; id = i; } else if (d < d2) d2 = d;
      }
      const edge = Math.sqrt(d2) - Math.sqrt(d1);
      const k = (y * size + x) * 4;
      const n = Math.random() * 14;
      const shade = pts[id][2];
      const crack = clamp(1 - edge / 4.5, 0, 1);
      // plate colour: dark reddish brown
      const pr = 48 + shade * 26 + n, pg = 22 + shade * 10 + n * 0.5, pb = 16 + shade * 6;
      cd.data[k] = lerp(pr, 255, crack); cd.data[k + 1] = lerp(pg, 160, crack); cd.data[k + 2] = lerp(pb, 40, crack); cd.data[k + 3] = 255;
      const glow = Math.pow(crack, 1.5);
      const inner = Math.pow(clamp(1 - edge / 10, 0, 1), 2) * 0.12; // faint heat bleeding through plates near cracks
      const e = clamp(glow + inner, 0, 1);
      ed.data[k] = 255 * e; ed.data[k + 1] = 200 * e; ed.data[k + 2] = 90 * e * glow; ed.data[k + 3] = 255;
    }
  }
  cg.putImageData(cd, 0, 0); eg.putImageData(ed, 0, 0);
  const map = new THREE.CanvasTexture(col); map.colorSpace = THREE.SRGBColorSpace;
  const emissiveMap = new THREE.CanvasTexture(emi); emissiveMap.colorSpace = THREE.SRGBColorSpace;
  for (const t of [map, emissiveMap]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1.5, 1.5); }
  return { map, emissiveMap };
}

// ---------- Building facades: 8x8 windows per texture, emissive map lights some ----------
export function facadeTextures(wall, frame, glass, litChance) {
  const N = 8, S = 256, c = S / N;
  const lit = [];
  for (let i = 0; i < N * N; i++) lit.push(Math.random() < litChance);
  const map = canvasTex(S, S, (g) => {
    g.fillStyle = wall; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`; g.fillRect(Math.random() * S, Math.random() * S, 3, 3); }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      g.fillStyle = frame; g.fillRect(x * c + 5, y * c + 5, c - 10, c - 9);
      g.fillStyle = lit[y * N + x] ? '#d9c28a' : glass; g.fillRect(x * c + 7, y * c + 7, c - 14, c - 13);
      g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x * c + 7, y * c + 7, (c - 14) / 2, c - 13);
    }
  }, { repeat: true });
  const emissiveMap = canvasTex(S, S, (g) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, S, S);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      if (!lit[y * N + x]) continue;
      g.fillStyle = Math.random() < 0.3 ? '#ffe2a8' : '#ffc977';
      g.fillRect(x * c + 7, y * c + 7, c - 14, c - 13);
    }
  }, { repeat: true });
  return { map, emissiveMap };
}

export function noiseTex(base, speck, n = 3000, size = 256, alpha = 0.25) {
  return canvasTex(size, size, (g) => {
    g.fillStyle = base; g.fillRect(0, 0, size, size);
    for (let i = 0; i < n; i++) {
      g.fillStyle = speck[(Math.random() * speck.length) | 0];
      g.globalAlpha = Math.random() * alpha;
      const s = 1 + Math.random() * 3;
      g.fillRect(Math.random() * size, Math.random() * size, s, s);
    }
    g.globalAlpha = 1;
  }, { repeat: true });
}

// Scale a BoxGeometry's per-face UVs so textures tile at `cell` world units.
export function boxWorldUV(geo, w, h, d, cell) {
  const uv = geo.attributes.uv;
  // face order: +x, -x, +y, -y, +z, -z ; 4 verts each
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * dims[f][0] / cell, uv.getY(i) * dims[f][1] / cell);
    }
  }
  uv.needsUpdate = true;
  return geo;
}
