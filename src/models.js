import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { G } from './state.js';
import { emblemTexture, magmaTextures, rand, clamp, lerp } from './util.js';
import { detailNormal, wornRoughness, eyeTexture } from './textures.js';
import { sculpt, sphere, ellipsoid, cone, rbox, torus, union, sub, inter, mirrorX, bumpy, surfaceZ } from './sculpt.js';
import { SIL } from './hud.js';
import { FORM_ORDER } from './watch.js';

// ---------------------------------------------------------------- helpers
const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...o });
// Detail normal maps are generated once and shared (with per-use repeat via clone).
const _dn = {};
function dn(kind, rep = 2) {
  _dn[kind] = _dn[kind] || detailNormal(kind);
  const t = _dn[kind].clone(); t.repeat.set(rep, rep); t.needsUpdate = true;
  return t;
}
// Physically based surface with micro detail: fabric gets sheen, skin a soft sheen, armour clearcoat.
const phys = (color, kind, rep, o = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.6, normalMap: kind ? dn(kind, rep) : null, ...o });
const fabric = (color, kind, rep, o = {}) => phys(color, kind, rep, { roughness: 0.85, sheen: 1, sheenRoughness: 0.55, sheenColor: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.35), ...o });
function add(parent, geo, mat, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(sx, sy, sz);
  m.castShadow = true;
  parent.add(m);
  return m;
}
function pivot(parent, x = 0, y = 0, z = 0) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
const cap = (r, len, seg = 8) => new THREE.CapsuleGeometry(r, len, 4, seg);
// Small deterministic RNG so faceted parts look the same every load. Returns values in [-1, 1].
const lcg = (seed) => { let s = (seed * 7919 + 104729) % 233280; return () => ((s = (s * 9301 + 49297) % 233280) / 233280 - 0.5) * 2; };
// Cut-gem solid: convex hull of a chamfered box (half-extents hx, hy, hz) with seeded jitter.
// top/bot scale the width of the upper/lower half; tipTop/tipBot add a pointed termination.
function gem(hx, hy, hz, { c = 0.35, top = 1, bot = 1, tipTop = 0, tipBot = 0, jit = 0.08, seed = 1 } = {}) {
  const r = lcg(seed), j = () => 1 + r() * jit, pts = [];
  const ex = hx * c, ey = hy * c, ez = hz * c;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const k = sy > 0 ? top : bot;
    pts.push(new THREE.Vector3(sx * hx * k * j(), sy * (hy - ey) * j(), sz * (hz - ez) * k * j()));
    pts.push(new THREE.Vector3(sx * (hx - ex) * k * j(), sy * hy * j(), sz * (hz - ez) * k * j()));
    pts.push(new THREE.Vector3(sx * (hx - ex) * k * j(), sy * (hy - ey) * j(), sz * hz * k * j()));
  }
  if (tipTop) pts.push(new THREE.Vector3(0, hy + tipTop, 0));
  if (tipBot) pts.push(new THREE.Vector3(0, -hy - tipBot, 0));
  return new ConvexGeometry(pts);
}
// Mesh resolution multiplier: builders of big, smooth forms raise it to save triangles.
let RES = 1;
// Sculpted (SDF-meshed) body part attached to a rig pivot.
function part(parent, f, min, max, cell, mat, opts) {
  const m = new THREE.Mesh(sculpt(f, min, max, cell * RES, opts), mat);
  m.castShadow = true; m.receiveShadow = true;
  parent.add(m);
  return m;
}

export const WATCH_GREEN = new THREE.Color(0x39ff7a);

// The emblem every form carries: the hourglass in a circle, tinted by watch state.
function emblem(parent, r, x, y, z, rotY = 0) {
  const g = pivot(parent, x, y, z);
  g.rotation.y = rotY;
  const mat = new THREE.MeshBasicMaterial({ map: emblemTexture(), color: WATCH_GREEN.clone().multiplyScalar(2.2) });
  const face = new THREE.Mesh(new THREE.CircleGeometry(r, 32), mat);
  face.position.z = 0.012;
  g.add(face);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(r * 1.04, r * 0.09, 6, 32), std(0x1a1c1e, { metalness: 0.6, roughness: 0.4 }));
  g.add(rim);
  return { group: g, mat };
}

// ---------------------------------------------------------------- the watch (on the kid's wrist)
export function buildWatch() {
  const g = new THREE.Group();
  const black = std(0x16181a, { roughness: 0.5, metalness: 0.3 });
  const grey = std(0x2e3236, { roughness: 0.45, metalness: 0.4 });
  const white = std(0xd9dedb, { roughness: 0.5 });
  const seamMat = new THREE.MeshBasicMaterial({ color: WATCH_GREEN.clone().multiplyScalar(1.6) });
  add(g, new THREE.CylinderGeometry(0.078, 0.078, 0.12, 24), black);
  for (const z of [-0.078, 0.078]) add(g, new THREE.BoxGeometry(0.05, 0.085, 0.018), white, 0.02, 0, z);
  for (const y of [-0.052, 0.052]) {
    const s = add(g, new THREE.TorusGeometry(0.0795, 0.0045, 6, 28), seamMat, 0, y, 0);
    s.rotation.x = Math.PI / 2; s.castShadow = false;
  }
  const dial = pivot(g, 0.07, 0, 0);
  const base = add(dial, new THREE.CylinderGeometry(0.058, 0.064, 0.034, 28).rotateZ(Math.PI / 2), grey, 0.012, 0, 0);
  base.castShadow = false;
  const faceMat = new THREE.MeshBasicMaterial({ map: emblemTexture(), color: WATCH_GREEN.clone().multiplyScalar(1.4) });
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.047, 28), faceMat);
  face.rotation.y = Math.PI / 2; face.position.x = 0.03;
  dial.add(face);
  const ring = add(dial, new THREE.TorusGeometry(0.05, 0.005, 6, 28), seamMat, 0.03, 0, 0);
  ring.rotation.y = Math.PI / 2; ring.castShadow = false;
  // side button
  add(g, new THREE.BoxGeometry(0.02, 0.03, 0.02), white, 0.055, 0.045, 0.06);
  // holographic projection cone above the dial
  const holoMat = new THREE.MeshBasicMaterial({ color: WATCH_GREEN.clone().multiplyScalar(1.2), transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const holo = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.42, 24, 1, true).rotateZ(Math.PI / 2), holoMat);
  holo.position.x = 0.26; holo.visible = false;
  dial.add(holo);
  // the selected alien, projected as a scan-lined hologram at the top of the light cone
  // (same silhouettes as the HUD dial); billboarded to the camera each frame
  const silTex = {};
  for (const k in SIL) silTex[k] = holoTexture(SIL[k]);
  const silMat = new THREE.MeshBasicMaterial({ map: silTex.cinder, color: WATCH_GREEN.clone().multiplyScalar(1.5), transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const sil = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.5), silMat);
  sil.position.x = 0.57; sil.visible = false; sil.castShadow = false;
  dial.add(sil);
  return { group: g, dial, faceMat, seamMat, holo, holoMat, sil, silMat, silTex };
}

// White silhouette with scan lines on a transparent canvas, tinted green by the material.
function holoTexture(svg) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 160;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const img = new Image();
  img.onload = () => {
    const g = c.getContext('2d');
    g.drawImage(img, 14, 8, 100, 124 * (100 / 100));
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = 'rgba(0,0,0,0.55)';
    for (let y = 0; y < c.height; y += 4) g.fillRect(0, y, c.width, 2);
    tex.needsUpdate = true;
  };
  img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="124" fill="#ffffff" '));
  return tex;
}

// ---------------------------------------------------------------- shared walk
function walk(r, st, dt, freq, legAmp, armAmp) {
  r.phase = (r.phase || 0) + dt * st.speed * freq;
  const b = clamp(st.speed / 4, 0, 1);
  const s = Math.sin(r.phase);
  return { s, b, c: Math.cos(r.phase), legA: s * legAmp * b, armA: s * armAmp * b };
}
const pulse = (t) => Math.sin(Math.PI * clamp(t, 0, 1));
// smoothstep from a to b, for timing the transformation-cutscene poses (st.intro = seconds since the swap)
const ss = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };

