import * as THREE from 'three';
import { G } from './state.js';
import { emblemTexture, magmaTextures, rand, clamp, lerp } from './util.js';
import { detailNormal, wornRoughness } from './textures.js';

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
  return { group: g, dial, faceMat, seamMat, holo, holoMat };
}

// ---------------------------------------------------------------- shared walk
function walk(r, st, dt, freq, legAmp, armAmp) {
  r.phase = (r.phase || 0) + dt * st.speed * freq;
  const b = clamp(st.speed / 4, 0, 1);
  const s = Math.sin(r.phase);
  return { s, b, c: Math.cos(r.phase), legA: s * legAmp * b, armA: s * armAmp * b };
}
const pulse = (t) => Math.sin(Math.PI * clamp(t, 0, 1));

// ================================================================= THE KID
export function buildBoy() {
  const root = new THREE.Group();
  const body = pivot(root);
  body.scale.setScalar(0.9);
  const skin = phys(0xd9a07a, 'skin', 2, { roughness: 0.55, sheen: 0.12, sheenColor: new THREE.Color(0xff9a80), sheenRoughness: 0.4, normalScale: new THREE.Vector2(0.3, 0.3) });
  const hoodie = fabric(0xd8662a, 'knit', 5);
  const hoodieDark = fabric(0xa84f1c, 'knit', 5);
  const jeans = fabric(0x2f4258, 'denim', 4, { sheen: 0.4, normalScale: new THREE.Vector2(0.7, 0.7) });
  const shoe = phys(0xf0f0f0, 'knit', 3, { roughness: 0.55, normalScale: new THREE.Vector2(0.3, 0.3) });
  const sole = std(0x222222);
  const hair = std(0x3b2516, { roughness: 0.9 });
  const dark = std(0x111111);

  const hips = pivot(body, 0, 0.8, 0);
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.095, 0, 0);
    add(L, cap(0.078, 0.52), jeans, 0, -0.36, 0);
    add(L, new THREE.BoxGeometry(0.14, 0.09, 0.27), shoe, 0, -0.75, 0.05);
    add(L, new THREE.BoxGeometry(0.15, 0.03, 0.28), sole, 0, -0.8, 0.05);
    legs.push(L);
  }
  const torso = pivot(hips, 0, 0, 0);
  add(torso, cap(0.175, 0.3, 10), hoodie, 0, 0.33, 0, 1, 1, 0.78);
  add(torso, new THREE.BoxGeometry(0.22, 0.1, 0.05), hoodieDark, 0, 0.2, 0.13);
  add(torso, new THREE.TorusGeometry(0.12, 0.04, 6, 12, Math.PI), hoodieDark, 0, 0.58, -0.08).rotation.x = -0.6;
  const head = pivot(torso, 0, 0.62, 0);
  add(head, new THREE.SphereGeometry(0.16, 16, 12), skin, 0, 0.12, 0);
  add(head, new THREE.SphereGeometry(0.17, 14, 10), hair, 0, 0.18, -0.025, 1.05, 0.82, 1.05);
  for (let k = 0; k < 5; k++) {
    const sp = add(head, new THREE.ConeGeometry(0.05, 0.14, 4), hair, -0.1 + k * 0.05, 0.27, 0.08 - Math.abs(k - 2) * 0.02);
    sp.rotation.x = 1.1; sp.rotation.z = (k - 2) * 0.15;
  }
  for (const s of [-1, 1]) add(head, new THREE.SphereGeometry(0.022, 8, 6), dark, s * 0.058, 0.14, 0.145);
  add(head, new THREE.BoxGeometry(0.06, 0.012, 0.01), dark, 0, 0.06, 0.155);
  const arms = [];
  for (const s of [1, -1]) {
    const A = pivot(torso, s * 0.225, 0.5, 0);
    add(A, cap(0.058, 0.34), hoodie, 0, -0.21, 0);
    add(A, new THREE.SphereGeometry(0.062, 10, 8), skin, 0, -0.47, 0);
    arms.push(A);
  }
  const watch = buildWatch();
  watch.group.position.set(0, -0.39, 0);
  arms[0].add(watch.group);

  const r = { phase: 0 };
  return {
    key: 'boy', root, body, watch, emblems: [watch.faceMat], height: 1.5,
    anim(st, dt) {
      const sprint = st.speed > 8;
      const w = walk(r, st, dt, sprint ? 1.25 : 1.6, sprint ? 0.95 : 0.7, sprint ? 0.8 : 0.55);
      legs[0].rotation.x = w.legA; legs[1].rotation.x = -w.legA;
      arms[0].rotation.set(-w.armA, 0, 0.08);
      arms[1].rotation.set(w.armA, 0, -0.08);
      torso.rotation.x = sprint ? 0.25 * w.b : 0.05 * w.b;
      hips.position.y = 0.8 + Math.abs(w.c) * 0.04 * w.b;
      if (st.air) { legs[0].rotation.x = -0.5; legs[1].rotation.x = 0.3; arms[0].rotation.z = 0.6; arms[1].rotation.z = -0.6; }
      if (st.atk === 'punch') {
        const p = pulse(st.atkT);
        arms[1].rotation.set(-1.55 * p, 0, -0.1 + 0.3 * p);
        torso.rotation.y = -0.4 * p;
      } else torso.rotation.y = 0;
      // looking at / slamming the watch
      if (st.watchPose > 0) {
        const k = st.watchPose;
        arms[0].rotation.set(lerp(arms[0].rotation.x, -1.45, k), lerp(0, 0.2, k), lerp(0.08, -0.95, k));
        head.rotation.x = 0.35 * k;
        if (st.slam > 0) arms[1].rotation.set(-1.25 * st.slam, 0, 0.85 * st.slam);
      } else head.rotation.x = 0;
      // dial pop
      watch.dial.position.x = 0.07 + st.dialUp * 0.035;
      watch.holo.visible = st.dialUp > 0.5;
      if (watch.holo.visible) { watch.holo.scale.setScalar(0.8 + Math.sin(st.t * 10) * 0.08); watch.holoMat.opacity = 0.18 + Math.sin(st.t * 23) * 0.05; }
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
  const rock = new THREE.MeshStandardMaterial({ map: magma.map, bumpMap: magma.map, bumpScale: -4, emissiveMap: magma.emissiveMap, emissive: 0xff7a1a, emissiveIntensity: 2.2, roughness: 0.92, flatShading: true });
  const rockDark = new THREE.MeshStandardMaterial({ map: magma.map, bumpMap: magma.map, bumpScale: -4, emissiveMap: magma.emissiveMap, emissive: 0xff5a10, emissiveIntensity: 1.2, roughness: 0.95, flatShading: true, color: 0x9a8070 });
  const tipMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.2, 0.3) });

  const hips = pivot(body, 0, 1.0, 0);
  add(hips, new THREE.DodecahedronGeometry(0.24, 0), rock, 0, 0, 0, 1.2, 0.7, 0.9);
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.16, -0.05, 0);
    add(L, new THREE.CylinderGeometry(0.14, 0.11, 0.5, 6), rock, 0, -0.25, 0);
    add(L, new THREE.DodecahedronGeometry(0.12, 0), rockDark, 0, -0.5, 0.02);
    add(L, new THREE.CylinderGeometry(0.12, 0.1, 0.4, 6), rock, 0, -0.7, 0);
    add(L, new THREE.BoxGeometry(0.24, 0.15, 0.38), rockDark, 0, -0.9, 0.07).rotation.x = 0.08;
    legs.push(L);
  }
  const torso = pivot(hips, 0, 0, 0);
  add(torso, new THREE.DodecahedronGeometry(0.23, 0), rock, 0, 0.2, 0, 1.05, 1.0, 0.85);
  add(torso, new THREE.IcosahedronGeometry(0.36, 0), rock, 0, 0.52, 0, 1.3, 0.95, 0.82);
  for (const s of [1, -1]) add(torso, new THREE.DodecahedronGeometry(0.15, 0), rockDark, s * 0.42, 0.68, 0);
  const em = emblem(torso, 0.1, 0, 0.55, 0.29);

  const arms = [], tips = [];
  for (const s of [1, -1]) {
    const A = pivot(torso, s * 0.47, 0.66, 0);
    add(A, new THREE.CylinderGeometry(0.105, 0.09, 0.38, 6), rock, 0, -0.2, 0);
    const E = pivot(A, 0, -0.4, 0);
    add(E, new THREE.CylinderGeometry(0.095, 0.11, 0.34, 6), rock, 0, -0.16, 0);
    const hand = add(E, new THREE.DodecahedronGeometry(0.135, 0), rockDark, 0, -0.38, 0.02, 1.0, 1.25, 0.9);
    for (let k = 0; k < 3; k++) {
      const t = add(E, new THREE.SphereGeometry(0.03, 6, 4), tipMat, (k - 1) * 0.06, -0.52, 0.05);
      t.castShadow = false; tips.push(t);
    }
    arms.push({ A, E, hand });
  }
  // ---- flame skull head
  const head = pivot(torso, 0, 0.98, 0);
  const coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 0.6, 0.15) });
  const core = add(head, new THREE.SphereGeometry(0.17, 14, 12), coreMat, 0, 0.02, 0, 1, 1.18, 1.05);
  core.castShadow = false;
  const jaw = add(head, new THREE.SphereGeometry(0.11, 10, 8), coreMat, 0, -0.12, 0.05, 1.1, 0.7, 1);
  jaw.castShadow = false;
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
    const e = add(head, new THREE.SphereGeometry(0.055, 8, 6), eyeMat, s * 0.072, 0.04, 0.17, 1.3, 0.45, 0.5);
    e.rotation.z = s * 0.35; e.castShadow = false; eyes.push(e);
  }
  const mouth = add(head, new THREE.BoxGeometry(0.11, 0.022, 0.02), eyeMat, 0, -0.1, 0.16);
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
      coreMat.color.setRGB(1.3 * bright, (0.5 + flare * 0.3) * bright, 0.12 * bright);
      core.scale.set(1, 1.18 + Math.sin(st.t * 20) * 0.03, 1.05);
      mouth.scale.y = 0.6 + Math.abs(Math.sin(st.t * 9)) * 1.4 * (0.4 + flare);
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
export function buildQuadbrute() {
  const root = new THREE.Group();
  const body = pivot(root);
  const skin = phys(0xa3342a, 'skin', 3, { roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.35, normalScale: new THREE.Vector2(0.6, 0.6) });
  const skinDark = phys(0x7e241d, 'skin', 3, { roughness: 0.55, clearcoat: 0.2, clearcoatRoughness: 0.5, normalScale: new THREE.Vector2(0.6, 0.6) });
  const pants = fabric(0x1b1c21, 'denim', 4);
  const panel = fabric(0x9a9ca3, 'knit', 4, { sheen: 0.5 });
  const beltMat = std(0x2b2d31, { metalness: 0.4, roughness: 0.5 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.9, 0.3) });

  const hips = pivot(body, 0, 1.55, 0);
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.36, 0, 0);
    add(L, cap(0.27, 0.6, 10), pants, 0, -0.5, 0);
    add(L, cap(0.24, 0.45, 10), pants, 0, -1.05, 0.02);
    add(L, new THREE.BoxGeometry(0.06, 1.1, 0.22), panel, s * 0.25, -0.75, 0);
    add(L, new THREE.BoxGeometry(0.42, 0.24, 0.66), std(0x26272b), 0, -1.45, 0.1);
    legs.push(L);
  }
  add(hips, new THREE.BoxGeometry(1.0, 0.46, 0.62), pants, 0, 0.05, 0);
  add(hips, new THREE.BoxGeometry(1.06, 0.16, 0.68), beltMat, 0, 0.3, 0);
  const em = emblem(hips, 0.17, 0, 0.3, 0.345);
  const torso = pivot(hips, 0, 0.3, 0);
  // wedge torso
  add(torso, new THREE.CylinderGeometry(1.02, 0.55, 1.35, 4, 1).rotateY(Math.PI / 4), skin, 0, 0.78, 0, 1, 1, 0.6);
  for (const s of [1, -1]) {
    add(torso, new THREE.SphereGeometry(0.34, 12, 10), skin, s * 0.32, 1.05, 0.24, 1, 0.75, 0.55);     // pecs
    add(torso, new THREE.SphereGeometry(0.38, 12, 10), skin, s * 0.38, 1.45, -0.08, 1.1, 0.8, 0.9);    // traps
  }
  for (let k = 0; k < 3; k++) for (const s of [1, -1]) add(torso, new THREE.SphereGeometry(0.11, 8, 6), skinDark, s * 0.12, 0.72 - k * 0.2, 0.3 - k * 0.02, 1, 0.8, 0.5);
  const head = pivot(torso, 0, 1.6, 0.1);
  add(head, new THREE.SphereGeometry(0.25, 14, 12), skin, 0, 0.06, 0, 1, 1.05, 1);
  add(head, new THREE.BoxGeometry(0.46, 0.1, 0.2), skinDark, 0, 0.17, 0.15);
  add(head, new THREE.BoxGeometry(0.42, 0.18, 0.26), skin, 0, -0.1, 0.1);
  for (const [x, y] of [[-0.085, 0.1], [0.085, 0.1], [-0.08, 0.02], [0.08, 0.02]]) {
    const e = add(head, new THREE.SphereGeometry(0.034, 8, 6), eyeMat, x, y, 0.22, 1.3, 0.8, 0.6);
    e.castShadow = false;
  }
  add(head, new THREE.BoxGeometry(0.2, 0.02, 0.02), std(0x2a0a08), 0, -0.1, 0.235);

  // four arms: [upperL, upperR, lowerL, lowerR]
  const arms = [];
  const mkArm = (s, y, x, scale) => {
    const A = pivot(torso, s * x, y, 0);
    add(A, cap(0.23 * scale, 0.5 * scale, 10), skin, 0, -0.38 * scale, 0);
    const E = pivot(A, 0, -0.78 * scale, 0);
    add(E, cap(0.21 * scale, 0.45 * scale, 10), skin, 0, -0.32 * scale, 0);
    const F = add(E, new THREE.SphereGeometry(0.26 * scale, 12, 10), skinDark, 0, -0.75 * scale, 0.03, 1, 1.05, 1.1);
    return { A, E, F, s, rest: s * 0.32 };
  };
  arms.push(mkArm(1, 1.32, 0.98, 1), mkArm(-1, 1.32, 0.98, 1), mkArm(1, 0.82, 0.8, 0.84), mkArm(-1, 0.82, 0.8, 0.84));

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
      } else if (st.holding === 'car') {
        for (const i of [0, 1]) { arms[i].A.rotation.set(-2.9, 0, arms[i].s * 0.25); arms[i].E.rotation.x = 0; }
        for (const i of [2, 3]) { arms[i].A.rotation.set(-2.6, 0, arms[i].s * 0.5); arms[i].E.rotation.x = -0.1; }
      }
      if (atk === 'throw') {
        for (const a of arms) { a.A.rotation.set(-2.6 + 1.6 * st.atkT, 0, a.rest); a.E.rotation.x = 0; }
      }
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
  add(hips, new THREE.SphereGeometry(0.19, 12, 10), black, 0, 0, 0, 1, 0.85, 1.15);
  // tail: chain of segments straight out the back
  const tail = [];
  let tp = hips;
  for (let k = 0; k < 5; k++) {
    const seg = pivot(tp, 0, k === 0 ? 0.02 : 0, k === 0 ? -0.18 : -0.26);
    const rr = 0.11 * (1 - k * 0.17);
    add(seg, new THREE.CylinderGeometry(rr * 0.8, rr, 0.28, 8).rotateX(Math.PI / 2), k % 2 ? black : blue, 0, 0, -0.13);
    tail.push(seg); tp = seg;
  }
  add(tp, new THREE.ConeGeometry(0.035, 0.2, 6).rotateX(-Math.PI / 2), blue, 0, 0, -0.32);
  // legs (digitigrade) ending in rolling balls
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.15, -0.02, 0);
    add(L, cap(0.09, 0.26), blue, 0, -0.18, 0.05).rotation.x = -0.35;
    const K = pivot(L, 0, -0.38, 0.12);
    add(K, cap(0.065, 0.28), black, 0, -0.18, -0.06).rotation.x = 0.35;
    const ball = new THREE.Group(); ball.position.set(0, -0.4, -0.1); K.add(ball);
    add(ball, new THREE.SphereGeometry(0.13, 14, 12), black);
    const band = add(ball, new THREE.TorusGeometry(0.132, 0.018, 6, 20), glowBlue);
    band.rotation.y = Math.PI / 2; band.castShadow = false;
    legs.push({ L, K, ball });
  }
  // torso leaning forward
  const torso = pivot(hips, 0, 0.05, 0);
  torso.rotation.x = 0.55;
  add(torso, cap(0.2, 0.36, 10), blue, 0, 0.32, 0, 1, 1, 0.85);
  // backward-pointing chevron stripes across the chest
  for (let k = 0; k < 3; k++) for (const s of [1, -1]) {
    const sb = add(torso, new THREE.BoxGeometry(0.2, 0.035, 0.02), stripe, s * 0.1, 0.18 + k * 0.1, 0.175 - k * 0.006);
    sb.rotation.z = s * 0.55; sb.rotation.y = s * 0.45;
  }
  const em = emblem(torso, 0.075, 0, 0.5, 0.175);
  const neck = pivot(torso, 0, 0.62, 0.02);
  const head = pivot(neck, 0, 0.1, 0);
  head.rotation.x = -0.45;
  add(head, new THREE.SphereGeometry(0.16, 14, 12), blue, 0, 0.04, 0.1, 1, 0.92, 1.75);
  add(head, new THREE.BoxGeometry(0.04, 0.12, 0.34), black, 0, 0.16, -0.02);
  for (const s of [1, -1]) {
    const e = add(head, new THREE.SphereGeometry(0.03, 8, 6), eyeMat, s * 0.075, 0.06, 0.28, 1.4, 0.6, 1);
    e.castShadow = false;
  }
  const visor = pivot(head, 0, 0.12, 0.08);
  add(visor, new THREE.SphereGeometry(0.17, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), visorMat, 0, -0.02, 0.03, 0.98, 0.7, 1.55);
  // arms with claws
  const arms = [];
  for (const s of [1, -1]) {
    const A = pivot(torso, s * 0.21, 0.5, 0.02);
    add(A, cap(0.055, 0.22), black, 0, -0.15, 0);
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
    },
  };
}

