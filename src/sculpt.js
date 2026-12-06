// SDF sculpting: describe a body part as smoothly blended primitives, then mesh it
// once at load with naive surface nets. Gives organic anatomy (blended muscles,
// faces, knuckles) while the existing pivot rigs keep animating the parts.
import * as THREE from 'three';

// ------------------------------------------------------------------ primitives
// Every shape is a function (x, y, z) => signed distance (negative inside).
export const sphere = (c, r) => (x, y, z) => Math.hypot(x - c[0], y - c[1], z - c[2]) - r;

export const ellipsoid = (c, r) => (x, y, z) => {
  const px = (x - c[0]) / r[0], py = (y - c[1]) / r[1], pz = (z - c[2]) / r[2];
  const k0 = Math.hypot(px, py, pz);
  const k1 = Math.hypot(px / r[0], py / r[1], pz / r[2]);
  return k1 < 1e-9 ? -Math.min(r[0], r[1], r[2]) : (k0 * (k0 - 1)) / k1;
};

// Round cone between points a and b with radii ra and rb (capsule when equal).
export const cone = (a, b, ra, rb = ra) => {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz, rr = ra - rb, a2 = l2 - rr * rr, il2 = 1 / l2;
  return (x, y, z) => {
    const pax = x - a[0], pay = y - a[1], paz = z - a[2];
    const yy = pax * bax + pay * bay + paz * baz, zz = yy - l2;
    const xvx = pax * l2 - bax * yy, xvy = pay * l2 - bay * yy, xvz = paz * l2 - baz * yy;
    const x2 = xvx * xvx + xvy * xvy + xvz * xvz, y2 = yy * yy * l2, z2 = zz * zz * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - rb;
    if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - ra;
    return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - ra;
  };
};

// Rounded box, optionally rotated (Euler XYZ, radians).
export const rbox = (c, h, r = 0, rot = null) => {
  let m = null;
  if (rot) {
    const e = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])).invert().elements;
    m = e;
  }
  return (x, y, z) => {
    let px = x - c[0], py = y - c[1], pz = z - c[2];
    if (m) { const qx = m[0] * px + m[4] * py + m[8] * pz, qy = m[1] * px + m[5] * py + m[9] * pz, qz = m[2] * px + m[6] * py + m[10] * pz; px = qx; py = qy; pz = qz; }
    const qx = Math.abs(px) - h[0] + r, qy = Math.abs(py) - h[1] + r, qz = Math.abs(pz) - h[2] + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
  };
};

export const torus = (c, R, r, axis = 'y') => (x, y, z) => {
  let px = x - c[0], py = y - c[1], pz = z - c[2];
  if (axis === 'x') [px, py] = [py, px]; else if (axis === 'z') [pz, py] = [py, pz];
  return Math.hypot(Math.hypot(px, pz) - R, py) - r;
};