// ================================================================= THE KID
export function buildBoy() {
  const root = new THREE.Group();
  const body = pivot(root);
  body.scale.setScalar(0.9);
  const skin = phys(0xd39a74, 'skin', 6, { roughness: 0.5, sheen: 0.25, sheenColor: new THREE.Color(0xff8a70), sheenRoughness: 0.35, normalScale: new THREE.Vector2(0.25, 0.25) });
  const hoodie = fabric(0xd8662a, 'knit', 9, { normalScale: new THREE.Vector2(0.4, 0.4) });
  const hoodieDark = fabric(0xb4521c, 'knit', 9, { normalScale: new THREE.Vector2(0.4, 0.4) });
  const jeans = fabric(0x2f4258, 'denim', 6, { sheen: 0.4, normalScale: new THREE.Vector2(0.7, 0.7) });
  const shoe = fabric(0xc4c4c8, 'knit', 8, { sheen: 0.3, roughness: 0.7, normalScale: new THREE.Vector2(0.3, 0.3) });
  const sole = std(0xcfccc6, { roughness: 0.85 });
  const accentShoe = std(0x1f6fd1, { roughness: 0.6 });
  const hair = phys(0x2b1a10, 'hair', 6, { roughness: 0.5, sheen: 1, sheenColor: new THREE.Color(0x8a6040), sheenRoughness: 0.3, normalScale: new THREE.Vector2(0.8, 0.8) });
  const brow = std(0x2b1a10, { roughness: 0.9 });
  const eyeMat = new THREE.MeshPhysicalMaterial({ map: eyeTexture(28), roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.02 });
  const string = std(0xf0ece4, { roughness: 0.8 });

  const hips = pivot(body, 0, 0.8, 0);
  // pelvis in jeans
  part(hips, union(0.05, ellipsoid([0, -0.02, 0], [0.165, 0.11, 0.11]), mirrorX(cone([0.095, -0.02, 0], [0.095, -0.12, 0], 0.085, 0.08))),
    [-0.2, -0.16, -0.14], [0.2, 0.1, 0.14], 0.012, jeans);
  const legs = [], knees = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.095, 0, 0);
    // thigh with a soft quad bulge
    part(L, union(0.04, cone([0, 0, 0], [0, -0.37, 0.005], 0.082, 0.062), ellipsoid([0, -0.14, 0.02], [0.07, 0.13, 0.07])),
      [-0.1, -0.42, -0.1], [0.1, 0.06, 0.1], 0.012, jeans);
    const K = pivot(L, 0, -0.37, 0.005);
    // shin with a little bunching at the hem
    part(K, bumpy(union(0.03, cone([0, 0.02, 0], [0, -0.33, 0], 0.062, 0.056), torus([0, -0.31, 0], 0.052, 0.012)), 0.003, 40, 3),
      [-0.08, -0.36, -0.08], [0.08, 0.07, 0.08], 0.011, jeans);
    // sneaker: rounded upper with toe box and heel counter, separate sole and swoosh stripe
    const upper = union(0.03, rbox([0, -0.385, 0.03], [0.05, 0.035, 0.11], 0.035), ellipsoid([0, -0.395, 0.12], [0.055, 0.032, 0.05]), cone([0, -0.35, -0.02], [0, -0.33, -0.02], 0.055, 0.05));
    part(K, bumpy(upper, 0.0015, 60, 7), [-0.08, -0.44, -0.12], [0.08, -0.3, 0.2], 0.008, shoe);
    part(K, rbox([0, -0.425, 0.035], [0.058, 0.014, 0.13], 0.012), [-0.08, -0.45, -0.11], [0.08, -0.4, 0.18], 0.008, sole, { uv: 'box', uvScale: 8 });
    part(K, rbox([s * 0.05, -0.39, 0.04], [0.006, 0.012, 0.06], 0.005, [0.4, 0, 0]), [-0.09, -0.43, -0.04], [0.09, -0.35, 0.12], 0.006, accentShoe, { uv: 'box' });
    for (let k = 0; k < 3; k++) add(K, new THREE.CapsuleGeometry(0.004, 0.06, 2, 6).rotateZ(Math.PI / 2), string, 0, -0.352 + k * -0.006, 0.07 + k * 0.025);
    legs.push(L); knees.push(K);
  }
  const torso = pivot(hips, 0, 0, 0);
  // hoodie: chest, belly, shoulders, ribbed hem, gathered hood at the nape, with soft folds
  const hood = union(0.04, torus([0, 0.6, -0.04], 0.085, 0.04), ellipsoid([0, 0.6, -0.11], [0.13, 0.08, 0.07]));
  const shirt = union(0.07,
    ellipsoid([0, 0.43, 0], [0.19, 0.16, 0.12]),
    ellipsoid([0, 0.2, 0.005], [0.17, 0.2, 0.115]),
    cone([-0.165, 0.525, -0.005], [0.165, 0.525, -0.005], 0.064),
    cone([0, 0.02, 0], [0, 0.08, 0], 0.168), hood);
  part(torso, bumpy(shirt, 0.005, 18, 11), [-0.27, -0.03, -0.2], [0.27, 0.68, 0.17], 0.012, hoodie);
  // kangaroo pocket and drawstrings
  part(torso, rbox([0, 0.17, 0.112], [0.12, 0.065, 0.012], 0.01, [-0.12, 0, 0]), [-0.14, 0.09, 0.08], [0.14, 0.25, 0.15], 0.007, hoodieDark, { uv: 'box', uvScale: 8 });
  for (const s of [1, -1]) {
    const d = add(torso, new THREE.CapsuleGeometry(0.0045, 0.15, 2, 6), string, s * 0.035, 0.49, 0.125);
    d.rotation.set(0.12, 0, s * 0.06);
    add(torso, new THREE.CylinderGeometry(0.006, 0.006, 0.025, 6), sole, s * 0.03, 0.4, 0.135);
  }
  // neck
  part(torso, cone([0, 0.56, 0.0], [0, 0.69, 0.012], 0.048, 0.044), [-0.07, 0.5, -0.06], [0.07, 0.72, 0.08], 0.008, skin);

  // ---- head: sculpted face
  const head = pivot(torso, 0, 0.62, 0);
  head.scale.setScalar(1.12); // kids' heads are big for their bodies
  const cranium = ellipsoid([0, 0.175, -0.01], [0.103, 0.118, 0.122]);
  let face = union(0.045,
    cranium,
    cone([0, 0.14, 0.035], [0, 0.066, 0.058], 0.084, 0.058),
    mirrorX(sphere([0.047, 0.098, 0.074], 0.036)),
    sphere([0, 0.05, 0.08], 0.03),
    cone([-0.048, 0.158, 0.094], [0.048, 0.158, 0.094], 0.015));
  face = union(0.012, face, cone([0, 0.125, 0.112], [0, 0.098, 0.124], 0.008, 0.013), mirrorX(sphere([0.01, 0.096, 0.118], 0.009)));
  face = union(0.008, face, ellipsoid([0, 0.075, 0.103], [0.021, 0.007, 0.011]), ellipsoid([0, 0.063, 0.1], [0.019, 0.008, 0.011]));
  face = sub(0.016, face, mirrorX(sphere([0.039, 0.134, 0.118], 0.021)));
  face = sub(0.003, face, ellipsoid([0, 0.069, 0.112], [0.019, 0.002, 0.02]));
  // eyelids hood the eyeballs so they sit in the face instead of bulging
  face = union(0.006, face, mirrorX(ellipsoid([0.038, 0.146, 0.104], [0.022, 0.008, 0.016])), mirrorX(ellipsoid([0.038, 0.122, 0.104], [0.019, 0.006, 0.013])));
  face = union(0.01, face, mirrorX(ellipsoid([0.104, 0.12, 0.0], [0.012, 0.031, 0.022])));
  face = sub(0.006, face, mirrorX(ellipsoid([0.115, 0.12, 0.004], [0.006, 0.018, 0.012])));
  part(head, face, [-0.13, -0.02, -0.15], [0.13, 0.31, 0.16], 0.0065, skin);
  for (const s of [1, -1]) {
    const e = add(head, new THREE.SphereGeometry(0.0155, 20, 14), eyeMat, s * 0.038, 0.132, 0.1);
    e.rotation.y = s * 0.1; e.castShadow = false;
    const b = add(head, new THREE.CapsuleGeometry(0.005, 0.03, 2, 6).rotateZ(Math.PI / 2), brow, s * 0.04, 0.162, 0.117);
    b.rotation.z = s * -0.18; b.rotation.y = s * 0.25; b.castShadow = false;
  }
  // hair: a shell over the cranium above a hairline, tousled, with a fringe swept forward
  const hairShell = inter(0.01, ellipsoid([0, 0.18, -0.012], [0.116, 0.132, 0.136]),
    (x, y, z) => (z > 0.02 ? 0.2 - Math.abs(x) * 0.15 : 0.15 + z * 0.4 + Math.max(0, Math.abs(x) - 0.09) * 0.4) - y);
  let hairF = union(0.02, hairShell,
    cone([-0.04, 0.27, 0.07], [-0.02, 0.215, 0.118], 0.026, 0.01),
    cone([0.01, 0.28, 0.08], [0.035, 0.22, 0.12], 0.026, 0.01),
    cone([0.06, 0.26, 0.06], [0.08, 0.215, 0.105], 0.022, 0.009),
    cone([0, 0.3, -0.02], [0.02, 0.32, -0.09], 0.03, 0.012));
  hairF = bumpy(hairF, 0.008, 26, 21, 2);
  part(head, hairF, [-0.14, 0.05, -0.16], [0.14, 0.34, 0.15], 0.0065, hair);

  // ---- arms: sleeve, elbow, forearm, ribbed cuff, real hand
  const arms = [], elbows = [], hands = [];
  for (const s of [1, -1]) {
    const A = pivot(torso, s * 0.205, 0.5, 0);
    part(A, union(0.04, cone([0, 0.03, 0], [0, -0.25, 0], 0.07, 0.056), ellipsoid([0, -0.02, 0], [0.064, 0.07, 0.062])),
      [-0.09, -0.3, -0.09], [0.09, 0.12, 0.09], 0.011, hoodie);
    const E = pivot(A, 0, -0.26, 0);
    const watchArm = s === 1;
    const sleeveEnd = watchArm ? -0.135 : -0.19;
    part(E, bumpy(cone([0, 0.03, 0], [0, sleeveEnd, 0.003], 0.056, 0.05), 0.004, 30, 5 + s), [-0.08, sleeveEnd - 0.06, -0.08], [0.08, 0.08, 0.08], 0.01, hoodie);
    part(E, torus([0, sleeveEnd, 0.003], 0.045, 0.014), [-0.07, sleeveEnd - 0.03, -0.07], [0.07, sleeveEnd + 0.03, 0.07], 0.006, hoodieDark);
    // wrist + hand (palm faces the body, thumb forward)
    const inX = -s;
    let hand = union(0.02,
      cone([0, sleeveEnd + 0.01, 0], [0, -0.245, 0.004], 0.033, 0.03),
      rbox([inX * 0.004, -0.275, 0.006], [0.017, 0.038, 0.033], 0.016));
    for (let f = 0; f < 4; f++) {
      const z = 0.024 - f * 0.016, len = [0.055, 0.062, 0.058, 0.046][f];
      hand = union(0.008, hand, cone([inX * 0.004, -0.305, z], [inX * 0.014, -0.305 - len * 0.8, z * 0.9], 0.0085, 0.0072),
        cone([inX * 0.014, -0.305 - len * 0.8, z * 0.9], [inX * 0.028, -0.3 - len, z * 0.85], 0.0072, 0.0065));
    }
    hand = union(0.012, hand, cone([inX * 0.012, -0.255, 0.03], [inX * 0.03, -0.29, 0.05], 0.012, 0.0085));
    part(E, hand, [-0.07, -0.38, -0.05], [0.07, sleeveEnd + 0.04, 0.08], 0.0055, skin);
    arms.push(A); elbows.push(E);
  }
  const watch = buildWatch();
  watch.group.position.set(0, -0.17, 0.003);
  watch.group.scale.setScalar(0.85);
  elbows[0].add(watch.group);

  // ---- watch pose, solved once in torso space. Left forearm held across the chest with the
  // watch face turned up toward his eyes; the right palm either hovers beside the popped dial
  // or is pressed flat on its face (the slam). Each limb is aimed with quaternions so the
  // forearm roll is exact: the dial sits on the forearm's local +x, the right palm faces its +x.
  const WP = (() => {
    const v = (x, y, z) => new THREE.Vector3(x, y, z);
    const DOWN = v(0, -1, 0), L1 = 0.26, L2 = 0.275;
    const basisQ = (X, Y) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, X.clone().cross(Y)));
    const ortho = (a, b) => a.clone().addScaledVector(b, -a.dot(b)).normalize();
    // left: upper arm forward and down, forearm pointing across to his right
    const d1 = v(0.12, -0.62, 0.78).normalize();
    const d2 = v(-0.95, 0.1, 0.25).normalize();
    const n = ortho(v(0, 1, 0.05), d2); // the watch face's normal: straight up
    const qA0 = new THREE.Quaternion().setFromUnitVectors(DOWN, d1);
    const qF0 = basisQ(n, d2.clone().negate());
    const qE0 = qA0.clone().invert().multiply(qF0);
    const face = arms[0].position.clone().addScaledVector(d1, L1).add(v(0.085, -0.17, 0.003).applyQuaternion(qF0));
    // right: two-bone IK to a palm target, palm facing down onto the face
    const S1 = arms[1].position.clone(), pole = v(-1, -0.6, -0.1).normalize();
    const reach = (T) => {
      const D = T.clone().sub(S1), dist = Math.min(D.length(), L1 + L2 - 1e-3);
      D.normalize();
      const a = (L1 * L1 - L2 * L2 + dist * dist) / (2 * dist), h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
      const elbow = S1.clone().addScaledVector(D, a).addScaledVector(ortho(pole, D), h);
      const d3 = elbow.clone().sub(S1).normalize(), d4 = T.clone().sub(elbow).normalize();
      const qA = new THREE.Quaternion().setFromUnitVectors(DOWN, d3);
      const qF = basisQ(ortho(n.clone().negate(), d4), d4.clone().negate());
      return { qA, qE: qA.clone().invert().multiply(qF) };
    };
    return {
      qA0, qE0,
      hover: reach(face.clone().addScaledVector(n, 0.13).add(v(-0.17, 0, 0.07))),
      press: reach(face.clone().addScaledVector(n, 0.045)),
    };
  })();
  const _qa = new THREE.Quaternion(), _qe = new THREE.Quaternion(), _qw = new THREE.Quaternion();

  const r = { phase: 0, dialRot: 0 };
  return {
    key: 'boy', root, body, watch, emblems: [watch.faceMat], height: 1.5,
    anim(st, dt) {
      const sprint = st.speed > 8;
      const w = walk(r, st, dt, sprint ? 1.25 : 1.6, sprint ? 0.95 : 0.7, sprint ? 0.8 : 0.55);
      legs[0].rotation.x = w.legA; legs[1].rotation.x = -w.legA;
      // knees fold on the swing-through, elbows stay bent like a real stride
      knees[0].rotation.x = w.b * (0.1 + (sprint ? 1.2 : 0.75) * Math.max(0, -w.c));
      knees[1].rotation.x = w.b * (0.1 + (sprint ? 1.2 : 0.75) * Math.max(0, w.c));
      arms[0].rotation.set(-w.armA, 0, 0.1);
      arms[1].rotation.set(w.armA, 0, -0.1);
      const elb = -(0.18 + (sprint ? 0.9 : 0.35) * w.b);
      elbows[0].rotation.set(elb, 0, 0); elbows[1].rotation.set(elb, 0, 0);
      torso.rotation.x = sprint ? 0.25 * w.b : 0.05 * w.b;
      hips.position.y = 0.8 + Math.abs(w.c) * 0.04 * w.b - w.b * 0.012;
      // idle breathing
      torso.scale.set(1, 1 + Math.sin(st.t * 2.2) * 0.006 * (1 - w.b), 1 + Math.sin(st.t * 2.2) * 0.012 * (1 - w.b));
      if (st.air) {
        legs[0].rotation.x = -0.55; legs[1].rotation.x = 0.3; knees[0].rotation.x = 0.9; knees[1].rotation.x = 0.4;
        arms[0].rotation.z = 0.6; arms[1].rotation.z = -0.6;
      }
      if (st.atk === 'punch') {
        const p = pulse(st.atkT);
        arms[1].rotation.set(-1.55 * p, 0, -0.1 + 0.3 * p);
        elbows[1].rotation.x = -0.9 * (1 - p) - 0.05;
        torso.rotation.y = -0.4 * p;
      } else if (st.atk === 'uppercut') {
        // combo finisher: the fist comes up from the hip, the whole body rising with it
        const p = pulse(st.atkT);
        arms[1].rotation.set(-0.4 - 2.3 * p, 0, -0.1 + 0.2 * p);
        elbows[1].rotation.x = -1.4 * (1 - p) - 0.3;
        torso.rotation.y = -0.25 * p;
        torso.rotation.x = -0.15 * p;
      } else torso.rotation.y = 0;
      // looking at the watch: face up in front of his chest, right hand beside the dial,
      // then driving down flat onto it for the slam (st.slam 0 → 1)
      if (st.watchPose > 0) {
        const k = st.watchPose;
        arms[0].quaternion.slerp(WP.qA0, k);
        elbows[0].quaternion.slerp(WP.qE0, k);
        _qa.slerpQuaternions(WP.hover.qA, WP.press.qA, st.slam || 0);
        _qe.slerpQuaternions(WP.hover.qE, WP.press.qE, st.slam || 0);
        arms[1].quaternion.slerp(_qa, k);
        elbows[1].quaternion.slerp(_qe, k);
        head.rotation.x = 0.42 * k;
      } else head.rotation.x = 0;
      // dial pops up off the watch and turns with the selection (a quarter turn per alien)
      watch.dial.position.x = 0.07 + st.dialUp * 0.04;
      r.dialRot = lerp(r.dialRot, (st.sel || 0) * Math.PI / 2, 1 - Math.exp(-dt * 18));
      watch.dial.rotation.x = r.dialRot;
      watch.holo.visible = watch.sil.visible = st.dialUp > 0.5;
      if (watch.holo.visible) {
        watch.holo.scale.set(1, 0.55 + Math.sin(st.t * 10) * 0.05, 0.55 + Math.sin(st.t * 10) * 0.05);
        watch.holoMat.opacity = 0.18 + Math.sin(st.t * 23) * 0.05;
        // hologram of the selected alien, upright and facing the camera
        const key = FORM_ORDER[st.sel || 0];
        if (watch.silMat.map !== watch.silTex[key]) watch.silMat.map = watch.silTex[key];
        watch.silMat.opacity = 0.75 + Math.sin(st.t * 31) * 0.12 + (Math.random() < 0.04 ? -0.4 : 0);
        watch.sil.scale.setScalar(Math.min(1, (st.dialUp - 0.5) * 2.5));
        watch.dial.getWorldQuaternion(_qw);
        watch.sil.quaternion.copy(_qw.invert().multiply(G.camera.quaternion));
      }
    },
  };
}