// ================================================================= SHARDJAW
export function buildShardjaw() {
  const root = new THREE.Group();
  const body = pivot(root);
  // Real refraction: transmissive green crystal with internal absorption
  const crystal = new THREE.MeshPhysicalMaterial({
    color: 0x8affb8, emissive: 0x0b6a32, emissiveIntensity: 0.7, roughness: 0.08, metalness: 0,
    transmission: 0.9, thickness: 0.9, ior: 1.58, attenuationColor: new THREE.Color(0x0f8a3e), attenuationDistance: 1.6,
    specularIntensity: 1, flatShading: true, envMap: G.envMap, envMapIntensity: 1.6,
  });
  const crystalDeep = crystal.clone(); crystalDeep.attenuationColor.set(0x085a28); crystalDeep.attenuationDistance = 0.4;
  const suit = fabric(0x0e1011, 'knit', 4, { sheen: 0.6, sheenColor: new THREE.Color(0x30443a) });
  const white = std(0xe8ece9, { roughness: 0.5 });
  const accent = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2.2, 0.9) });
  const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 3, 1.8) });
  const crackMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.6, 2.4), transparent: true, opacity: 0 });
  const oct = (r) => new THREE.OctahedronGeometry(r, 0);

  const hips = pivot(body, 0, 1.12, 0);
  add(hips, oct(0.26), crystal, 0, 0, 0, 1.25, 0.6, 0.85);
  add(hips, new THREE.CylinderGeometry(0.3, 0.27, 0.22, 6), suit, 0, 0.02, 0);
  const legs = [];
  for (const s of [1, -1]) {
    const L = pivot(hips, s * 0.17, -0.06, 0);
    add(L, new THREE.CylinderGeometry(0.14, 0.11, 0.55, 5), crystal, 0, -0.27, 0);
    add(L, oct(0.12), crystalDeep, 0, -0.56, 0.02);
    add(L, new THREE.CylinderGeometry(0.12, 0.09, 0.45, 5), crystal, 0, -0.8, 0);
    add(L, oct(0.16), crystalDeep, 0, -1.03, 0.08, 0.9, 0.5, 1.4);
    legs.push(L);
  }
  const torso = pivot(hips, 0, 0.05, 0);
  add(torso, new THREE.CylinderGeometry(0.44, 0.26, 0.85, 6), crystal, 0, 0.48, 0, 1, 1, 0.75);
  // close-fitting suit across the chest: black with white side sections and green accents
  add(torso, new THREE.CylinderGeometry(0.43, 0.29, 0.6, 6), suit, 0, 0.42, 0, 1.02, 1, 0.78);
  for (const s of [1, -1]) {
    add(torso, new THREE.BoxGeometry(0.06, 0.5, 0.36), white, s * 0.36, 0.43, 0).rotation.z = s * 0.2;
    const a = add(torso, new THREE.BoxGeometry(0.02, 0.48, 0.02), accent, s * 0.2, 0.42, 0.3);
    a.castShadow = false;
  }
  const em = emblem(torso, 0.1, 0, 0.56, 0.325);
  for (const s of [1, -1]) add(torso, oct(0.2), crystal, s * 0.5, 0.86, 0, 1.2, 0.8, 1);
  // head: angular, strong jaw
  const head = pivot(torso, 0, 1.0, 0);
  add(head, oct(0.2), crystal, 0, 0.12, 0, 0.85, 1.35, 0.85);
  add(head, new THREE.BoxGeometry(0.24, 0.1, 0.2), crystalDeep, 0, -0.04, 0.06);
  for (const s of [1, -1]) {
    add(head, new THREE.TetrahedronGeometry(0.06), crystalDeep, s * 0.1, 0.07, 0.11);
    const e = add(head, new THREE.BoxGeometry(0.08, 0.016, 0.02), eyeMat, s * 0.065, 0.14, 0.135);
    e.rotation.z = s * -0.25; e.castShadow = false;
  }
  // jagged crest rising from the back of the head and shoulders
  const crest = [];
  const crestDefs = [[0, 0.32, -0.08, 0.1, 0.55, -0.5, 0], [0.08, 0.22, -0.12, 0.08, 0.42, -0.7, 0.3], [-0.08, 0.22, -0.12, 0.08, 0.42, -0.7, -0.3],
    [0.32, -0.12, -0.15, 0.09, 0.5, -0.6, 0.6], [-0.32, -0.12, -0.15, 0.09, 0.5, -0.6, -0.6], [0, 0.0, -0.2, 0.12, 0.7, -0.9, 0]];
  for (const [x, y, z, r, h, rx, rz] of crestDefs) {
    const c = add(head, new THREE.ConeGeometry(r, h, 4).translate(0, h / 2, 0), crystal, x, y, z);
    c.rotation.set(rx, 0, rz);
    crest.push(c);
  }
  const arms = [];
  for (const s of [1, -1]) {
    const A = pivot(torso, s * 0.56, 0.82, 0);
    add(A, new THREE.CylinderGeometry(0.11, 0.1, 0.42, 5), crystal, 0, -0.22, 0);
    const E = pivot(A, 0, -0.46, 0);
    add(E, new THREE.CylinderGeometry(0.1, 0.12, 0.38, 5), crystal, 0, -0.18, 0);
    add(E, oct(0.13), crystalDeep, 0, -0.45, 0.02, 0.9, 1.2, 0.8);
    arms.push({ A, E, s });
  }
  // growable weapons on the right forearm: blade & hammer
  const blade = add(arms[1].E, oct(0.12), crystal, 0, -0.75, 0.05, 0.5, 4, 0.25);
  blade.scale.y = 0.001; blade.visible = false;
  const hammer = pivot(arms[1].E, 0, -0.6, 0);
  add(hammer, new THREE.CylinderGeometry(0.05, 0.05, 0.4, 5), crystal, 0, -0.1, 0);
  add(hammer, oct(0.28), crystalDeep, 0, -0.38, 0, 1.6, 0.9, 0.9);
  hammer.scale.setScalar(0.001); hammer.visible = false;
  // crack lines (shown as sonic damage accumulates)
  const cracks = [];
  const crackDefs = [[torso, 0.1, 0.7, 0.31, 0.5], [torso, -0.15, 0.3, 0.3, -0.7], [torso, 0.25, 0.2, 0.25, 1.1], [arms[0].A, 0, -0.2, 0.1, 0.3],
    [arms[1].A, 0, -0.25, 0.1, -0.4], [legs[0], 0, -0.3, 0.13, 0.6], [legs[1], 0, -0.7, 0.11, -0.5], [head, 0.05, 0.18, 0.15, 0.9]];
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
    handWorld(i, out) { return arms[i].E.localToWorld(out.set(0, -0.45, 0)); },
    anim(st, dt) {
      const w = walk(r, st, dt, 1.05, 0.55, 0.4);
      legs[0].rotation.x = w.legA; legs[1].rotation.x = -w.legA;
      for (const a of arms) { a.A.rotation.set(-a.s * w.armA, 0, a.s * 0.15); a.E.rotation.x = -0.2; }
      hips.position.y = 1.12 + Math.abs(w.c) * 0.04 * w.b - (st.sink || 0);
      torso.rotation.set(0, 0, 0);
      if (st.air) { legs[0].rotation.x = -0.35; legs[1].rotation.x = 0.2; }
      const p = pulse(st.atkT);
      let bladeT = 0, hamT = 0;
      if (st.atk === 'shard') { arms[1].A.rotation.set(-1.5 * p, 0, -0.15); torso.rotation.y = -0.3 * p; bladeT = p; }
      else if (st.atk === 'wall') { for (const a of arms) { a.A.rotation.set(-1.0 * p, 0, a.s * 0.4 * p); a.E.rotation.x = -0.5 * p; } torso.rotation.x = 0.25 * p; }
      else if (st.atk === 'cage') { arms[0].A.rotation.set(-1.55 * p, 0, 0.1); arms[0].E.rotation.x = 0; }
      else if (st.atk === 'hammer') {
        const t = st.atkT; hamT = 1;
        const up = t < 0.5 ? t / 0.5 : 1 - (t - 0.5) / 0.5;
        arms[1].A.rotation.set(-2.9 * up - 0.4 * (1 - up), 0, -0.1);
        arms[1].E.rotation.x = -0.3 * up;
        torso.rotation.x = t > 0.5 ? 0.35 * (1 - up) : -0.15 * up;
      }
      if (st.prism) {
        for (const a of arms) { a.A.rotation.set(-1.35, a.s * -0.6, a.s * -0.3); a.E.rotation.x = -1.2; }
      }
      blade.visible = bladeT > 0.02; blade.scale.y = lerp(blade.scale.y, bladeT * 4, 1 - Math.exp(-dt * 20));
      hammer.visible = hamT > 0 || hammer.scale.x > 0.02;
      hammer.scale.setScalar(lerp(hammer.scale.x, hamT, 1 - Math.exp(-dt * (hamT ? 18 : 8))));
      // cracks & regrowth
      const ck = st.cracks || 0;
      crackMat.opacity = clamp(ck * 1.6, 0, 1);
      cracks.forEach((c, i) => { c.visible = ck > i / cracks.length * 0.9; });
      crest.forEach((c, i) => { c.visible = !(st.crestBroken > i); });
      crystal.emissiveIntensity = 0.7 + (st.prism ? 1.4 + Math.sin(st.t * 20) * 0.3 : 0) + Math.sin(st.t * 1.5) * 0.12;
    },
  };
}

export const BUILDERS = { boy: buildBoy, cinder: buildCinderskull, quad: buildQuadbrute, velo: buildVelocirazor, shard: buildShardjaw };