// ------------------------------------------------------------------ operators
export const smin = (a, b, k) => { if (k <= 0) return Math.min(a, b); const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
export const smax = (a, b, k) => -smin(-a, -b, k);
// Smooth union of many shapes with blend radius k.
export const union = (k, ...fs) => (x, y, z) => { let d = fs[0](x, y, z); for (let i = 1; i < fs.length; i++) d = smin(d, fs[i](x, y, z), k); return d; };
// Carve b out of a.
export const sub = (k, a, b) => (x, y, z) => smax(a(x, y, z), -b(x, y, z), k);
export const inter = (k, a, b) => (x, y, z) => smax(a(x, y, z), b(x, y, z), k);
// Mirror across x = 0 (sculpt one side).
export const mirrorX = (f) => (x, y, z) => f(Math.abs(x), y, z);

// 3D value noise for surface detail (rock lumps, cloth folds).
function hash(i, j, k, s) { let h = (i * 374761393 + j * 668265263 + k * 1274126177 + s * 982451653) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
export function noise3(x, y, z, s = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const L = (a, b, t) => a + (b - a) * t;
  return L(L(L(hash(xi, yi, zi, s), hash(xi + 1, yi, zi, s), u), L(hash(xi, yi + 1, zi, s), hash(xi + 1, yi + 1, zi, s), u), v),
    L(L(hash(xi, yi, zi + 1, s), hash(xi + 1, yi, zi + 1, s), u), L(hash(xi, yi + 1, zi + 1, s), hash(xi + 1, yi + 1, zi + 1, s), u), v), w) * 2 - 1;
}
// Displace a surface by fractal noise (amp in metres, freq in 1/m).
export const bumpy = (f, amp, freq, seed = 1, oct = 2) => (x, y, z) => {
  let n = 0, a = 1, fr = freq, t = 0;
  for (let o = 0; o < oct; o++) { n += noise3(x * fr, y * fr, z * fr, seed + o) * a; t += a; a *= 0.5; fr *= 2.1; }
  return f(x, y, z) + (n / t) * amp;
};

// Front surface depth of a shape along +z at (x, y): march in from zMax, then bisect.
// Used to sit emblems and decals exactly on sculpted skin.
export function surfaceZ(f, x, y, zMax = 1.5, zMin = -1.5) {
  let z = zMax, step = 0.01;
  while (z > zMin && f(x, y, z) > 0) z -= step;
  let a = z, b = z + step;
  for (let i = 0; i < 20; i++) { const m = (a + b) / 2; if (f(x, y, m) > 0) b = m; else a = m; }
  return (a + b) / 2;
}

// ------------------------------------------------------------------ mesher (naive surface nets)
// f: SDF, min/max: bounds [x,y,z], cell: grid size in metres.
// uv: 'cyl' (around y, for limbs/torsos/heads) or 'box' (planar by dominant normal).
export function sculpt(f, min, max, cell, { uv = 'cyl', uvScale = 1, center = null } = {}) {
  const nx = Math.ceil((max[0] - min[0]) / cell) + 2, ny = Math.ceil((max[1] - min[1]) / cell) + 2, nz = Math.ceil((max[2] - min[2]) / cell) + 2;
  const ox = min[0] - cell, oy = min[1] - cell, oz = min[2] - cell;
  const S = new Float32Array(nx * ny * nz);
  const idx = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) S[idx(i, j, k)] = f(ox + i * cell, oy + j * cell, oz + k * cell);
  // a shape poking out of its bounds would be cut open: make it outside on the outer shell
  let clipped = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (i && j && k && i < nx - 1 && j < ny - 1 && k < nz - 1) continue;
    const q = idx(i, j, k);
    if (S[q] < 0) { clipped++; S[q] = cell * 0.5; }
  }
  if (clipped) console.warn(`sculpt: shape clipped by bounds at ${clipped} samples`, min, max);

  const cx = nx - 1, cy = ny - 1, cz = nz - 1;
  const cellV = new Int32Array(cx * cy * cz).fill(-1);
  const cidx = (i, j, k) => i + cx * (j + cy * k);
  const P = [];
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float32Array(8);
  for (let k = 0; k < cz; k++) for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) { const o = corners[c]; v[c] = S[idx(i + o[0], j + o[1], k + o[2])]; if (v[c] < 0) mask |= 1 << c; }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of edges) {
      if ((v[a] < 0) === (v[b] < 0)) continue;
      const t = v[a] / (v[a] - v[b]);
      const A = corners[a], B = corners[b];
      sx += A[0] + (B[0] - A[0]) * t; sy += A[1] + (B[1] - A[1]) * t; sz += A[2] + (B[2] - A[2]) * t; n++;
    }
    cellV[cidx(i, j, k)] = P.length / 3;
    P.push(ox + (i + sx / n) * cell, oy + (j + sy / n) * cell, oz + (k + sz / n) * cell);
  }
  // quads across every sign-changing grid edge
  const tris = [];
  const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) tris.push(a, c, b, a, d, c); else tris.push(a, b, c, a, c, d); };
  for (let k = 1; k < cz; k++) for (let j = 1; j < cy; j++) for (let i = 0; i < cx; i++) {
    const s0 = S[idx(i, j, k)] < 0, s1 = S[idx(i + 1, j, k)] < 0;
    if (s0 === s1) continue;
    quad(cellV[cidx(i, j - 1, k - 1)], cellV[cidx(i, j, k - 1)], cellV[cidx(i, j, k)], cellV[cidx(i, j - 1, k)], s1);
  }
  for (let k = 1; k < cz; k++) for (let j = 0; j < cy; j++) for (let i = 1; i < cx; i++) {
    const s0 = S[idx(i, j, k)] < 0, s1 = S[idx(i, j + 1, k)] < 0;
    if (s0 === s1) continue;
    quad(cellV[cidx(i - 1, j, k - 1)], cellV[cidx(i - 1, j, k)], cellV[cidx(i, j, k)], cellV[cidx(i, j, k - 1)], s1);
  }
  for (let k = 0; k < cz; k++) for (let j = 1; j < cy; j++) for (let i = 1; i < cx; i++) {
    const s0 = S[idx(i, j, k)] < 0, s1 = S[idx(i, j, k + 1)] < 0;
    if (s0 === s1) continue;
    quad(cellV[cidx(i - 1, j - 1, k)], cellV[cidx(i, j - 1, k)], cellV[cidx(i, j, k)], cellV[cidx(i - 1, j, k)], s1);
  }

  // smooth normals from the SDF gradient
  const e = cell * 0.5;
  const N = new Float32Array(P.length);
  for (let p = 0; p < P.length; p += 3) {
    const x = P[p], y = P[p + 1], z = P[p + 2];
    let gx = f(x + e, y, z) - f(x - e, y, z), gy = f(x, y + e, z) - f(x, y - e, z), gz = f(x, y, z + e) - f(x, y, z - e);
    const l = Math.hypot(gx, gy, gz) || 1;
    N[p] = gx / l; N[p + 1] = gy / l; N[p + 2] = gz / l;
  }
  // make winding agree with the normals
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    if (fx * (N[a] + N[b] + N[c]) + fy * (N[a + 1] + N[b + 1] + N[c + 1]) + fz * (N[a + 2] + N[b + 2] + N[c + 2]) < 0) { const tmp = tris[t + 1]; tris[t + 1] = tris[t + 2]; tris[t + 2] = tmp; }
  }

  // de-index so cylindrical UVs can be fixed per triangle across the seam
  const cen = center || [(min[0] + max[0]) / 2, 0, (min[2] + max[2]) / 2];
  const pos = new Float32Array(tris.length * 3), nor = new Float32Array(tris.length * 3), uvs = new Float32Array(tris.length * 2);
  for (let t = 0; t < tris.length; t += 3) {
    const us = [];
    for (let q = 0; q < 3; q++) {
      const vi = tris[t + q] * 3, o = (t + q) * 3, o2 = (t + q) * 2;
      pos[o] = P[vi]; pos[o + 1] = P[vi + 1]; pos[o + 2] = P[vi + 2];
      nor[o] = N[vi]; nor[o + 1] = N[vi + 1]; nor[o + 2] = N[vi + 2];
      if (uv === 'cyl') {
        us.push(Math.atan2(P[vi] - cen[0], P[vi + 2] - cen[2]) / (Math.PI * 2) + 0.5);
        uvs[o2 + 1] = P[vi + 1] * uvScale;
      } else {
        const ax = Math.abs(N[vi]), ay = Math.abs(N[vi + 1]), az = Math.abs(N[vi + 2]);
        let u, w;
        if (ax >= ay && ax >= az) { u = P[vi + 2]; w = P[vi + 1]; } else if (ay >= az) { u = P[vi]; w = P[vi + 2]; } else { u = P[vi]; w = P[vi + 1]; }
        uvs[o2] = u * uvScale; uvs[o2 + 1] = w * uvScale;
      }
    }
    if (uv === 'cyl') {
      const mx = Math.max(...us), mn = Math.min(...us);
      for (let q = 0; q < 3; q++) { let u = us[q]; if (mx - mn > 0.5 && u < 0.5) u += 1; uvs[(t + q) * 2] = u * uvScale * 2; }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.computeBoundingSphere();
  return g;
}