// ================================================================= CINDERSKULL
let magma = null;
export function buildCinderskull() {
  if (!magma) magma = magmaTextures();
  const root = new THREE.Group();
  const body = pivot(root);
  // cracks sink below the plates (negative bump), plates are rough basalt
  const rock = new THREE.MeshStandardMaterial({ map: magma.map, bumpMap: magma.map, bumpScale: -4, emissiveMap: magma.emissiveMap, emissive: 0xff7a1a, emissiveIntensity: 2.2, roughness: 0.92 });
  const rockDark = new THREE.MeshStandardMaterial({ map: magma.map, bumpMap: magma.map, bumpScale: -4, emissiveMap: magma.emissiveMap, emissive: 0xff5a10, emissiveIntensity: 1.2, roughness: 0.95, color: 0x9a8070 });
  const tipMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.2, 0.3) });

  // Lumpy volcanic rock: blended forms displaced by two octaves of noise
  const rocky = (f, seed) => bumpy(f, 0.028, 7, seed, 3);
  const hips = pivot(body, 0, 1.0, 0);
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.16, -0.05, 0);
    part(L, rocky(union(0.06, cone([0, 0.04, 0], [0, -0.5, 0.01], 0.15, 0.115), sphere([0, -0.5, 0.03], 0.125), cone([0, -0.5, 0.01], [0, -0.85, 0], 0.12, 0.1))),
      [-0.2, -0.95, -0.2], [0.2, 0.2, 0.2], 0.02, rock);
    part(L, rocky(union(0.05, rbox([0, -0.9, 0.07], [0.12, 0.07, 0.19], 0.05), sphere([0, -0.86, -0.02], 0.1)), 70 + s),
      [-0.18, -1.02, -0.18], [0.18, -0.72, 0.32], 0.018, rockDark);
    legs.push(L);
  }
  const torso = pivot(hips, 0, 0, 0);
  // chest flattened where the emblem sits, so it is set into the rock rather than buried
  const cinderTorso = sub(0.06, rocky(union(0.12,
    ellipsoid([0, 0.0, 0], [0.29, 0.17, 0.22]),
    ellipsoid([0, 0.22, 0], [0.25, 0.24, 0.2]),
    ellipsoid([0, 0.52, 0], [0.47, 0.34, 0.3]),
    mirrorX(sphere([0.42, 0.68, 0], 0.16))), 61), cone([0, 0.55, 0.4], [0, 0.55, 0.6], 0.115));
  part(torso, cinderTorso, [-0.65, -0.25, -0.4], [0.65, 0.95, 0.4], 0.024, rock);
  const em = emblem(torso, 0.1, 0, 0.55, surfaceZ(cinderTorso, 0, 0.55) + 0.012);

  const arms = [], tips = [];
  for (const s of [1, -1]) {
    const A = pivot(torso, s * 0.47, 0.66, 0);
    part(A, rocky(union(0.05, sphere([0, 0, 0], 0.13), cone([0, 0, 0], [0, -0.4, 0], 0.11, 0.09)), 80 + s), [-0.2, -0.5, -0.2], [0.2, 0.17, 0.2], 0.018, rock);
    const E = pivot(A, 0, -0.4, 0);
    part(E, rocky(cone([0, 0.02, 0], [0, -0.32, 0], 0.095, 0.11), 82 + s), [-0.17, -0.4, -0.17], [0.17, 0.1, 0.17], 0.017, rock);
    const hand = part(E, rocky(union(0.04, ellipsoid([0, -0.38, 0.02], [0.13, 0.16, 0.11]), mirrorX(cone([0.04, -0.46, 0.04], [0.06, -0.53, 0.06], 0.035, 0.025))), 84 + s),
      [-0.2, -0.62, -0.15], [0.2, -0.18, 0.2], 0.014, rockDark);
    for (let k = 0; k < 3; k++) {
      const t = add(E, new THREE.SphereGeometry(0.03, 6, 4), tipMat, (k - 1) * 0.06, -0.52, 0.05);
      t.castShadow = false; tips.push(t);
    }
    arms.push({ A, E, hand });
  }
  // ---- flame skull head
  const head = pivot(torso, 0, 0.98, 0);
  // white-hot skull: lit so the sockets, cheekbones and jaw read, but self-glowing
  const coreMat = new THREE.MeshStandardMaterial({ color: 0x8a4a22, emissive: new THREE.Color(1.2, 0.5, 0.12), emissiveIntensity: 1, roughness: 0.55 });
  let skull = union(0.04,
    ellipsoid([0, 0.04, -0.01], [0.155, 0.19, 0.175]),
    mirrorX(sphere([0.085, -0.03, 0.115], 0.05)),
    cone([0, -0.06, 0.06], [0, -0.17, 0.085], 0.095, 0.06));
  skull = sub(0.02, skull, mirrorX(sphere([0.068, 0.035, 0.165], 0.052)));
  skull = sub(0.015, skull, cone([0, -0.02, 0.19], [0, -0.06, 0.2], 0.012, 0.025));
  skull = sub(0.01, skull, ellipsoid([0, -0.13, 0.15], [0.06, 0.012, 0.05]));
  const core = part(head, skull, [-0.2, -0.24, -0.22], [0.2, 0.26, 0.24], 0.009, coreMat);
  core.castShadow = false;
  const flameMats = [new THREE.Color(1.6, 0.5, 0.06), new THREE.Color(1.8, 1.0, 0.2), new THREE.Color(1.2, 0.25, 0.03)].map((c) =>
    new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false }));
  const flames = [];
  const fl = [[0, 0.16, -0.02, 0.2, 0.62, 0], [0.08, 0.1, 0.02, 0.12, 0.42, 1], [-0.08, 0.1, 0.02, 0.12, 0.42, 1], [0, 0.12, -0.08, 0.16, 0.5, 2], [0.05, 0.2, 0.04, 0.08, 0.34, 1], [-0.06, 0.18, -0.05, 0.09, 0.38, 0]];
  for (const [x, y, z, rr, h, m] of fl) {
    const f = new THREE.Mesh(new THREE.ConeGeometry(rr, h, 8, 1, true).translate(0, h / 2, 0), flameMats[m]);
    f.position.set(x, y, z);
    f.userData = { x, h, seed: rand(0, 10) };
    head.add(f); flames.push(f);
  }
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x120400 });
  const eyes = [];
  for (const s of [1, -1]) {
    const e = add(head, new THREE.SphereGeometry(0.04, 10, 8), eyeMat, s * 0.066, 0.03, 0.14, 1.2, 0.6, 0.5);
    e.rotation.z = s * 0.35; e.castShadow = false; eyes.push(e);
  }
  const mouth = add(head, new THREE.BoxGeometry(0.1, 0.02, 0.02), eyeMat, 0, -0.13, 0.14);
  mouth.castShadow = false;

  const r = { phase: 0, throwHand: 0 };
  return {
    key: 'cinder', root, body, emblems: [em.mat], height: 2.15, rock, headPivot: head, tips, arms,
    handWorld(i, out) { return arms[i].hand.getWorldPosition(out); },
    anim(st, dt) {
      const w = walk(r, st, dt, 1.2, 0.6, 0.45);
      const soak = st.soak || 0;
      legs[0].rotation.x = w.legA; legs[1].rotation.x = -w.legA;
      for (let i = 0; i < 2; i++) { arms[i].A.rotation.set((i ? 1 : -1) * w.armA, 0, (i ? -1 : 1) * 0.12); arms[i].E.rotation.x = -0.2; }
      torso.rotation.set(0.06 * w.b, 0, 0);
      hips.position.y = 1.0 + Math.abs(w.c) * 0.05 * w.b - soak * 0.05;
      if (st.flying) {
        legs[0].rotation.x = 0.15 + Math.sin(st.t * 3) * 0.05; legs[1].rotation.x = 0.05;
        arms[0].A.rotation.z = 0.5; arms[1].A.rotation.z = -0.5;
        torso.rotation.x = 0.25 * clamp(st.speed / 10, 0, 1);
      } else if (st.air) { legs[0].rotation.x = -0.4; legs[1].rotation.x = 0.2; }
      if (st.atk === 'throw') {
        const i = st.atkHand ?? 0, p = pulse(st.atkT);
        arms[i].A.rotation.set(-1.6 * p, 0, (i ? 1 : -1) * 0.2 * p);
        arms[i].E.rotation.x = -0.2 * (1 - p);
        torso.rotation.y = (i ? -0.35 : 0.35) * p;
      } else if (st.atk === 'ray') {
        for (let i = 0; i < 2; i++) { arms[i].A.rotation.set(-1.45, 0, (i ? 1 : -1) * 0.25); arms[i].E.rotation.x = -0.1; }
      } else if (st.atk === 'flare') {
        const p = pulse(st.atkT);
        for (let i = 0; i < 2; i++) { arms[i].A.rotation.set(-0.3 * p, 0, (i ? -1 : 1) * 1.4 * p); }
        torso.rotation.x = -0.25 * p;
      } else torso.rotation.y = 0;
      // his flair moves (st.cgA, from Player.updateCgrab): 1 holding someone in front of him, 2 arms
      // driven forward (the tackle, the dive, the throw), 3 heaved up overhead, 4 flung wide
      const ga = st.cgA | 0;
      if (ga) {
        for (let i = 0; i < 2; i++) {
          const s = i ? -1 : 1;
          if (ga === 1) { arms[i].A.rotation.set(-0.8, 0, -s * 0.28); arms[i].E.rotation.x = -0.55; }
          else if (ga === 2) { arms[i].A.rotation.set(-1.5, 0, -s * 0.12); arms[i].E.rotation.x = -0.1; }
          else if (ga === 3) { arms[i].A.rotation.set(-2.95, 0, s * 0.25); arms[i].E.rotation.x = -0.45; }
          else { arms[i].A.rotation.set(-0.25, 0, s * 1.3); arms[i].E.rotation.x = -0.25; }
        }
        if (ga === 2) torso.rotation.x += 0.3;
        if (ga === 3) torso.rotation.x -= 0.2;
      }
      // transformation cutscene: hunched over in the green glow, then rears back, flings his
      // arms wide and roars fire (the flame head is driven through st.flare)
      r.roar = 0;
      if (st.intro != null) {
        const u = st.intro, g = 1 - ss(0.2, 0.8, u);
        const rr = r.roar = ss(0.7, 0.95, u) * (1 - ss(2.0, 2.6, u));
        hips.position.y -= 0.08 * g;
        torso.rotation.x += 0.5 * g - 0.3 * rr;
        for (let i = 0; i < 2; i++) {
          const out = i ? -1 : 1;
          arms[i].A.rotation.x += -1.2 * g - 0.5 * rr;
          arms[i].A.rotation.z += -out * 0.5 * g + out * 1.35 * rr;
          arms[i].E.rotation.x += -1.1 * g - 0.2 * rr;
        }
        head.rotation.x = 0.35 * g - 0.5 * rr;
      }
      // SUPERNOVA (st.ult = seconds in): hunched drawing the heat in, rides the flame pillar up
      // with arms swept back, curls into a ball inside the star, flings himself wide as it
      // detonates, then drops into a three-point landing
      if (st.ult != null) {
        const u = st.ult;
        const gather = ss(0, 0.5, u) * (1 - ss(0.85, 1.0, u));
        const rise = ss(0.9, 1.2, u) * (1 - ss(2.1, 2.3, u));
        const curl = ss(2.15, 2.6, u) * (1 - ss(3.05, 3.15, u));
        const blast = ss(3.1, 3.2, u) * (1 - ss(3.5, 3.9, u));
        const land = ss(3.85, 3.97, u) * (1 - ss(4.3, 4.85, u));
        torso.rotation.x += 0.45 * gather + 0.75 * curl - 0.3 * blast + 0.5 * land;
        hips.position.y += -0.1 * gather - 0.35 * land;
        head.rotation.x = 0.4 * gather + 0.5 * curl - 0.45 * blast + 0.2 * land;
        for (let i = 0; i < 2; i++) {
          const out = i ? -1 : 1;
          arms[i].A.rotation.x += -0.9 * gather + 0.45 * rise - 1.6 * curl - 0.3 * blast + (i ? 0.9 : 0.2) * land;
          arms[i].A.rotation.z += -out * 0.3 * gather + out * 0.55 * rise + out * 0.15 * curl + out * 1.5 * blast + out * (i ? 0.25 : 0.7) * land;
          arms[i].E.rotation.x += -1.2 * gather - 0.2 * rise - 1.4 * curl;
        }
        legs[0].rotation.x += -0.15 * rise - 1.3 * curl + 0.25 * blast - 0.9 * land;
        legs[1].rotation.x += 0.1 * rise - 1.1 * curl - 0.25 * blast + 0.6 * land;
        if (blast > 0.5) r.roar = 1;
      } else if (st.intro == null) head.rotation.x = 0;
      // flame head: calm = low pilot light; angry = tall & bright
      const flare = clamp(st.flare, 0, 1) * (1 - soak * 0.7);
      const base = 0.45 + flare * 1.05;
      for (const f of flames) {
        const u = f.userData;
        const n = 0.85 + Math.sin(st.t * 17 + u.seed) * 0.12 + Math.sin(st.t * 29 + u.seed * 2) * 0.08;
        f.scale.set(0.9 + flare * 0.35, base * n * (1 - soak * 0.5), 0.9 + flare * 0.35);
        f.rotation.z = Math.sin(st.t * 7 + u.seed) * 0.12;
        f.rotation.x = -0.15 - clamp(st.speed / 20, 0, 0.6);
      }
      const bright = (0.85 + flare * 0.6) * (1 - soak * 0.65);
      coreMat.emissive.setRGB(0.95 * bright, (0.34 + flare * 0.25) * bright, 0.07 * bright);
      core.scale.set(1, 1 + Math.sin(st.t * 20) * 0.02, 1);
      mouth.scale.y = 0.6 + Math.abs(Math.sin(st.t * 9)) * 1.4 * (0.4 + flare);
      if (r.roar) mouth.scale.y = lerp(mouth.scale.y, 5.5, r.roar);
      for (const e of eyes) e.scale.y = 0.42 - flare * 0.1;
      // body embers
      rock.emissiveIntensity = (1.5 + Math.sin(st.t * 3) * 0.25 + flare * 0.6) * (1 - soak * 0.88);
      rockDark.emissiveIntensity = rock.emissiveIntensity * 0.55;
      const tipGlow = (1 + (st.charge || 0) * 3) * (1 - soak * 0.7);
      tipMat.color.setRGB(2.4 * tipGlow, 1.1 * tipGlow, 0.3 * tipGlow);
      for (const t of tips) t.scale.setScalar(1 + (st.charge || 0) * 1.2);
    },
  };
}

// ================================================================= QUADBRUTE
// Quadbrute's left-arm poses for wielding a tree: [upper-left, lower-left], each
// [shoulder pitch, shoulder roll, elbow]. Measured on the rig: at rest the fists are ~2.3 m
// apart with the trunk leaning ~25° back over his left shoulder.
const TREE_GRIP = {
  rest: [[-2.9, 0.35, -0.2], [-0.9, 0, -1.2]],
  windup: [[-3.3, 0.2, -0.1], [-2.2, 0.1, -0.9]],
  slam: [[-1.2, 0.2, 0], [-2.3, 0.05, -1.5]],
};

export function buildQuadbrute() {
  RES = 1.3;
  const root = new THREE.Group();
  const body = pivot(root);
  const skin = phys(0xa3342a, 'skin', 5, { roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.35, sheen: 0.2, sheenColor: new THREE.Color(0xff7060), normalScale: new THREE.Vector2(0.6, 0.6) });
  const skinDark = phys(0x7e241d, 'skin', 5, { roughness: 0.55, clearcoat: 0.2, clearcoatRoughness: 0.5, normalScale: new THREE.Vector2(0.6, 0.6) });
  const pants = fabric(0x18191d, 'denim', 5, { sheen: 0.25, sheenColor: new THREE.Color(0x3a3c44) });
  const panel = fabric(0x9a9ca3, 'knit', 6, { sheen: 0.5 });
  const beltMat = phys(0x2b2d31, 'metal', 3, { metalness: 0.6, roughness: 0.45, clearcoat: 0.3 });
  const bootMat = phys(0x26272b, 'carapace', 3, { roughness: 0.6, normalScale: new THREE.Vector2(0.4, 0.4) });
  const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.9, 0.3) });

  const hips = pivot(body, 0, 1.55, 0);
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.36, 0, 0);
    // thigh -> knee -> calf as one blended trouser leg with folds
    const leg = union(0.12,
      cone([0, 0.05, 0], [0, -0.72, 0.02], 0.3, 0.24),
      cone([0, -0.72, 0.02], [0, -1.3, 0.0], 0.24, 0.2),
      ellipsoid([0, -0.95, -0.08], [0.22, 0.25, 0.2]));
    part(L, bumpy(leg, 0.012, 7, 31 + s), [-0.36, -1.4, -0.36], [0.36, 0.2, 0.36], 0.026, pants);
    // lighter side panel running down the outside of the leg
    part(L, rbox([s * 0.255, -0.68, 0.01], [0.03, 0.6, 0.12], 0.025), [s * 0.2 - 0.1, -1.35, -0.16], [s * 0.3 + 0.1, 0, 0.18], 0.018, panel, { uv: 'box', uvScale: 3 });
    // heavy boot
    part(L, union(0.06, rbox([0, -1.42, 0.08], [0.2, 0.12, 0.33], 0.09), ellipsoid([0, -1.36, 0.28], [0.2, 0.12, 0.16]), cone([0, -1.25, -0.02], [0, -1.33, -0.02], 0.22)),
      [-0.26, -1.56, -0.3], [0.26, -1.15, 0.48], 0.022, bootMat, { uv: 'box', uvScale: 3 });
    legs.push(L);
  }
  // pelvis / trunks and belt with the emblem buckle
  part(hips, union(0.12, rbox([0, 0.02, 0], [0.5, 0.24, 0.31], 0.16)), [-0.58, -0.28, -0.38], [0.58, 0.32, 0.38], 0.026, pants);
  part(hips, rbox([0, 0.3, 0], [0.53, 0.08, 0.34], 0.06), [-0.6, 0.18, -0.4], [0.6, 0.42, 0.4], 0.02, beltMat, { uv: 'box', uvScale: 3 });
  const em = emblem(hips, 0.17, 0, 0.3, 0.345);
  const torso = pivot(hips, 0, 0.3, 0);
  // massive V-taper torso: obliques, ribcage, pecs, traps, delts, lats, abs, all blended
  const chest = union(0.18,
    ellipsoid([0, 0.42, 0], [0.52, 0.48, 0.34]),
    ellipsoid([0, 1.05, -0.02], [0.86, 0.48, 0.42]),
    mirrorX(ellipsoid([0.31, 1.06, 0.2], [0.33, 0.23, 0.2])),
    mirrorX(cone([0.12, 1.55, -0.1], [0.72, 1.38, -0.08], 0.22, 0.2)),
    mirrorX(sphere([0.94, 1.3, 0], 0.27)),
    mirrorX(sphere([0.78, 0.82, 0], 0.23)),
    mirrorX(ellipsoid([0.55, 0.75, -0.12], [0.22, 0.35, 0.22])));
  let abs = chest;
  for (let k = 0; k < 3; k++) abs = union(0.05, abs, mirrorX(ellipsoid([0.1, 0.72 - k * 0.19, 0.33 - k * 0.025], [0.09, 0.075, 0.06])));
  abs = sub(0.03, abs, cone([0, 0.35, 0.42], [0, 1.0, 0.47], 0.018));
  part(torso, bumpy(abs, 0.006, 9, 41), [-1.25, -0.05, -0.55], [1.25, 1.85, 0.62], 0.028, skin);
  // head: square jaw, heavy brow, flat nose, four eyes under the brow
  const head = pivot(torso, 0, 1.6, 0.1);
  let hf = union(0.08,
    ellipsoid([0, 0.08, -0.02], [0.23, 0.25, 0.24]),
    rbox([0, -0.1, 0.07], [0.21, 0.12, 0.15], 0.09),
    cone([-0.2, 0.17, 0.17], [0.2, 0.17, 0.17], 0.055),
    cone([0, 0.08, 0.2], [0, 0.0, 0.25], 0.04, 0.055),
    cone([0, -0.25, -0.05], [0, -0.08, 0.0], 0.24, 0.2));
  hf = sub(0.025, hf, mirrorX(sphere([0.085, 0.1, 0.235], 0.04)));
  hf = sub(0.025, hf, mirrorX(sphere([0.08, 0.025, 0.235], 0.035)));
  hf = sub(0.01, hf, ellipsoid([0, -0.1, 0.235], [0.1, 0.008, 0.04]));
  part(head, bumpy(hf, 0.004, 20, 43), [-0.32, -0.34, -0.3], [0.32, 0.36, 0.34], 0.014, skin);
  for (const [x, y] of [[-0.085, 0.1], [0.085, 0.1], [-0.08, 0.025], [0.08, 0.025]]) {
    const e = add(head, new THREE.SphereGeometry(0.032, 10, 8), eyeMat, x, y, 0.215, 1.3, 0.8, 0.6);
    e.castShadow = false;
  }

  // four arms: [upperL, upperR, lowerL, lowerR]; each limb sculpted once at unit scale
  const upperG = sculpt(bumpy(union(0.1, cone([0, 0.05, 0], [0, -0.72, 0], 0.25, 0.21), ellipsoid([0, -0.33, 0.07], [0.21, 0.27, 0.2]), ellipsoid([0, -0.3, -0.08], [0.2, 0.28, 0.18])), 0.006, 9, 51),
    [-0.32, -0.85, -0.32], [0.32, 0.32, 0.32], 0.026 * RES);
  const foreG = sculpt(bumpy(union(0.1, cone([0, 0.02, 0], [0, -0.58, 0], 0.24, 0.17), ellipsoid([0, -0.16, 0.03], [0.22, 0.24, 0.21])), 0.006, 9, 52),
    [-0.3, -0.7, -0.3], [0.3, 0.28, 0.3], 0.024 * RES);
  let fist = union(0.05, rbox([0, 0, 0], [0.18, 0.17, 0.2], 0.12));
  for (let f = 0; f < 4; f++) fist = union(0.03, fist, cone([-0.15, -0.12, 0.17 - f * 0.105], [0.15, -0.12, 0.17 - f * 0.105], 0.065), sphere([0.17, -0.06, 0.17 - f * 0.105], 0.07));
  fist = union(0.04, fist, cone([0.0, 0.08, 0.18], [0.14, -0.02, 0.24], 0.07, 0.06));
  const fistG = sculpt(fist, [-0.3, -0.3, -0.3], [0.3, 0.3, 0.38], 0.02 * RES, { uv: 'box', uvScale: 3 });
  const arms = [];
  const mkArm = (s, y, x, scale) => {
    const A = pivot(torso, s * x, y, 0);
    const up = new THREE.Mesh(upperG, skin); up.scale.setScalar(scale); up.castShadow = up.receiveShadow = true; A.add(up);
    const E = pivot(A, 0, -0.78 * scale, 0);
    const fo = new THREE.Mesh(foreG, skin); fo.scale.setScalar(scale); fo.castShadow = fo.receiveShadow = true; E.add(fo);
    const F = new THREE.Mesh(fistG, skinDark);
    F.position.set(0, -0.75 * scale, 0.03); F.scale.set(scale * s, scale, scale); F.castShadow = F.receiveShadow = true;
    E.add(F);
    return { A, E, F, s, rest: s * 0.32 };
  };
  arms.push(mkArm(1, 1.32, 0.98, 1), mkArm(-1, 1.32, 0.98, 1), mkArm(1, 0.82, 0.8, 0.84), mkArm(-1, 0.82, 0.8, 0.84));
  RES = 1;

  const r = { phase: 0, lastStep: 0 };
  return {
    key: 'quad', root, body, emblems: [em.mat], height: 3.6, arms,
    fistWorld(i, out) { return arms[i].F.getWorldPosition(out); },
    anim(st, dt) {
      const w = walk(r, st, dt, 0.85, 0.5, 0.35);
      legs[0].rotation.x = w.legA; legs[1].rotation.x = -w.legA;
      const step = Math.sign(Math.sin(r.phase));
      if (step !== r.lastStep && w.b > 0.3 && !st.air) { r.lastStep = step; st.onStep && st.onStep(); }
      for (let i = 0; i < 4; i++) {
        const a = arms[i];
        const sw = (i % 2 ? 1 : -1) * w.armA * (i < 2 ? 1 : 0.6) * -1;
        a.A.rotation.set(sw, 0, a.rest + (i < 2 ? 0.05 : 0.15) * a.s);
        a.E.rotation.x = -0.35;
      }
      hips.position.y = 1.55 + Math.abs(w.c) * 0.08 * w.b - (st.squash || 0) * 0.4;
      torso.rotation.set(0.08 * w.b, 0, 0);
      body.scale.set(1 + (st.squash || 0) * 0.08, 1 - (st.squash || 0) * 0.08, 1 + (st.squash || 0) * 0.08);
      if (st.air) {
        legs[0].rotation.x = -0.5; legs[1].rotation.x = 0.35;
        for (let i = 0; i < 4; i++) arms[i].A.rotation.set(-0.4, 0, arms[i].s * (i < 2 ? 1.2 : 0.8));
      }
      const atk = st.atk, p = pulse(st.atkT);
      if (atk === 'punch') {
        const a = arms[st.atkArm ?? 0];
        a.A.rotation.set(-1.55 * p, 0, a.rest - a.s * 0.25 * p);
        a.E.rotation.x = -0.35 * (1 - p);
        torso.rotation.y = (a.s > 0 ? 0.3 : -0.3) * p;
      } else if (atk === 'clap') {
        const t = st.atkT;
        const open = t < 0.55 ? t / 0.55 : 1 - (t - 0.55) / 0.45;
        for (const a of arms) {
          a.A.rotation.set(-1.45, a.s * (-0.2 + 1.0 * open) * -1, a.rest * 0.3);
          a.E.rotation.x = -0.15;
        }
        torso.rotation.y = 0;
      } else torso.rotation.y = 0;
      if (st.holding === 'enemy') {
        for (const i of [2, 3]) { arms[i].A.rotation.set(-1.3, 0, arms[i].s * -0.3); arms[i].E.rotation.x = -0.5; }
      } else if (st.holding === 'tree') {
        // the trunk is gripped in his two LEFT fists (upper-left high, lower-left at the chest);
        // player.js lays the tree along the line between them, so the hands drive the tree.
        // A swing goes rest → wind-up (both raised, trunk far back) → slam (the upper fist drives
        // forward and down past the lower one) → hold → back to rest.
        const P = TREE_GRIP, t = atk === 'swing' ? st.atkT : 0;
        let from = P.rest, to = P.rest, k = 0;
        if (t > 0 && t < 0.4) { from = P.rest; to = P.windup; k = ss(0, 0.4, t); }
        else if (t >= 0.4 && t < 0.6) { from = P.windup; to = P.slam; k = ss(0.4, 0.6, t); }
        else if (t >= 0.6 && t < 0.8) { from = to = P.slam; }
        else if (t >= 0.8) { from = P.slam; to = P.rest; k = ss(0.8, 1, t); }
        [0, 2].forEach((i, j) => {
          const a = from[j], b = to[j];
          arms[i].A.rotation.set(lerp(a[0], b[0], k), 0, lerp(a[1], b[1], k));
          arms[i].E.rotation.x = lerp(a[2], b[2], k);
        });
        // the free right arms brace in a guard, and join the slam
        const slamK = t >= 0.4 ? ss(0.4, 0.6, t) * (1 - ss(0.8, 1, t)) : 0;
        for (const i of [1, 3]) { arms[i].A.rotation.set(lerp(-1.1, -0.6, slamK), 0, arms[i].rest * 0.6); arms[i].E.rotation.x = -0.9; }
        torso.rotation.x += 0.25 * slamK - 0.12 * (t > 0 && t < 0.4 ? ss(0, 0.4, t) : 0);
      } else if (st.holding === 'car') {
        for (const i of [0, 1]) { arms[i].A.rotation.set(-2.9, 0, arms[i].s * 0.25); arms[i].E.rotation.x = 0; }
        for (const i of [2, 3]) { arms[i].A.rotation.set(-2.6, 0, arms[i].s * 0.5); arms[i].E.rotation.x = -0.1; }
      }
      if (atk === 'throw') {
        for (const a of arms) { a.A.rotation.set(-2.6 + 1.6 * st.atkT, 0, a.rest); a.E.rotation.x = 0; }
      } else if (atk === 'smash') {
        // four-fist hammer: wind up high, then drive everything down
        const t = st.atkT, up = t < 0.4 ? t / 0.4 : 1, down = clamp((t - 0.4) / 0.18, 0, 1);
        const x = lerp(lerp(-1.2, -2.9, up), -0.7, down);
        for (const a of arms) { a.A.rotation.set(x, 0, a.rest * 0.35); a.E.rotation.x = -0.2 * (1 - down); }
        torso.rotation.x += -0.2 * up * (1 - down) + 0.3 * down;
      }
      if (st.cling) {
        // hanging on a building's face (about his radius out from it): the upper pair reaches
        // overhead and the lower pair to shoulder height, arms near straight so the fists land on
        // the wall's surface rather than inside it; feet braced against it, a slow sway
        const sw = Math.sin((st.t || 0) * 2.2) * 0.04;
        // climbing (st.climb runs while he moves): the hands walk up the face in diagonal pairs
        const cl = st.climb || 0, step = (a) => Math.sin(cl + (arms.indexOf(a) % 3 === 0 ? 0 : Math.PI));
        torso.rotation.x = 0.3;
        torso.rotation.y = 0;
        hips.position.y = 1.55;
        arms.forEach((a, i) => {
          const up = i < 2;
          a.A.rotation.set((up ? -3.05 + sw : -2.8 - sw) + 0.3 * step(a), 0, a.s * (up ? 0.32 : 0.45));
          a.E.rotation.x = up ? -0.1 : -0.25;
        });
        legs[0].rotation.x = -0.8 + sw + 0.3 * Math.sin(cl); legs[1].rotation.x = -0.55 - sw - 0.3 * Math.sin(cl);
      } else if (st.plunge) {
        // plunging: all four fists clasped overhead, knees up, ready to hammer down
        arms.forEach((a, i) => { const up = i < 2; a.A.rotation.set(up ? -2.95 : -2.55, 0, -a.s * (up ? 0.28 : 0.1)); a.E.rotation.x = -0.3; });
        legs[0].rotation.x = -0.9; legs[1].rotation.x = -0.4;
        torso.rotation.x += 0.15;
      }
      // transformation cutscene: hunched, then rears up flexing all four arms with a bellow,
      // then swings them round in front for a thunderclap
      if (st.intro != null) {
        const u = st.intro, g = 1 - ss(0.15, 0.65, u);
        const flex = ss(0.6, 0.85, u) * (1 - ss(1.35, 1.5, u));
        const clap = ss(1.35, 1.5, u) * (1 - ss(2.2, 2.75, u));
        const open = 1 - ss(1.5, 1.64, u);
        torso.rotation.x += 0.4 * g - 0.22 * flex + 0.1 * clap;
        hips.position.y -= 0.12 * g;
        head.rotation.x = 0.3 * g - 0.5 * flex;
        arms.forEach((a, i) => {
          const up = i < 2;
          a.A.rotation.x += -0.35 * g + (up ? -0.2 : -0.6) * flex;
          a.A.rotation.z += a.s * (up ? 1.9 : 0.9) * flex;
          a.E.rotation.x += (up ? -1.5 : -1.2) * flex;
          if (clap > 0) {
            a.A.rotation.x = lerp(a.A.rotation.x, up ? -1.45 : -1.2, clap);
            a.A.rotation.y = lerp(a.A.rotation.y, a.s * (0.2 - open), clap);
            a.A.rotation.z = lerp(a.A.rotation.z, a.rest * 0.3, clap);
            a.E.rotation.x = lerp(a.E.rotation.x, -0.15, clap);
          }
        });
      }
      // EARTHBREAKER (st.ult = seconds in): squats with all four arms up, launches with knees
      // tucked, clasps all four fists high overhead at the top of the leap, then lands in a deep
      // crouch with his fists driven into the street
      if (st.ult != null) {
        const u = st.ult;
        const wind = ss(0, 0.4, u) * (1 - ss(0.75, 0.85, u));
        const leap = ss(0.8, 0.95, u) * (1 - ss(1.85, 2.0, u));
        const apex = ss(1.85, 2.05, u) * (1 - ss(2.45, 2.55, u));
        const smash = ss(2.5, 2.56, u) * (1 - ss(3.6, 4.5, u));
        hips.position.y += -0.5 * wind - 0.75 * smash + 0.1 * apex;
        torso.rotation.x += 0.2 * wind + 0.35 * leap - 0.25 * apex + 0.75 * smash;
        head.rotation.x = -0.3 * wind + 0.2 * leap - 0.35 * apex + 0.4 * smash;
        legs[0].rotation.x += -0.6 * wind - 1.0 * leap - 0.3 * apex - 0.9 * smash;
        legs[1].rotation.x += -0.6 * wind - 0.6 * leap - 0.2 * apex + 0.45 * smash;
        arms.forEach((a, i) => {
          const up = i < 2;
          a.A.rotation.x += (up ? -2.6 : -1.9) * wind + 0.6 * leap;
          a.A.rotation.z += a.s * (up ? 0.3 : 0.6) * wind + a.s * 0.6 * leap;
          a.E.rotation.x += -0.4 * wind;
          if (apex > 0) {
            a.A.rotation.x = lerp(a.A.rotation.x, up ? -2.95 : -2.55, apex);
            a.A.rotation.z = lerp(a.A.rotation.z, -a.s * (up ? 0.28 : 0.1), apex);
            a.E.rotation.x = lerp(a.E.rotation.x, -0.3, apex);
          }
          if (smash > 0) {
            a.A.rotation.x = lerp(a.A.rotation.x, up ? -0.95 : -0.7, smash);
            a.A.rotation.z = lerp(a.A.rotation.z, a.s * (up ? 0.35 : 0.65), smash);
            a.E.rotation.x = lerp(a.E.rotation.x, -0.2, smash);
          }
        });
      } else if (st.intro == null) head.rotation.x = 0;
    },
  };
}

// ================================================================= VELOCIRAZOR
export function buildVelocirazor() {
  const root = new THREE.Group();
  const body = pivot(root);
  const blue = phys(0x163a86, 'carapace', 3, { roughness: 0.35, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08, normalScale: new THREE.Vector2(0.25, 0.25) });
  const black = phys(0x0a0b12, 'carapace', 3, { roughness: 0.4, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1, normalScale: new THREE.Vector2(0.25, 0.25) });
  const stripe = phys(0xdce8f2, null, 1, { roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.1 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0x050608, roughness: 0.05, metalness: 0.9, envMap: G.envMap, envMapIntensity: 1.5 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 1.8, 2.6) });
  const glowBlue = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 1.0, 2.8) });

  const hips = pivot(body, 0, 0.92, 0);
  part(hips, union(0.06, ellipsoid([0, 0, 0], [0.19, 0.16, 0.22]), cone([0, 0.01, -0.1], [0, 0.02, -0.25], 0.12, 0.1)), [-0.24, -0.2, -0.32], [0.24, 0.2, 0.26], 0.012, black);
  // tail: chain of segments straight out the back
  const tail = [];
  let tp = hips;
  for (let k = 0; k < 5; k++) {
    const seg = pivot(tp, 0, k === 0 ? 0.02 : 0, k === 0 ? -0.18 : -0.26);
    const rr = 0.11 * (1 - k * 0.17);
    part(seg, cone([0, 0, 0.02], [0, 0, -0.28], rr, rr * 0.8), [-rr - 0.02, -rr - 0.02, -0.32], [rr + 0.02, rr + 0.02, 0.06], Math.max(0.008, rr * 0.12), k % 2 ? black : blue);
    tail.push(seg); tp = seg;
  }
  add(tp, new THREE.ConeGeometry(0.035, 0.2, 6).rotateX(-Math.PI / 2), blue, 0, 0, -0.32);
  // legs (digitigrade) ending in rolling balls
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.15, -0.02, 0);
    // powerful raptor thigh: a drumstick of muscle tapering to the knee
    part(L, union(0.06, ellipsoid([0, -0.1, 0.02], [0.12, 0.17, 0.14]), cone([0, -0.05, 0.03], [0, -0.36, 0.11], 0.1, 0.06)), [-0.16, -0.42, -0.14], [0.16, 0.1, 0.2], 0.011, blue);
    const K = pivot(L, 0, -0.38, 0.12);
    part(K, union(0.03, sphere([0, 0, 0], 0.065), cone([0, 0, 0], [0, -0.38, -0.12], 0.06, 0.045)), [-0.1, -0.45, -0.18], [0.1, 0.08, 0.08], 0.009, black);
    const ball = new THREE.Group(); ball.position.set(0, -0.4, -0.1); K.add(ball);
    add(ball, new THREE.SphereGeometry(0.13, 14, 12), black);
    const band = add(ball, new THREE.TorusGeometry(0.132, 0.018, 6, 20), glowBlue);
    band.rotation.y = Math.PI / 2; band.castShadow = false;
    legs.push({ L, K, ball });
  }
  // torso leaning forward
  const torso = pivot(hips, 0, 0.05, 0);
  torso.rotation.x = 0.55;
  // sleek torso with a keeled chest and shoulder blades
  const veloTorso = union(0.08, cone([0, 0.08, 0], [0, 0.56, 0.01], 0.17, 0.19), ellipsoid([0, 0.4, 0.06], [0.2, 0.2, 0.15]), mirrorX(ellipsoid([0.1, 0.45, -0.1], [0.1, 0.14, 0.07])), cone([0, 0.5, 0], [0, 0.66, 0.02], 0.1, 0.08));
  part(torso, veloTorso, [-0.26, -0.12, -0.24], [0.26, 0.75, 0.25], 0.011, blue);
  // backward-pointing chevron stripes across the chest, seated on the sculpted surface
  for (let k = 0; k < 3; k++) for (const s of [1, -1]) {
    const y = 0.18 + k * 0.1;
    const sb = add(torso, new THREE.BoxGeometry(0.2, 0.035, 0.02), stripe, s * 0.1, y, surfaceZ(veloTorso, s * 0.1, y) + 0.004);
    sb.rotation.z = s * 0.55; sb.rotation.y = s * 0.45;
  }
  const em = emblem(torso, 0.075, 0, 0.5, surfaceZ(veloTorso, 0, 0.5) + 0.012);
  const neck = pivot(torso, 0, 0.62, 0.02);
  const head = pivot(neck, 0, 0.1, 0);
  head.rotation.x = -0.45;
  // raptor skull: domed cranium, long snout, cheek muscles, brow ridges, crest
  let rh = union(0.05,
    ellipsoid([0, 0.05, 0.0], [0.13, 0.13, 0.15]),
    cone([0, 0.05, 0.05], [0, 0.0, 0.36], 0.11, 0.055),
    mirrorX(ellipsoid([0.08, -0.01, 0.06], [0.06, 0.07, 0.09])),
    mirrorX(cone([0.06, 0.12, 0.12], [0.075, 0.1, 0.26], 0.022, 0.012)));
  rh = sub(0.012, rh, mirrorX(ellipsoid([0.07, -0.02, 0.24], [0.05, 0.008, 0.14])));
  rh = sub(0.008, rh, mirrorX(sphere([0.025, 0.03, 0.4], 0.012)));
  part(head, rh, [-0.2, -0.16, -0.2], [0.2, 0.22, 0.45], 0.008, blue);
  part(head, union(0.03, cone([0, 0.17, 0.12], [0, 0.19, -0.12], 0.025, 0.018), cone([0, 0.19, -0.12], [0, 0.12, -0.2], 0.018, 0.01)), [-0.06, 0.06, -0.25], [0.06, 0.24, 0.17], 0.007, black);
  for (const s of [1, -1]) {
    const e = add(head, new THREE.SphereGeometry(0.026, 10, 8), eyeMat, s * 0.072, 0.075, 0.2, 1.4, 0.6, 1);
    e.castShadow = false;
  }
  const visor = pivot(head, 0, 0.12, 0.08);
  add(visor, new THREE.SphereGeometry(0.17, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), visorMat, 0, -0.02, 0.03, 0.98, 0.7, 1.55);
  // arms with claws
  const arms = [];
  for (const s of [1, -1]) {
    const A = pivot(torso, s * 0.21, 0.5, 0.02);
    // wiry forearm with a bent elbow and a small grasping hand
    part(A, union(0.03, sphere([0, 0, 0], 0.06), cone([0, 0, 0], [0, -0.16, -0.03], 0.055, 0.042), cone([0, -0.16, -0.03], [0, -0.29, 0.02], 0.042, 0.03), ellipsoid([0, -0.31, 0.03], [0.035, 0.03, 0.04])),
      [-0.09, -0.37, -0.1], [0.09, 0.08, 0.09], 0.008, black);
    const F = pivot(A, 0, -0.3, 0);
    for (let k = -1; k <= 1; k++) {
      const c = add(F, new THREE.ConeGeometry(0.018, 0.1, 4), stripe, k * 0.03, -0.04, 0.03);
      c.rotation.x = Math.PI - 0.4;
    }
    arms.push(A);
  }

  const r = { phase: 0, roll: 0, fidget: 0, visor: 0 };
  return {
    key: 'velo', root, body, emblems: [em.mat], height: 1.6, torso,
    emblemWorld(out) { return em.group.getWorldPosition(out); },
    anim(st, dt) {
      const sp = st.speed;
      r.phase += dt * (sp < 1 ? 0 : Math.min(4 + sp * 0.55, 26));
      const b = clamp(sp / 3, 0, 1);
      const s = Math.sin(r.phase), c = Math.cos(r.phase);
      legs[0].L.rotation.x = s * 0.9 * b; legs[1].L.rotation.x = -s * 0.9 * b;
      legs[0].K.rotation.x = Math.max(0, c) * 0.8 * b; legs[1].K.rotation.x = Math.max(0, -c) * 0.8 * b;
      r.roll += dt * sp / 0.13;
      for (const l of legs) l.ball.rotation.x = r.roll;
      const lean = clamp(sp / 35, 0, 1);
      torso.rotation.x = 0.55 + lean * 0.5;
      hips.position.y = 0.92 - lean * 0.08 + Math.abs(c) * 0.03 * b;
      // restless idle: weight shifts, tail flicks, head darts
      r.fidget += dt;
      const idle = 1 - b;
      hips.position.x = Math.sin(r.fidget * 2.3) * 0.04 * idle;
      body.rotation.z = Math.sin(r.fidget * 2.3) * 0.05 * idle;
      neck.rotation.y = Math.sin(r.fidget * 1.7) * 0.5 * idle + Math.sin(r.fidget * 7.1) * 0.08 * idle;
      tail.forEach((seg, k) => {
        seg.rotation.y = Math.sin(r.fidget * (idle > 0.5 ? 4 : 9) - k * 0.7) * (0.12 + idle * 0.15);
        seg.rotation.x = -0.05 + lean * 0.06 + (k === 0 ? 0.1 : 0);
      });
      if (idle > 0.5 && Math.sin(r.fidget * 0.9) > 0.97) tail[0].rotation.y += 0.6; // sudden flick
      arms[0].rotation.set(-0.5 - s * 0.6 * b, 0, 0.15); arms[1].rotation.set(-0.5 + s * 0.6 * b, 0, -0.15);
      if (st.atk === 'strike') { const p = pulse(st.atkT); arms[1].rotation.set(-1.6 * p - 0.3, 0, -0.3); arms[0].rotation.set(-1.2 * p, 0, 0.4); }
      if (st.air) { legs[0].L.rotation.x = -0.8; legs[1].L.rotation.x = -0.3; }
      // visor slides down at speed
      r.visor = lerp(r.visor, sp > 9 || st.atk ? 1 : 0, 1 - Math.exp(-dt * 10));
      visor.rotation.x = -1.1 * (1 - r.visor);
      visor.position.y = 0.12 + (1 - r.visor) * 0.03;
      head.rotation.x = -0.45 - lean * 0.35;
      // transformation cutscene: coiled low, a blur-spin on the spot, a skid to a stop facing
      // the camera, visor snaps down and he screeches with claws out
      if (st.intro != null) {
        const u = st.intro, g = 1 - ss(0.15, 0.6, u);
        const spin = ss(0.6, 1.0, u);
        const rr = ss(1.0, 1.12, u) * (1 - ss(1.9, 2.4, u));
        const v = ss(1.0, 1.1, u);
        body.rotation.y = (spin * Math.PI * 2) % (Math.PI * 2);
        if (spin > 0 && spin < 1) r.roll += dt * 40;
        hips.position.y -= 0.06 * g;
        torso.rotation.x += 0.35 * g - 0.3 * rr;
        head.rotation.x += -0.55 * rr;
        neck.rotation.y *= 1 - ss(0, 0.3, u) * (1 - ss(2.0, 2.4, u));
        for (const l of legs) { l.L.rotation.x += -0.35 * g; l.K.rotation.x += 0.7 * g; }
        arms[0].rotation.x += 0.8 * g - 0.9 * rr; arms[0].rotation.z += 0.7 * rr;
        arms[1].rotation.x += 0.8 * g - 0.9 * rr; arms[1].rotation.z -= 0.7 * rr;
        tail.forEach((seg, k) => { seg.rotation.y += Math.sin(u * 14 - k * 0.8) * 0.35 * rr; seg.rotation.x -= 0.12 * rr; });
        r.visor = v;
        visor.rotation.x = -1.1 * (1 - v);
        visor.position.y = 0.12 + (1 - v) * 0.03;
      }
      // STOPWATCH (st.ult = seconds in): coils low and still as the visor snaps down, then the
      // blur (st.speed drives the sprint), then a wide-armed skid to a stop as time resumes
      if (st.ult != null) {
        const u = st.ult;
        const crouch = ss(0, 0.35, u) * (1 - ss(0.75, 0.85, u));
        const skid = ss(2.8, 2.9, u) * (1 - ss(3.6, 4.1, u));
        hips.position.y -= 0.12 * crouch + 0.1 * skid;
        torso.rotation.x += 0.35 * crouch - 0.25 * skid;
        for (const l of legs) { l.L.rotation.x += -0.5 * crouch - 0.3 * skid; l.K.rotation.x += 0.9 * crouch + 0.5 * skid; }
        arms[0].rotation.x += 0.6 * crouch - 0.4 * skid; arms[0].rotation.z += 0.9 * skid;
        arms[1].rotation.x += 0.6 * crouch - 0.4 * skid; arms[1].rotation.z -= 0.9 * skid;
        neck.rotation.y *= 1 - Math.max(crouch, skid);
        tail.forEach((seg, k) => { seg.rotation.y += Math.sin(u * 12 - k * 0.8) * 0.3 * skid; });
        const v = ss(0.2, 0.32, u) * (1 - ss(3.5, 3.7, u));
        r.visor = v;
        visor.rotation.x = -1.1 * (1 - v);
        visor.position.y = 0.12 + (1 - v) * 0.03;
      }
    },
  };
}

// ================================================================= SHARDJAW
export function buildShardjaw() {
  const root = new THREE.Group();
  const body = pivot(root);
  // Deep emerald-teal transmissive crystal: flat-shaded so every cut facet catches its own highlight.
  const crystal = new THREE.MeshPhysicalMaterial({
    color: 0x2fc79c, emissive: 0x04503a, emissiveIntensity: 0.9, roughness: 0.05, metalness: 0,
    transmission: 0.85, thickness: 1.2, ior: 1.6, attenuationColor: new THREE.Color(0x03684c), attenuationDistance: 0.7,
    specularIntensity: 1, flatShading: true, envMap: G.envMap, envMapIntensity: 1.4,
  });
  const crystalDeep = crystal.clone(); crystalDeep.attenuationColor.set(0x04503e); crystalDeep.attenuationDistance = 0.35;
  const suit = fabric(0x0e1011, 'knit', 4, { sheen: 0.6, sheenColor: new THREE.Color(0x30443a) });
  const white = std(0xe8ece9, { roughness: 0.5 });
  const accent = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2.2, 0.9) });
  const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 3, 1.8) });
  const crackMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.6, 2.4), transparent: true, opacity: 0 });
  // glowing seams where crystal meets suit, and the dim inner cores seen through the big facets
  const seamMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 1.9, 1.3) });
  const coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.08, 0.75, 0.5) });
  const glowPart = (parent, geo, x, y, z, sx = 0.42, sy = 0.6, sz = 0.42) => { const m = add(parent, geo, coreMat, x, y, z, sx, sy, sz); m.castShadow = false; return m; };
  // jagged closed seam ring (a crack of light) around a part at height y
  const seam = (parent, y, rx, rz, seed, n = 22) => {
    const r = lcg(seed), pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, k = 1 + r() * 0.05;
      pts.push(new THREE.Vector3(Math.cos(a) * rx * k, y + r() * 0.022, Math.sin(a) * rz * k));
    }
    const m = add(parent, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0), n * 4, 0.0065, 4, true), seamMat);
    m.castShadow = false;
    return m;
  };

  // ---- hips & legs: long faceted limbs
  const hips = pivot(body, 0, 1.12, 0);
  add(hips, gem(0.22, 0.12, 0.16, { bot: 0.65, seed: 1 }), crystal, 0, -0.03, 0);
  add(hips, new THREE.CylinderGeometry(0.245, 0.225, 0.2, 10), suit, 0, 0.03, 0);
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.14, -0.06, 0);
    const thigh = gem(0.105, 0.25, 0.11, { top: 1.12, bot: 0.8, seed: 10 + s });
    add(L, thigh, crystal, 0, -0.26, 0);
    glowPart(L, thigh, 0, -0.26, 0);
    add(L, gem(0.08, 0.07, 0.09, { c: 0.45, seed: 12 + s }), crystalDeep, 0, -0.55, 0.03);
    add(L, gem(0.085, 0.21, 0.09, { top: 0.95, bot: 0.8, seed: 14 + s }), crystal, 0, -0.79, 0);
    add(L, gem(0.095, 0.055, 0.16, { top: 0.75, c: 0.4, seed: 16 + s }), crystalDeep, 0, -1.01, 0.06);
    legs.push(L);
  }

  // ---- torso: V-tapered crystal yoke under a narrow-waisted suit
  const torso = pivot(hips, 0, 0.05, 0);
  add(torso, gem(0.42, 0.42, 0.24, { top: 1, bot: 0.42, c: 0.28, seed: 20 }), crystal, 0, 0.48, 0);
  // close-fitting suit over the crystal chest: black with sculpted white side sections and green accents
  const shardSuit = bumpy(union(0.08, ellipsoid([0, 0.5, 0], [0.39, 0.25, 0.26]), ellipsoid([0, 0.26, 0], [0.25, 0.2, 0.21])), 0.004, 14, 91);
  part(torso, shardSuit, [-0.5, 0.02, -0.36], [0.5, 0.82, 0.36], 0.014, suit);
  for (const s of [1, -1]) {
    part(torso, rbox([s * 0.375, 0.45, 0], [0.032, 0.22, 0.16], 0.03, [0, 0, s * 0.2]), [s * 0.375 - 0.15, 0.17, -0.22], [s * 0.375 + 0.15, 0.73, 0.22], 0.012, white, { uv: 'box' });
    const a = add(torso, new THREE.BoxGeometry(0.02, 0.4, 0.02), accent, s * 0.19, 0.46, surfaceZ(shardSuit, s * 0.19, 0.46));
    a.castShadow = false;
  }
  const em = emblem(torso, 0.1, 0, 0.56, surfaceZ(shardSuit, 0, 0.56) + 0.012);
  seam(torso, 0.09, 0.235, 0.215, 21);
  // big cut-stone pauldrons with a glowing core inside
  for (const s of [1, -1]) {
    const pg = gem(0.2, 0.12, 0.19, { top: 0.72, c: 0.4, seed: 30 + s });
    const p = add(torso, pg, crystal, s * 0.53, 0.9, 0); p.rotation.z = -s * 0.32;
    const g = glowPart(torso, pg, s * 0.53, 0.9, 0); g.rotation.z = -s * 0.32;
  }

  // ---- head: one cut gem with a hard overhanging brow, slit eyes and a squared jaw
  const head = pivot(torso, 0, 1.0, 0);
  head.scale.setScalar(1.15);
  add(head, gem(0.065, 0.08, 0.065, { seed: 59 }), crystalDeep, 0, -0.07, 0);
  seam(head, -0.11, 0.082, 0.078, 58, 16);
  // hard planes only: small chamfers, little jitter, everything tapering to edges and points
  const sharp = { c: 0.12, jit: 0.025 };
  add(head, gem(0.115, 0.13, 0.125, { ...sharp, top: 0.6, bot: 0.95, tipTop: 0.045, seed: 60 }), crystal, 0, 0.13, -0.01);
  // squared jaw that narrows hard to a chiselled chin
  add(head, gem(0.105, 0.05, 0.1, { ...sharp, top: 1.05, bot: 0.55, seed: 62 }), crystalDeep, 0, -0.005, 0.035);
  const chin = add(head, gem(0.045, 0.022, 0.03, { ...sharp, bot: 0.7, seed: 63 }), crystalDeep, 0, -0.04, 0.09);
  chin.rotation.x = 0.25;
  // thin nose ridge
  add(head, gem(0.013, 0.032, 0.02, { ...sharp, tipBot: 0.01, seed: 64 }), crystalDeep, 0, 0.1, 0.125);
  for (const s of [1, -1]) {
    // brow: two slabs meeting low in the middle (a permanent scowl), overhanging the eyes
    const b = add(head, gem(0.06, 0.022, 0.045, { ...sharp, bot: 0.65, seed: 65 + s }), crystalDeep, s * 0.052, 0.166, 0.1);
    b.rotation.set(-0.32, 0, s * 0.2);
    // high cheekbones: flat blades swept down and back along the side of the face
    const ck = add(head, gem(0.03, 0.018, 0.045, { ...sharp, tipBot: 0.015, seed: 67 + s }), crystalDeep, s * 0.088, 0.08, 0.05);
    ck.rotation.set(0.25, -s * 0.5, s * 0.45);
    const e = add(head, new THREE.BoxGeometry(0.07, 0.012, 0.03), eyeMat, s * 0.058, 0.137, 0.118);
    e.rotation.z = s * 0.2; e.castShadow = false;
  }

  // ---- spine: a staggered row of shard fins down the back (these break off under sonic damage)
  const crest = [];
  for (let i = 0; i < 6; i++) {
    const k = 1.15 - i * 0.1, side = i % 2 ? 1 : -1;
    const f = add(torso, gem(0.022, 0.09 * k, 0.06 * k, { tipTop: 0.17 * k, c: 0.3, seed: 70 + i }), crystal,
      side * 0.035, 0.92 - i * 0.13, -0.2 - (i < 2 ? 0.03 : 0));
    f.rotation.set(-0.95 - i * 0.05, 0, side * 0.12);
    crest.push(f);
  }

  // ---- arms: long, ending in oversized faceted gauntlets and three-clawed hands
  const arms = [];
  for (const s of [1, -1]) {
    const A = pivot(torso, s * 0.55, 0.82, 0);
    seam(A, -0.06, 0.098, 0.098, 40 + s, 14);
    add(A, gem(0.085, 0.24, 0.085, { top: 1.1, bot: 0.85, seed: 41 + s }), crystal, 0, -0.26, 0);
    const E = pivot(A, 0, -0.5, 0);
    add(E, gem(0.07, 0.06, 0.075, { c: 0.45, seed: 43 + s }), crystalDeep, 0, -0.01, 0);
    const gg = gem(0.15, 0.26, 0.14, { top: 0.72, bot: 1.1, c: 0.3, seed: 45 + s });
    add(E, gg, crystal, 0, -0.27, 0);
    glowPart(E, gg, 0, -0.27, 0);
    add(E, gem(0.07, 0.055, 0.08, { c: 0.4, seed: 47 + s }), crystalDeep, 0, -0.6, 0);
    // two claws on the outer edge of the palm plus an opposed thumb claw; all curl toward the body
    const claws = [[0, -0.64, -0.035, 0], [0, -0.64, 0.035, 0], [-s * 0.035, -0.6, 0.075, 1]];
    claws.forEach(([x, y, z, thumb], i) => {
      const K = pivot(E, x, y, z);
      K.rotation.set(thumb ? -0.75 : 0, 0, -s * (thumb ? 0.15 : 0.32));
      add(K, gem(0.022, 0.06, 0.022, { c: 0.4, seed: 50 + i * 3 + s }), crystalDeep, 0, -0.06, 0);
      const T = pivot(K, 0, -0.12, 0);
      T.rotation.z = -s * 0.5;
      add(T, gem(0.019, 0.04, 0.019, { tipBot: 0.06, c: 0.4, seed: 51 + i * 3 + s }), crystal, 0, -0.04, 0);
    });
    arms.push({ A, E, s });
  }
  // growable weapons on the right gauntlet: blade & hammer
  const blade = add(arms[1].E, gem(0.06, 0.09, 0.02, { tipBot: 0.07, c: 0.3, seed: 90 }), crystal, 0, -0.78, 0.05, 1, 4, 1);
  blade.scale.y = 0.001; blade.visible = false;
  const hammer = pivot(arms[1].E, 0, -0.62, 0);
  add(hammer, gem(0.045, 0.2, 0.045, { seed: 91 }), crystal, 0, -0.1, 0);
  add(hammer, gem(0.42, 0.22, 0.24, { c: 0.38, seed: 92 }), crystalDeep, 0, -0.38, 0);
  hammer.scale.setScalar(0.001); hammer.visible = false;
  // the gem sword (sword mode): a faceted crystal blade on a glowing core, jagged shards along its
  // flats and a cut-gem guard; the blade runs along the forearm (-y in the gauntlet's frame)
  const sword = pivot(arms[1].E, 0, -0.62, 0);
  add(sword, gem(0.032, 0.1, 0.032, { seed: 94 }), crystalDeep, 0, 0.0, 0);
  add(sword, gem(0.17, 0.035, 0.06, { c: 0.45, seed: 95 }), crystalDeep, 0, -0.13, 0);
  add(sword, gem(0.075, 0.6, 0.02, { top: 0.9, bot: 1, tipBot: 0.34, c: 0.25, jit: 0.05, seed: 96 }), crystal, 0, -0.78, 0);
  const swCore = add(sword, gem(0.024, 0.52, 0.009, { tipBot: 0.24, c: 0.2, jit: 0.02, seed: 97 }), accent, 0, -0.78, 0);
  swCore.castShadow = false;
  for (const [s, y, k] of [[1, -0.55, 1], [-1, -0.82, 0.8], [1, -1.08, 0.6]]) {
    const sh = add(sword, gem(0.022 * k, 0.1 * k, 0.015, { tipBot: 0.09 * k, c: 0.3, seed: 98 + y * 10 }), crystalDeep, s * 0.085, y, 0);
    sh.rotation.z = s * 0.55;
  }
  sword.scale.setScalar(0.001); sword.visible = false;
  // crack lines (shown as sonic damage accumulates)
  const cracks = [];
  const crackDefs = [[torso, 0.28, 0.8, 0.2, 0.5], [arms[0].E, 0.02, -0.25, 0.145, -0.7], [arms[1].E, -0.03, -0.3, 0.145, 1.1], [arms[0].A, 0, -0.2, 0.09, 0.3],
    [arms[1].A, 0, -0.25, 0.09, -0.4], [legs[0], 0, -0.3, 0.12, 0.6], [legs[1], 0, -0.75, 0.095, -0.5], [head, 0.04, 0.08, 0.14, 0.9]];
  for (const [p, x, y, z, rz] of crackDefs) {
    const c = add(p, new THREE.BoxGeometry(0.012, 0.22, 0.012), crackMat, x, y, z);
    c.rotation.z = rz; c.castShadow = false;
    const c2 = add(c, new THREE.BoxGeometry(0.01, 0.12, 0.01), crackMat, 0.03, 0.12, 0);
    c2.rotation.z = 0.7; c2.castShadow = false;
    cracks.push(c);
  }

  const r = { phase: 0 };
  return {
    key: 'shard', root, body, emblems: [em.mat], height: 2.3, crystal, crest, arms,
    handWorld(i, out) { return arms[i].E.localToWorld(out.set(0, -0.62, 0)); },
    anim(st, dt) {
      const w = walk(r, st, dt, 1.05, 0.55, 0.4);
      legs[0].rotation.x = w.legA; legs[1].rotation.x = -w.legA;
      for (const a of arms) { a.A.rotation.set(-a.s * w.armA, 0, a.s * 0.15); a.E.rotation.x = -0.2; }
      hips.position.y = 1.12 + Math.abs(w.c) * 0.04 * w.b - (st.sink || 0);
      torso.rotation.set(0, 0, 0);
      if (st.air) { legs[0].rotation.x = -0.35; legs[1].rotation.x = 0.2; }
      const p = pulse(st.atkT);
      let bladeT = 0, hamT = 0;
      const swd = st.sword > 0.5;
      if (swd) { arms[1].A.rotation.set(-1.0 - w.armA * 0.15, 0, -0.35); arms[1].E.rotation.x = -0.45; arms[0].A.rotation.z = 0.3; sword.rotation.set(-0.15, 0, 0); }
      if (st.atk === 'sw1' || st.atk === 'sw2') {
        // gem sword, two sweeps: right to left, then back again; the body turns through each
        const t = st.atkT, wind = ss(0, 0.25, t), cut = ss(0.2, 0.5, t), k = 1 - ss(0.68, 1, t), d = st.atk === 'sw1' ? 1 : -1;
        torso.rotation.y = d * (-0.85 * wind + 1.75 * cut) * k;
        torso.rotation.x = 0.12 * cut * k;
        arms[1].A.rotation.set(-1.25 - 0.2 * cut, 0, (-0.7 + 0.5 * cut) * k * d - 0.2);
        arms[1].E.rotation.x = -0.35;
        sword.rotation.set(-0.3, 0, 0);
        arms[0].A.rotation.set(-0.5 * k, 0, 0.5);
      } else if (st.atk === 'sw3') {
        // ...and the finisher: lifted two-handed overhead and brought down with the whole body
        const t = st.atkT, raise = ss(0, 0.38, t), slam = ss(0.38, 0.55, t), k = 1 - ss(0.78, 1, t);
        const ax = lerp(-3.0 * raise, -0.85, slam) * k - 1.0 * (1 - k);
        hips.position.y -= 0.22 * slam * k;
        torso.rotation.x = (-0.3 * raise + 0.75 * slam) * k;
        arms[1].A.rotation.set(ax, 0, -0.2); arms[1].E.rotation.x = -0.3;
        arms[0].A.rotation.set(ax * 0.9, 0, 0.45); arms[0].E.rotation.x = -0.5;
        sword.rotation.set(-0.3, 0, 0);
      } else if (st.atk === 'shard') { arms[1].A.rotation.set(-1.5 * p, 0, -0.15); torso.rotation.y = -0.3 * p; bladeT = p; }
      else if (st.atk === 'wall') { for (const a of arms) { a.A.rotation.set(-1.0 * p, 0, a.s * 0.4 * p); a.E.rotation.x = -0.5 * p; } torso.rotation.x = 0.25 * p; }
      else if (st.atk === 'cage') { arms[0].A.rotation.set(-1.55 * p, 0, 0.1); arms[0].E.rotation.x = 0; }
      else if (st.atk === 'hammer') {
        const t = st.atkT; hamT = 1;
        const up = t < 0.5 ? t / 0.5 : 1 - (t - 0.5) / 0.5;
        arms[1].A.rotation.set(-2.9 * up - 0.4 * (1 - up), 0, -0.1);
        arms[1].E.rotation.x = -0.3 * up;
        torso.rotation.x = t > 0.5 ? 0.35 * (1 - up) : -0.15 * up;
      } else if (st.atk === 'spire') {
        // SPIRE LAUNCH: both gauntlets driven down into the street, then flung up with the spike
        const t = st.atkT, down = ss(0, 0.2, t) * (1 - ss(0.3, 0.5, t)), up = ss(0.3, 0.5, t) * (1 - ss(0.8, 1, t));
        hips.position.y -= 0.35 * down;
        torso.rotation.x = 0.55 * down - 0.2 * up;
        for (const a of arms) { a.A.rotation.set(-0.5 * down - 2.8 * up, 0, a.s * (0.1 + 0.3 * up)); a.E.rotation.x = -0.5 * down - 0.2 * up; }
      } else if (st.atk === 'spireUp') {
        // ...and at the top, arms raised wide, conducting the ring of shards in on it
        const k = 1 - ss(0.7, 1, st.atkT);
        torso.rotation.x = -0.25 * k;
        for (const a of arms) { a.A.rotation.set(-2.5 * k, 0, a.s * (0.15 + 0.75 * k)); a.E.rotation.x = -0.35 * k; }
      }
      if (st.prism) {
        for (const a of arms) { a.A.rotation.set(-1.35, a.s * -0.6, a.s * -0.3); a.E.rotation.x = -1.2; }
      }
      // transformation cutscene: hunched, gauntlets clang together in front, then he throws
      // his arms wide, the crest fins flare, the blade grows and every facet blazes
      let introGlow = 0;
      if (st.intro != null) {
        const u = st.intro, g = 1 - ss(0.15, 0.7, u);
        const clang = ss(0.55, 0.76, u) * (1 - ss(0.92, 1.08, u));
        const rr = introGlow = ss(0.95, 1.15, u) * (1 - ss(2.0, 2.6, u));
        torso.rotation.x += 0.35 * g + 0.12 * clang - 0.2 * rr;
        head.rotation.x = 0.3 * g - 0.45 * rr;
        for (const a of arms) {
          a.A.rotation.x += -0.5 * g - 1.45 * clang - 0.35 * rr;
          a.A.rotation.z += -a.s * 0.55 * clang + a.s * 1.25 * rr;
          a.E.rotation.x += -0.8 * g - 0.3 * clang - 0.5 * rr;
        }
        for (const c of crest) c.scale.setScalar(1 + 0.5 * rr);
        bladeT = Math.max(bladeT, rr);
      }
      // PRISM CATHEDRAL (st.ult = seconds in): gauntlets raised high, driven down into the
      // street, then reaching up to the prism and flung wide as the lattice fires
      if (st.ult != null) {
        const u = st.ult;
        const raise = ss(0, 0.6, u) * (1 - ss(0.82, 0.95, u));
        const kneel = ss(0.88, 0.97, u) * (1 - ss(2.0, 2.4, u));
        const reach = ss(2.2, 2.6, u) * (1 - ss(3.0, 3.1, u));
        const wide = ss(2.98, 3.08, u) * (1 - ss(4.0, 4.8, u));
        hips.position.y -= 0.42 * kneel;
        torso.rotation.x += -0.15 * raise + 0.6 * kneel - 0.25 * reach - 0.15 * wide;
        head.rotation.x = -0.35 * raise + 0.3 * kneel - 0.6 * reach - 0.2 * wide;
        legs[0].rotation.x += -1.1 * kneel; legs[1].rotation.x += 0.5 * kneel;
        for (const a of arms) {
          a.A.rotation.x += -2.8 * raise - 0.6 * kneel - 2.6 * reach - 0.3 * wide;
          a.A.rotation.z += -a.s * 0.2 * raise + a.s * 0.25 * reach + a.s * 1.4 * wide;
          a.E.rotation.x += -0.3 * raise - 0.2 * kneel;
        }
        const flare = Math.max(reach, wide);
        for (const c of crest) c.scale.setScalar(1 + 0.6 * flare);
        introGlow = Math.max(introGlow, 0.4 * kneel + 0.9 * flare + 0.4 * raise);
      } else if (st.intro == null) { head.rotation.x = 0; for (const c of crest) c.scale.setScalar(1); }
      blade.visible = bladeT > 0.02; blade.scale.y = lerp(blade.scale.y, bladeT * 4, 1 - Math.exp(-dt * 20));
      const swT = swd && !hamT ? 1 : 0;
      sword.visible = swT > 0 || sword.scale.x > 0.02;
      sword.scale.setScalar(lerp(sword.scale.x, swT, 1 - Math.exp(-dt * (swT ? 16 : 10))));
      hammer.visible = hamT > 0 || hammer.scale.x > 0.02;
      hammer.scale.setScalar(lerp(hammer.scale.x, hamT, 1 - Math.exp(-dt * (hamT ? 18 : 8))));
      // cracks & regrowth
      const ck = st.cracks || 0;
      crackMat.opacity = clamp(ck * 1.6, 0, 1);
      cracks.forEach((c, i) => { c.visible = ck > i / cracks.length * 0.9; });
      crest.forEach((c, i) => { c.visible = !(st.crestBroken > i); });
      const glow = (0.9 + (st.prism ? 1.4 + Math.sin(st.t * 20) * 0.3 : 0) + Math.sin(st.t * 1.5) * 0.12) * (1 + 1.1 * introGlow);
      crystal.emissiveIntensity = glow; crystalDeep.emissiveIntensity = glow;
      seamMat.color.setRGB(0.25 * glow, 2.1 * glow, 1.45 * glow);
      coreMat.color.setRGB(0.09 * glow, 0.8 * glow, 0.55 * glow);
    },
  };
}

export const BUILDERS = { boy: buildBoy, cinder: buildCinderskull, quad: buildQuadbrute, velo: buildVelocirazor, shard: buildShardjaw };
