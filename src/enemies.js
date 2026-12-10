import * as THREE from 'three';
import { G } from './state.js';
import { V3, rand, pick, clamp, lerp, damp, turnToward, wrapAngle, pointSegDist, dirFromYaw } from './util.js';
import { ROADS, EDGE } from './world.js';
import { detailNormal, wornRoughness } from './textures.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const _v = new V3(), _v2 = new V3(), _v3 = new V3();
const _a = new V3(), _b = new V3(), _c = new V3(), _q = new THREE.Quaternion(), _m4 = new THREE.Matrix4();
const ONE = new V3(1, 1, 1), FWD = new V3(0, 0, 1), DOWN = new V3(0, -1, 0);
const ease = (x) => x * x * (3 - 2 * x);
// HUD lines that everyone in a multiplayer game should see (the host runs the robots and waves)
const say = (fn, ...a) => { G.hud[fn](...a); G.mp?.say(fn, a); };

// THE CHOIR: drones in the swarm (its health is how many are left), and how far its scythe arms reach
const CHOIR_N = 150, CHOIR_ARM = 15;
// the scythe's angle (radians, world space) at a time into the move (both ends of a co-op game agree)
const choirAngle = (t) => (t < 0.9 ? 0 : (t - 0.9) * 1.6);
// THE UNDERTOW: body segments, and how deep (m) it tunnels
const UT_SEGS = 14, UT_DEPTH = -6;
// THE OVERCAST: where its four engines hang (ship-local x, y, z)
const OC_PODS = [[7, -2.5, 4.5], [-7, -2.5, 4.5], [7, -2.5, -4.5], [-7, -2.5, -4.5]];
// ...the system each one powers (shoot it out and that attack stops), and its name in the HUD
const OC_SYS = ['gun', 'light', 'bombs', 'missiles'];
const OC_SYS_NAME = { gun: 'its gun', light: 'the searchlight', bombs: 'the bomb bay', missiles: 'the missile racks' };
// ...how high its middle rests once crashed (the envelope on the street), and how long the fall takes
const OC_WRECK_Y = 3.9, OC_FALL = 2.6;
// ...its hull as a solid, in its body's frame: the gas envelope's semi-axes, the gondola slung under
// it (a box from y0 to y1), how far out over the envelope's top (s: 0 the crest .. 1 its widest)
// there's footing, and the hatches (x, z) its crew climbs out of when players board it
const OC_ENV = [5.2, 4.6, 11.5], OC_DECK = 0.8;
const OC_GON = { minX: -1.3, maxX: 1.3, minZ: -2.5, maxZ: 4.5, y0: -6.3, y1: -4.5 };
const OC_HATCH = [[0, -6.5], [0, 6.5], [2.4, 0.5], [-2.4, 0.5]];
// ...and flying it through the city: its footprint (circles of radius r at `ring` m along it), how
// far over a roof its middle keeps (the gondola hangs 6.3 m down), climb rate (m/s; engines up, all
// out), cruise and highest altitudes (likewise), and how far ahead (m) it looks for towers
const OC_FLY = { r: 7.5, ring: [-7, 0, 7], clear: 7.5, climb: [4, 1.5], alt: [30, 12], ceil: [46, 16], look: 36 };
// headings it tries round the one it wants, nearest first (radians, toward its circling side first)
const OC_TRY = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.7, -1.7, 2.3, -2.3, 3.1];
const _d1 = new V3(), _d2 = new V3();
// a building's footprint: how far (x, z) is from it, and pushing a circle round p out of it
const rectGap = (b, x, z) => Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minZ - z, 0, z - b.maxZ));
function pushRect(p, r, b) {
  const cx = clamp(p.x, b.minX, b.maxX), cz = clamp(p.z, b.minZ, b.maxZ), dx = p.x - cx, dz = p.z - cz, d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return false;
  if (d2 > 1e-8) { const d = Math.sqrt(d2); p.x = cx + dx / d * r; p.z = cz + dz / d * r; return true; }
  // its middle is inside: out through the nearest side
  const l = p.x - b.minX, rr = b.maxX - p.x, t = p.z - b.minZ, bb = b.maxZ - p.z, m = Math.min(l, rr, t, bb);
  if (m === l) p.x = b.minX - r; else if (m === rr) p.x = b.maxX + r; else if (m === t) p.z = b.minZ - r; else p.z = b.maxZ + r;
  return true;
}

// flying: no gravity, center at pos.y. noPhys: moves itself entirely (no knockback, building
// collision or crowd pushing) and shrugs off stuns, ties and cages. y0: height it spawns at.
// armored: a boss part (no grabbing, no stuns) that isn't the boss itself. hbY: health bar height.
const DEF = {
  trooper: { hp: 70, speed: 5.5, range: 24, radius: 0.55, height: 2.0, score: 100 },
  soaker: { hp: 50, speed: 7, range: 15, radius: 0.85, height: 1.0, score: 150, flying: true },
  lancer: { hp: 110, speed: 3.6, range: 40, radius: 1.0, height: 2.1, score: 200 },
  howler: { hp: 95, speed: 4.2, range: 17, radius: 0.85, height: 1.8, score: 200 },
  skitter: { hp: 28, speed: 13, range: 5, radius: 0.45, height: 0.7, score: 60 },
  // bosses: one at the end of each level
  tidecaller: { hp: 2000, speed: 3.2, range: 26, radius: 2.6, height: 6.5, score: 3000, boss: 'TIDECALLER' },
  rustmother: { hp: 2300, speed: 4.6, range: 20, radius: 2.8, height: 4.2, score: 3500, boss: 'RUSTMOTHER' },
  undertow: { hp: 2400, speed: 9, range: 30, radius: 2.4, height: 2.4, score: 4000, boss: 'THE UNDERTOW', flying: true, noPhys: true, y0: UT_DEPTH, hbY: 3.2, under: true },
  choir: { hp: 2200, speed: 6, range: 16, radius: 3.6, height: 3, score: 4000, boss: 'THE CHOIR', flying: true, noPhys: true, y0: 9, hbY: 4.6 },
  overcast: { hp: 2600, speed: 7, range: 60, radius: 8, height: 7, score: 4500, boss: 'THE OVERCAST', flying: true, noPhys: true, y0: 30, hbY: 6.5 },
  engine: { hp: 300, speed: 0, range: 60, radius: 1.6, height: 2, score: 400, flying: true, noPhys: true, y0: 27.5, armored: true },
  boss: { hp: 2800, speed: 2.8, range: 32, radius: 3.0, height: 9, score: 5000, boss: 'WARDEN' },
};
export const isBossType = (t) => !!DEF[t]?.boss;

// Six levels of two waves; the second wave of each level brings its boss.
export const LEVELS = [
  { name: 'DOWNTOWN', sub: 'The Syndicate rolls in' },
  { name: 'STORM DISTRICT', sub: 'Oil, rain and a nest of skitters' },
  { name: 'FAULT LINE', sub: 'Something is tunnelling under the city' },
  { name: 'BROADCAST', sub: 'A hundred and fifty drones, one voice' },
  { name: 'OVERCAST', sub: 'The Syndicate takes to the sky' },
  { name: 'THE WARDEN', sub: 'Their war machine comes for you' },
];
const WAVES = [
  { level: 0, name: 'Scrap Troopers', list: { trooper: 5 }, hint: 'Press Q to pop the dial, pick a form, click to slam it down.' },
  { level: 0, name: 'TIDECALLER', list: { tidecaller: 1, trooper: 3, soaker: 3 }, hint: 'A walking water tank. It floods the street — bad news for Cinderskull, unless he goes Supernova.' },
  { level: 1, name: 'Skitter Swarm', list: { trooper: 4, skitter: 6, lancer: 2 }, hint: 'Skitters leak oil (Velocirazor beware). Shardjaw can reflect Lancer lasers with Shift.' },
  { level: 1, name: 'RUSTMOTHER', list: { rustmother: 1, howler: 2, soaker: 2, trooper: 3 }, rain: true, hint: 'The skitter queen. She lays swarms and lobs oil — Velocirazor\'s Stopwatch tears through broods.' },
  { level: 2, name: 'Tremors', list: { trooper: 5, lancer: 2, howler: 2 }, hint: 'Ultimates charge as you deal and take damage while transformed. R unleashes one.' },
  { level: 2, name: 'THE UNDERTOW', list: { undertow: 1, trooper: 3, skitter: 4 }, hint: 'It tunnels under the street: watch for the cracks and get off the warning ring. Heavy ground hits (Quadbrute\'s slams, thrown cars) jam it to the surface.' },
  { level: 3, name: 'Static', list: { soaker: 4, howler: 3, trooper: 4 }, hint: 'Shardjaw can reflect Lancer lasers with Shift. Soakers fly: Cinderskull can chase them.' },
  { level: 3, name: 'THE CHOIR', list: { choir: 1, soaker: 2 }, hint: 'Every drone is a sliver of its health. Velocirazor\'s Cyclone shreds the swarm, and the fist and twister take extra damage. Jump the scythe.' },
  { level: 4, name: 'Air Raid', list: { soaker: 5, lancer: 2, trooper: 4 }, hint: 'Climb or fly: rooftops are cover from the sky.' },
  { level: 4, name: 'THE OVERCAST', list: { overcast: 1, trooper: 2 }, hint: 'Nothing gets through its hull. Shoot out its four engines, each one kills an attack, and bring it down.' },
  { level: 5, name: 'Full Assault', list: { lancer: 3, howler: 3, trooper: 6, soaker: 3, skitter: 6 }, hint: 'Everything they have left.' },
  { level: 5, name: 'WARDEN Mk-IX', list: { boss: 1, trooper: 4, skitter: 6 }, rain: true, hint: 'The Syndicate\'s war machine. Topple it with Quadbrute\'s Earthbreaker.' },
];

// Robots walk in at the road ends and the crossroads (the city is too big to wait on ones from the
// far edge: spawnOne picks among those a fair way off but not too far). IN: how far inside the
// city's edge they may go (the bosses' clamps too).
const IN = EDGE - 8;
const SPAWNS = [];
for (const r of ROADS) SPAWNS.push([r, -(EDGE - 4)], [r, EDGE - 4], [-(EDGE - 4), r], [EDGE - 4, r]);
for (const x of ROADS) for (const z of ROADS) SPAWNS.push([x, z]);

// ------------------------------------------------------------------ models
let M = null;
function mats() {
  if (M) return M;
  M = {
    metal: new THREE.MeshStandardMaterial({ color: 0x6a717e, metalness: 0.85, roughness: 1, roughnessMap: wornRoughness(256, 0.42), normalMap: detailNormal('metal'), normalScale: new THREE.Vector2(0.6, 0.6) }),
    dark: new THREE.MeshStandardMaterial({ color: 0x3a3e48, metalness: 0.7, roughness: 1, roughnessMap: wornRoughness(256, 0.55) }),
    accent: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 0.3, 1.2) }),
    eye: new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.25, 0.2) }),
    tank: new THREE.MeshStandardMaterial({ color: 0x4aa0ff, transparent: true, opacity: 0.6, roughness: 0.05, emissive: 0x103060 }),
    oil: new THREE.MeshPhysicalMaterial({ color: 0x0a0a0c, metalness: 0.9, roughness: 0.15, clearcoat: 1, iridescence: 0.6, iridescenceIOR: 1.4 }),
    hbBg: new THREE.MeshBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.7, depthWrite: false }),
    hbFg: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 0.25, 0.5), depthWrite: false }),
    tie: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 1.4, 3) }),
  };
  return M;
}
// Machined armour: every block gets bevelled edges that catch highlights (geometry cached by size).
const _boxes = new Map();
function boxGeo(w, h, d) {
  const key = `${w}|${h}|${d}`;
  if (!_boxes.has(key)) {
    const r = Math.min(w, h, d) * 0.18;
    _boxes.set(key, r < 0.012 ? new THREE.BoxGeometry(w, h, d) : new RoundedBoxGeometry(w, h, d, 2, r));
  }
  return _boxes.get(key);
}
function box(p, w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(boxGeo(w, h, d), mat);
  m.position.set(x, y, z); m.castShadow = true; p.add(m); return m;
}
function piv(p, x = 0, y = 0, z = 0) { const g = new THREE.Group(); g.position.set(x, y, z); p.add(g); return g; }

function buildEnemy(type) {
  const mm = mats();
  const metal = mm.metal.clone();
  metal.emissive = new THREE.Color(0xffffff); metal.emissiveIntensity = 0;
  const root = new THREE.Group();
  const body = piv(root);
  const P = { metal };
  if (type === 'trooper') {
    P.legs = [];
    for (const s of [1, -1]) {
      const L = piv(body, s * 0.2, 0.92, 0);
      box(L, 0.2, 0.86, 0.24, metal, 0, -0.45, 0);
      box(L, 0.26, 0.12, 0.38, mm.dark, 0, -0.88, 0.06);
      P.legs.push(L);
    }
    box(body, 0.72, 0.78, 0.46, metal, 0, 1.36, 0);
    box(body, 0.5, 0.06, 0.02, mm.accent, 0, 1.5, 0.24);
    box(body, 0.9, 0.18, 0.5, mm.dark, 0, 1.75, 0);
    const head = piv(body, 0, 1.98, 0);
    box(head, 0.36, 0.32, 0.36, metal, 0, 0, 0);
    box(head, 0.3, 0.08, 0.02, mm.eye, 0, 0.02, 0.19);
    box(head, 0.04, 0.2, 0.04, mm.accent, 0.12, 0.25, -0.1);
    P.gunArm = piv(body, -0.48, 1.62, 0);
    box(P.gunArm, 0.16, 0.5, 0.16, metal, 0, -0.25, 0);
    box(P.gunArm, 0.14, 0.14, 0.6, mm.dark, 0, -0.55, 0.15);
    P.muzzle = piv(P.gunArm, 0, -0.55, 0.5);
    P.armL = piv(body, 0.48, 1.62, 0);
    box(P.armL, 0.16, 0.6, 0.16, metal, 0, -0.3, 0);
  } else if (type === 'soaker') {
    const hull = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), metal);
    hull.scale.set(1, 0.45, 1.1); hull.castShadow = true; body.add(hull);
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.5, 14), mm.tank);
    tank.position.set(0, 0.35, -0.15); body.add(tank);
    const noz = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.1, 0.6, 8).rotateX(Math.PI / 2), mm.dark);
    noz.position.set(0, -0.1, 0.7); body.add(noz);
    P.muzzle = piv(body, 0, -0.1, 1.0);
    box(body, 0.22, 0.06, 0.03, mm.eye, 0, 0.08, 0.64);
    P.rotors = [];
    for (const s of [1, -1]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.04, 6, 20).rotateX(Math.PI / 2), mm.accent);
      ring.position.set(s * 0.8, 0, 0); body.add(ring);
      const blade = box(body, 0.55, 0.02, 0.07, mm.dark, s * 0.8, 0.02, 0);
      P.rotors.push(blade);
      box(body, 0.3, 0.06, 0.08, metal, s * 0.5, 0, 0);
    }
  } else if (type === 'lancer') {
    box(body, 1.4, 0.6, 1.8, metal, 0, 1.55, 0);
    box(body, 1.0, 0.05, 1.2, mm.accent, 0, 1.87, 0);
    P.legs = [];
    for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const L = piv(body, sx * 0.65, 1.4, sz * 0.8);
      const seg = box(L, 0.14, 1.6, 0.14, mm.dark, sx * 0.3, -0.7, sz * 0.2);
      seg.rotation.z = sx * 0.35; seg.rotation.x = -sz * 0.2;
      P.legs.push(L);
    }
    P.cannon = piv(body, 0, 2.05, 0);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.26, 1.8, 12).rotateX(Math.PI / 2), metal);
    barrel.position.z = 0.4; barrel.castShadow = true; P.cannon.add(barrel);
    const lens = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 8), mm.eye);
    lens.position.z = 1.32; P.cannon.add(lens);
    P.lens = lens;
    P.muzzle = piv(P.cannon, 0, 0, 1.45);
  } else if (type === 'howler') {
    P.legs = [];
    for (const s of [1, -1]) {
      const L = piv(body, s * 0.35, 0.55, 0);
      box(L, 0.28, 0.55, 0.32, mm.dark, 0, -0.28, 0);
      P.legs.push(L);
    }
    box(body, 1.2, 1.0, 0.9, metal, 0, 1.05, 0);
    const dish = new THREE.Mesh(new THREE.ConeGeometry(0.62, 0.45, 24, 1, true).rotateX(-Math.PI / 2), mm.dark);
    dish.position.set(0, 1.1, 0.62); body.add(dish);
    const core = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), mm.accent);
    core.position.set(0, 1.1, 0.46); body.add(core);
    P.core = core;
    box(body, 0.14, 0.5, 0.14, metal, 0.4, 1.75, -0.2);
    box(body, 0.14, 0.7, 0.14, metal, -0.4, 1.85, -0.2);
    box(body, 0.5, 0.06, 0.02, mm.eye, 0, 1.45, 0.46);
  } else if (type === 'skitter') {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), metal);
    b.position.y = 0.45; b.scale.set(1, 0.7, 1.2); b.castShadow = true; body.add(b);
    const can = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.4, 10).rotateX(Math.PI / 2), mm.oil);
    can.position.set(0, 0.6, -0.32); body.add(can);
    box(body, 0.16, 0.05, 0.05, mm.eye, 0, 0.5, 0.36);
    P.legs = [];
    for (let k = 0; k < 6; k++) {
      const s = k < 3 ? 1 : -1, row = (k % 3) - 1;
      const L = piv(body, s * 0.22, 0.45, row * 0.22);
      const seg = box(L, 0.45, 0.04, 0.04, mm.dark, s * 0.22, -0.1, 0);
      seg.rotation.z = s * -0.6;
      L.userData.s = s; L.userData.row = row;
      P.legs.push(L);
    }
  } else if (type === 'boss') {
    P.legs = [];
    for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const L = piv(body, sx * 2.2, 6, sz * 1.8);
      const up = box(L, 0.8, 3.4, 0.8, mm.dark, sx * 0.6, -1.4, sz * 0.4);
      up.rotation.z = sx * 0.4;
      const lo = box(L, 0.7, 3.6, 0.7, metal, sx * 1.4, -4.2, sz * 0.8);
      lo.rotation.z = -sx * 0.12;
      box(L, 1.4, 0.4, 1.4, mm.dark, sx * 1.6, -5.9, sz * 0.9);
      P.legs.push(L);
    }
    box(body, 5.2, 2.6, 4.2, metal, 0, 6.6, 0);
    box(body, 5.3, 0.15, 4.3, mm.accent, 0, 7.2, 0);
    box(body, 4, 0.12, 0.05, mm.accent, 0, 6.2, 2.12);
    P.head = piv(body, 0, 8.4, 0.6);
    box(P.head, 2.2, 1.3, 2.0, metal, 0, 0, 0);
    P.lenses = [];
    for (const x of [-0.6, 0, 0.6]) {
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), mm.eye);
      l.position.set(x, 0.05, 1.02); P.head.add(l); P.lenses.push(l);
    }
    // water cannon (left), sonic dish (right), missile pods (back)
    P.water = piv(body, 3.0, 7.2, 0.6);
    const wc = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.5, 2.4, 12).rotateX(Math.PI / 2), metal); wc.castShadow = true; P.water.add(wc);
    const wt = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.4, 14), mm.tank); wt.position.set(0, 0.9, -0.6); P.water.add(wt);
    P.dishG = piv(body, -3.0, 7.2, 0.6);
    const dish = new THREE.Mesh(new THREE.ConeGeometry(1.0, 0.7, 24, 1, true).rotateX(-Math.PI / 2), mm.dark); dish.position.z = 0.8; P.dishG.add(dish);
    P.core = new THREE.Mesh(new THREE.CircleGeometry(0.7, 24), mm.accent); P.core.position.z = 0.55; P.dishG.add(P.core);
    for (const x of [-1.2, 1.2]) { box(body, 1.4, 1.4, 1.2, mm.dark, x, 8.2, -1.6); box(body, 1.0, 0.1, 0.05, mm.accent, x, 8.2, -1.0); }
  } else if (type === 'tidecaller') {
    // a walking water tower: a glass tank sloshing on four squat legs, twin cannons up front
    // and a sprinkler crown on top
    P.legs = [];
    for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const L = piv(body, sx * 1.6, 3.2, sz * 1.5);
      const up = box(L, 0.7, 2.0, 0.7, mm.dark, sx * 0.45, -0.8, sz * 0.3);
      up.rotation.z = sx * 0.45;
      box(L, 0.6, 2.2, 0.6, metal, sx * 1.0, -2.3, sz * 0.55);
      box(L, 1.2, 0.35, 1.2, mm.dark, sx * 1.1, -3.3, sz * 0.6);
      P.legs.push(L);
    }
    box(body, 3.6, 0.9, 3.2, metal, 0, 3.3, 0);
    box(body, 3.7, 0.12, 3.3, mm.accent, 0, 3.8, 0);
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.45, 2.3, 24), mm.tank);
    tank.position.y = 5.0; body.add(tank);
    P.water = new THREE.Mesh(new THREE.CylinderGeometry(1.32, 1.32, 1, 24), new THREE.MeshStandardMaterial({ color: 0x2a7ad8, roughness: 0.1, emissive: 0x0a3a80, emissiveIntensity: 0.8 }));
    P.water.position.y = 4.4; body.add(P.water);
    for (const y of [3.9, 6.15]) { const ring = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.12, 8, 28).rotateX(Math.PI / 2), mm.dark); ring.position.y = y; body.add(ring); }
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + 0.78; box(body, 0.18, 2.3, 0.18, mm.dark, Math.cos(a) * 1.5, 5.0, Math.sin(a) * 1.5); }
    P.crown = piv(body, 0, 6.4, 0);
    box(P.crown, 0.5, 0.6, 0.5, metal, 0, 0.1, 0);
    for (let k = 0; k < 4; k++) { const n = box(P.crown, 1.6, 0.14, 0.14, mm.dark, 0, 0.35, 0); n.rotation.y = k * Math.PI / 4; }
    P.head = piv(body, 0, 3.5, 1.65);
    box(P.head, 2.2, 0.5, 0.3, mm.dark, 0, 0, 0);
    box(P.head, 1.8, 0.12, 0.05, mm.eye, 0, 0.02, 0.17);
    P.cannons = [];
    for (const x of [-1.25, 1.25]) {
      const c = piv(body, x, 3.0, 1.5);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 1.6, 12).rotateX(Math.PI / 2), metal);
      barrel.position.z = 0.5; barrel.castShadow = true; c.add(barrel);
      P.cannons.push(c);
    }
  } else if (type === 'rustmother') {
    // the skitter queen: a low armoured carapace on eight legs, oil sacs on her back,
    // a cluster of eyes and grinding mandibles
    P.legs = [];
    for (let k = 0; k < 8; k++) {
      const s = k < 4 ? 1 : -1, row = (k % 4) - 1.5;
      const L = piv(body, s * 1.3, 2.3, row * 0.9);
      const up = box(L, 2.2, 0.28, 0.28, mm.dark, s * 1.0, 0.45, 0);
      up.rotation.z = s * 0.45;
      const lo = box(L, 0.24, 2.7, 0.24, metal, s * 2.05, -0.65, 0);
      lo.rotation.z = -s * 0.25;
      L.userData.s = s; L.userData.row = row;
      P.legs.push(L);
    }
    const shell = new THREE.Mesh(new THREE.SphereGeometry(1.9, 22, 14), metal);
    shell.scale.set(1, 0.55, 1.35); shell.position.y = 2.5; shell.castShadow = true; body.add(shell);
    box(body, 3.0, 0.1, 3.8, mm.accent, 0, 2.55, 0);
    P.sacs = [];
    for (const [x, z, r] of [[-0.7, -0.9, 0.7], [0.75, -0.7, 0.6], [0, -1.6, 0.55], [0, 0.1, 0.5]]) {
      const sac = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), mm.oil);
      sac.position.set(x, 3.2, z); body.add(sac); P.sacs.push(sac);
    }
    P.head = piv(body, 0, 2.3, 2.3);
    const hd = new THREE.Mesh(new THREE.SphereGeometry(0.85, 16, 12), mm.dark);
    hd.scale.set(1.1, 0.75, 0.9); hd.castShadow = true; P.head.add(hd);
    P.lenses = [];
    for (const [x, y, r] of [[-0.3, 0.25, 0.13], [0.3, 0.25, 0.13], [-0.55, 0.05, 0.1], [0.55, 0.05, 0.1], [0, 0.4, 0.09], [-0.15, 0.02, 0.08], [0.15, 0.02, 0.08]]) {
      const l = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), mm.eye);
      l.position.set(x, y, 0.7); P.head.add(l); P.lenses.push(l);
    }
    P.mandibles = [];
    for (const s of [1, -1]) {
      const m = piv(P.head, s * 0.35, -0.35, 0.55);
      const blade = box(m, 0.16, 0.16, 0.9, metal, 0, 0, 0.4);
      blade.rotation.y = -s * 0.35;
      P.mandibles.push(m);
    }
    P.muzzle = piv(body, 0, 3.6, -0.8);
  } else if (type === 'choir') {
    // the conductor: a small bright core in spinning rings. Its drones are an instanced swarm that
    // lives in world space (animChoir flies each one to its place in the current formation).
    P.core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.7, 1), mm.accent);
    body.add(P.core);
    P.rings = [];
    for (let k = 0; k < 3; k++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.1 + k * 0.35, 0.05, 6, 32), metal);
      ring.rotation.set(k * 1.1, k * 0.7, 0);
      body.add(ring); P.rings.push(ring);
    }
    P.drones = new THREE.InstancedMesh(new THREE.ConeGeometry(0.22, 0.62, 4).rotateX(Math.PI / 2), metal, CHOIR_N);
    P.eyes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.2, 0.07, 0.07).translate(0, 0.06, 0.1), mm.accent, CHOIR_N);
    P.drones.castShadow = true;
    for (const m of [P.drones, P.eyes]) { m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.count = 0; }
    P.dp = new Float32Array(CHOIR_N * 3); P.dv = new Float32Array(CHOIR_N * 3); P.shown = CHOIR_N;
    P.detached = [P.drones, P.eyes];
  } else if (type === 'undertow') {
    // a drill-headed worm. Its head and armoured segments live in world space: the body follows
    // the path the head took, so it can arc out of the street and dive back in.
    P.segs = [];
    const segGeo = new THREE.SphereGeometry(1, 18, 12), seamGeo = new THREE.TorusGeometry(1, 0.07, 6, 28);
    for (let k = 0; k < UT_SEGS; k++) {
      const g = new THREE.Group(), s = 1.75 - k * 0.06;
      const m = new THREE.Mesh(segGeo, metal); m.scale.set(s, s * 0.95, s * 0.85); m.castShadow = true; g.add(m);
      const plate = new THREE.Mesh(segGeo, mm.dark); plate.scale.set(s * 0.8, s * 0.5, s * 0.7); plate.position.y = s * 0.55; plate.castShadow = true; g.add(plate);
      const seam = new THREE.Mesh(seamGeo, mm.accent); seam.scale.setScalar(s * 0.96); seam.position.z = -s * 0.55; g.add(seam);
      for (const sx of [1, -1]) { const nub = box(g, 0.18, 0.18, 0.9, mm.dark, sx * s * 0.95, -s * 0.25, 0); nub.rotation.y = sx * 0.5; }
      P.segs.push(g);
    }
    const head = new THREE.Group();
    const collar = new THREE.Mesh(segGeo, metal); collar.scale.set(2.0, 1.9, 1.6); collar.castShadow = true; head.add(collar);
    P.drill = piv(head, 0, 0, 1.2);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1.55, 3.6, 18).rotateX(Math.PI / 2), mm.dark);
    cone.position.z = 1.8; cone.castShadow = true; P.drill.add(cone);
    for (let k = 0; k < 6; k++) {
      // a ridge running from the drill's rim to its tip
      const an = k / 6 * Math.PI * 2, c = Math.cos(an), s = Math.sin(an);
      const ridge = box(P.drill, 0.16, 0.16, 3.9, metal, c * 0.78, s * 0.78, 1.8);
      ridge.quaternion.setFromUnitVectors(FWD, _a.set(-c * 1.5, -s * 1.5, 3.6).normalize());
    }
    for (let k = 0; k < 8; k++) {
      const an = k / 8 * Math.PI * 2;
      const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.9, 6).rotateX(Math.PI / 2), metal);
      tooth.position.set(Math.cos(an) * 1.65, Math.sin(an) * 1.55, 1.3); head.add(tooth);
    }
    for (let k = 0; k < 6; k++) {
      const an = Math.PI * (0.15 + k * 0.14);
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), mm.eye);
      eye.position.set(Math.cos(an) * 1.75, Math.sin(an) * 1.6, 0.75); head.add(eye);
    }
    P.head = head;
    P.detached = [head, ...P.segs];
  } else if (type === 'overcast') {
    // a Syndicate airship: a ribbed gas envelope with a gondola slung under it, four engine pylons
    // (the engines are separate robots, so they can be shot off one by one) and a searchlight
    const skin = new THREE.MeshStandardMaterial({ color: 0x4a4e58, roughness: 0.75, metalness: 0.2, normalMap: detailNormal('metal'), normalScale: new THREE.Vector2(0.3, 0.3) });
    const env = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), skin);
    env.scale.set(5.2, 4.6, 11.5); env.castShadow = true; body.add(env);
    for (const z of [-7.5, -3.8, 0, 3.8, 7.5]) {
      const k = Math.sqrt(1 - (z / 11.5) ** 2);
      const rib = new THREE.Mesh(new THREE.TorusGeometry(1, 0.05, 6, 48), z === 0 ? mm.accent : metal);
      rib.scale.set(5.25 * k, 4.65 * k, 1); rib.position.z = z; body.add(rib);
    }
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 12), metal); nose.position.z = 11.2; body.add(nose);
    for (const s of [1, -1]) {
      box(body, 0.2, 3.4, 3.2, metal, 0, s * 3.3, -9.6);
      box(body, 3.4, 0.2, 3.2, metal, s * 3.3, 0, -9.6);
      box(body, 0.05, 3.0, 0.12, mm.accent, 0, s * 3.4, -8.05);
    }
    // gondola: lit windows, a gun turret, a searchlight and a bomb bay
    box(body, 2.6, 1.8, 7, metal, 0, -5.4, 1);
    box(body, 2.66, 0.25, 5.6, mm.eye, 0, -5.05, 1.3);
    for (const [x, z] of [[1, 3.5], [-1, 3.5], [1, -1.5], [-1, -1.5]]) box(body, 0.25, 1.4, 0.25, mm.dark, x, -4.2, z);
    box(body, 0.3, 0.3, 1.4, mm.dark, 0, -6.45, 4.6);
    P.muzzle = piv(body, 0, -6.45, 5.3);
    P.lamp = piv(body, 0, -6.6, 2.6);
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, 0.6, 16), mm.dark); P.lamp.add(housing);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.5, 16).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2.8, 2.2) }));
    lens.position.y = -0.31; P.lamp.add(lens);
    P.bay = piv(body, 0, -6.5, -1.5);
    for (const [x, y, z] of OC_PODS) box(body, 3.4, 0.3, 0.5, mm.dark, Math.sign(x) * 5.3, y, z);
    P.beamMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.5, 1.1), transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false }); // (its side is picked per frame in animOvercast)
    P.discMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.5, 1.1), transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false });
    P.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 4.2, 1, 28, 1, true).translate(0, -0.5, 0), P.beamMat);
    P.disc = new THREE.Mesh(new THREE.CircleGeometry(4.2, 32).rotateX(-Math.PI / 2), P.discMat);
    P.beam.matrixAutoUpdate = false; // (animOvercast sets its matrix)
    P.beam.visible = P.disc.visible = false;
    P.detached = [P.beam, P.disc];
  } else if (type === 'engine') {
    // one of the Overcast's engines: a nacelle with a glowing intake and a propeller
    const nac = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.9, 3.2, 18).rotateX(Math.PI / 2), metal);
    nac.castShadow = true; body.add(nac);
    const intake = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.1, 8, 24), mm.accent); intake.position.z = 1.6; body.add(intake);
    P.prop = piv(body, 0, 0, -1.85);
    for (let k = 0; k < 3; k++) { const b = box(P.prop, 0.26, 2.8, 0.08, mm.dark, 0, 0, 0); b.rotation.z = k * Math.PI / 3; }
    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), metal); hub.position.z = -1.85; body.add(hub);
  }
  for (const o of P.detached || []) o.traverse((m) => { if (m.isMesh) m.frustumCulled = false; });
  // health bar
  const hb = new THREE.Group();
  const w = DEF[type].boss ? 5 : 1.2;
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.06, 0.16), mm.hbBg);
  const fg = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.1).translate(w / 2, 0, 0), mm.hbFg);
  fg.position.set(-w / 2, 0, 0.01);
  hb.add(bg, fg); hb.visible = false;
  root.add(hb);
  P.hb = hb; P.hbFg = fg;
  // "tied up" ring
  const tie = new THREE.Mesh(new THREE.TorusGeometry(1, 0.05, 6, 24).rotateX(Math.PI / 2), mm.tie);
  tie.visible = false; root.add(tie); P.tie = tie;
  root.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
  return { root, body, P };
}

// ------------------------------------------------------------------ manager
export class Enemies {
  constructor(scene) {
    this.scene = scene;
    this.list = [];
    this.orbs = [];
    this.sonics = [];
    this.waves = new Waves(this);
    this.orbGeo = new THREE.SphereGeometry(0.32, 14, 10);
    this.orbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2.6, 1.0) });
    this.byId = new Map(); // robots by network id (multiplayer refers to them by id)
    this.seq = 0; this.orbSeq = 0;
  }

  spawn(type, x, z) {
    const d = DEF[type];
    // co-op: bosses get tougher with every extra player
    const hp = Math.round(d.hp * (G.diff?.hp ?? 1) * (d.boss ? G.mp?.bossScale ?? 1 : 1));
    const e = this.make(type, ++this.seq, x, z, hp);
    e.yaw = Math.atan2(G.player.pos.x - x, G.player.pos.z - z);
    e.root.position.copy(e.pos);
    G.fx.emit('add', e.pos.clone().setY(e.pos.y + 1), { count: 16, color: 0xff2d8a, spread: 4, life: [0.3, 0.6], size: [0.2, 0.4], intensity: 2 });
    return e;
  }

  // a guest's stand-in for a robot the host simulates: it only moves and animates as told
  addReplica(type, id, x, y, z, yaw, hp) {
    const e = this.make(type, id, x, z, hp);
    e.pos.y = y; e.yaw = yaw;
    e.net = { p: e.pos.clone(), v: new V3(), t: null, age: 0, yaw };
    e.root.position.copy(e.pos);
    return e;
  }
  removeReplica(e) {
    e.dead = true;
    this.scene.remove(e.root);
    for (const o of e.P.detached || []) this.scene.remove(o);
    this.list.splice(this.list.indexOf(e), 1);
    this.byId.delete(e.id);
    const me = G.me;
    if (me?.held?.ref === e) { me.held = null; me.st.holding = null; }
  }

  make(type, id, x, z, hp) {
    const d = DEF[type];
    const { root, body, P } = buildEnemy(type);
    const e = {
      type, root, body, P, ...d, hp, maxHp: hp, boss: !!d.boss || !!d.armored, bossName: d.boss || null, topple: 0,
      pos: new V3(x, d.y0 ?? (d.flying ? 12 : 0), z), kv: new V3(), yaw: 0, t: rand(0, 10),
      cd: rand(1, 2.5), stun: 0, tied: 0, trip: 0, burn: 0, caged: null, grabbed: false, thrown: false, lifted: 0,
      strafe: Math.random() < 0.5 ? 1 : -1, strafeT: rand(2, 5), stuckT: 0, lastPos: new V3(x, 0, z), detour: 0, detourDir: 1,
      hitFlash: 0, dead: false, orbit: rand(0, 6.28), oilT: rand(2, 5), burst: 0, burstT: 0, charge: 0, aimPt: new V3(), phase: 0, summoned: 0,
      altitude: rand(6.5, 9), id, netRef: ['E', id],
    };
    this.scene.add(root);
    for (const o of P.detached || []) this.scene.add(o);
    this.list.push(e);
    this.byId.set(id, e);
    return e;
  }

  center(e, out = new V3()) {
    return out.copy(e.pos).setY(e.flying ? e.pos.y : e.pos.y + e.height * 0.5);
  }

  alive() { return this.list.length; }

  nearest(pos, maxD, filter = null) {
    let best = null, bd = maxD;
    for (const e of this.list) {
      if (e.dead || e.under || (filter && !filter(e))) continue;
      const d = Math.hypot(e.pos.x - pos.x, e.pos.z - pos.z) - e.radius;
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  aimTarget(o, dir, maxD, maxAng) {
    let best = null, ba = maxAng;
    for (const e of this.list) {
      if (e.dead || e.grabbed || e.under) continue;
      const c = this.center(e, _v).sub(o);
      const d = c.length();
      if (d > maxD || d < 1) continue;
      const ang = Math.acos(clamp(c.dot(dir) / d, -1, 1)) - Math.atan(e.radius / d) * 0.8;
      if (ang < ba && !G.world.lineBlocked(o, this.center(e, _v2))) { ba = ang; best = e; }
    }
    return best;
  }

  damage(e, amt, o = {}) {
    const M = G.mp;
    if (M) {
      // in multiplayer a blow may belong to another machine (see Multiplayer.intercept)
      if (M.intercept(e, amt, o)) return;
      M.as(M.efx, () => this.applyDamage(e, amt, o));
      return;
    }
    this.applyDamage(e, amt, o);
  }
  applyDamage(e, amt, o) {
    if (e.dead) return;
    // the Undertow under the street can't be hurt, but a heavy enough blow overhead jams it
    if (e.under) { if (e.type === 'undertow' && amt >= 15 && !o.silent) this.jam(e); return; }
    if (e.type === 'choir' && e.dense) amt *= 1.6;          // packed into a fist or a twister
    if (e.type === 'undertow' && e.act?.kind === 'jam') amt *= 1.5;
    if (e.type === 'overcast' && !e.ocPhase) {                // in the air its hull can't be hurt at all
      if (!o.silent) {
        G.fx.sparks(this.center(e, _v), 0x9ab0c8, 4, 4);
        if (e.t - (e.armorMsg ?? -99) > 8) { e.armorMsg = e.t; say('toast', 'The hull is armoured: shoot out its engines to bring it down!', 1.8); }
      }
      return;
    }
    if (e.boss) { if (o.stun) o.stun *= 0.15; if (o.knock) o.knock = o.knock.clone ? o.knock.clone().multiplyScalar(0.04) : o.knock; }
    // everything the player's alien does to robots charges the ultimate (not the ultimate itself)
    if (!o.noCharge && !o.net) G.ult?.gain(Math.min(amt, e.hp) / 12);
    // every distinct blow extends the combo; per-frame damage (heat ray, vortex, fire) is silent and doesn't
    // (o.net: a teammate's blow relayed to the host, which counts toward their combo, not the host's)
    if (!o.silent && !o.net) G.combo?.hit();
    e.lastMult = o.mult ?? G.combo?.mult ?? 1; // the kill scores at the multiplier of whoever landed it
    e.hp -= amt;
    e.hitFlash = 0.1;
    if (o.knock && o.knock.isVector3 && !e.grabbed) e.kv.add(o.knock);
    if (o.stun) e.stun = Math.max(e.stun, o.stun);
    if (o.trip && !e.boss && !e.flying) e.trip = Math.max(e.trip, o.trip);
    if (o.burn) e.burn = Math.max(e.burn, o.burn);
    if (!o.silent) { G.fx.sparks(this.center(e, _v), 0xffc070, 6, 6); G.audio.play('hit', 0.05); }
    if (e.hp <= 0) this.kill(e);
  }

  aoe(c, r, dmg, o = {}) {
    let n = 0;
    for (const e of this.list.slice()) {
      if (e.dead || e === o.exclude) continue;
      const ec = this.center(e, _v);
      const d = ec.distanceTo(c);
      if (d > r + e.radius) continue;
      n++;
      const fall = 1 - clamp(d / (r + e.radius), 0, 1) * 0.5;
      let knock = null;
      if (o.knock || o.up) {
        knock = new V3(e.pos.x - c.x, 0, e.pos.z - c.z);
        if (knock.lengthSq() < 1e-4) knock.set(rand(-1, 1), 0, rand(-1, 1));
        knock.normalize().multiplyScalar((o.knock || 0) * fall);
        knock.y = (o.up || 0) * fall;
      }
      this.damage(e, dmg * fall, { knock, stun: o.stun, burn: o.burn, silent: o.silent, noCharge: o.noCharge });
    }
    return n;
  }

  // Quadbrute and Velocirazor handle robots directly. These run on whichever machine owns the
  // robot; a co-op guest applies them to its stand-in and sends them to the host (Multiplayer.op).
  grab(e) { e.grabbed = true; e.caged = null; G.mp?.op('grab', e); }
  release(e, stun = 0.5) {
    e.grabbed = false; e.holder = null;
    e.stun = Math.max(e.stun, stun);
    G.mp?.op('release', e, stun);
  }
  throwEnemy(e, vel) {
    e.grabbed = false; e.holder = null;
    e.thrown = true;
    e.kv.copy(vel);
    e.stun = Math.max(e.stun, 2);
    G.mp?.op('throw', e, vel);
  }
  // PILEDRIVER: slammed into the street at pos
  pile(e, pos) {
    e.grabbed = false; e.holder = null;
    e.pos.copy(pos);
    e.stun = Math.max(e.stun, 2.2); e.trip = Math.max(e.trip, 2.2);
    G.mp?.op('pile', e, pos);
  }
  tie(e) { e.tied = 6; e.stun = Math.max(e.stun, 6); G.mp?.op('tie', e); }
  // SPIRE LAUNCH (Shardjaw): thrown straight up at vy, held hanging at the top for hang seconds,
  // then dropped. e.launched until it lands, so a Quadbrute can Skyhook it on the way.
  launch(e, vy, hang = 0) {
    e.caged = null;
    e.kv.set(0, vy, 0);
    e.launched = { hang, top: false };
    e.fallDmg = true;
    e.stun = Math.max(e.stun, 2 * vy / 30 + hang + 0.6); // (no shooting from the air)
    G.mp?.op('launch', e, [vy, hang]);
  }
  launchTick(e) {
    const L = e.launched;
    if (L === true) return; // (a co-op replica: the host's flag)
    // caught on the way (a Skyhook): its fists have it now, and it doesn't fly on once let go
    if (e.grabbed || e.flying) { e.launched = null; e.lifted = 0; e.kv.set(0, 0, 0); return; }
    if (!L.top) {
      if (e.kv.y > 0) return;
      L.top = true;
      if (L.hang > 0) { e.lifted = L.hang; e.kv.set(0, 0, 0); } // (lifted: physics off, a wobble)
    } else if (e.lifted <= 0 && e.kv.y === 0 && e.pos.y <= G.world.groundY(e.pos.x, e.pos.z, e.pos.y + 0.5) + 0.05) e.launched = null;
  }

  vortexPull(c, r, dt, power) {
    if (G.mp?.guest) return; // the host pulls robots into a guest's vortex (from its player state)
    for (const e of this.list) {
      // the Choir can't be lifted, but the funnel tears its drones apart
      if (e.type === 'choir' && !e.dead && Math.hypot(e.pos.x - c.x, e.pos.z - c.z) < r + e.radius) {
        this.damage(e, 45 * dt * power, { silent: true });
        if (!e.shredMsg) { e.shredMsg = true; say('toast', 'The Cyclone shreds the swarm!', 1.4); }
        continue;
      }
      if (e.dead || e.boss || e.grabbed) continue;
      const dx = e.pos.x - c.x, dz = e.pos.z - c.z, d = Math.hypot(dx, dz);
      if (d > r) continue;
      e.lifted = 0.2;
      e.caged = null;
      const a = Math.atan2(dz, dx) + dt * 5 * power;
      const nr = Math.max(1.4, d - dt * 9 * power);
      e.pos.x = c.x + Math.cos(a) * nr; e.pos.z = c.z + Math.sin(a) * nr;
      const ty = (e.flying ? e.altitude : 0) + (2 + (r - nr) * 0.4) * power;
      e.pos.y = lerp(e.pos.y, ty, 1 - Math.exp(-dt * 3));
      e.yaw += dt * 12;
      e.kv.set(0, 0, 0);
      e.stun = Math.max(e.stun, 0.4);
      this.damage(e, 14 * dt * power, { silent: true });
    }
  }
  vortexRelease() {
    if (G.mp?.guest) return;
    for (const e of this.list) if (e.lifted > 0) { e.lifted = 0; e.kv.set(rand(-4, 4), 2, rand(-4, 4)); e.fallDmg = true; }
  }

  kill(e) {
    if (e.dead) return;
    e.dead = true;
    const c = this.center(e, new V3());
    const big = !!e.bossName;
    G.fx.explosion(c, big ? 3 : e.armored ? 1.4 : e.type === 'skitter' ? 0.5 : 0.8);
    G.fx.debris(c, 0x2a2c33, big ? 40 : e.armored ? 16 : 10, 9);
    if (e.pos.y < 3) G.fx.decal('scorch', e.pos.x, e.pos.z, big ? 10 : 2.5, 30);
    G.audio.play('enemyDie', 0.04);
    if (big) {
      G.audio.play('explode'); G.fx.shake(1.5);
      for (let k = 0; k < 6; k++) setTimeout(() => G.fx.explosion(c.clone().add(new V3(rand(-4, 4), rand(-3, 3), rand(-4, 4))), 1.5), k * 180);
      if (e.type === 'tidecaller') { G.fx.water(c, 60, { x: 0, y: 8, z: 0 }, 9); for (let k = 0; k < 6; k++) G.world.addZone('puddle', e.pos.x + rand(-5, 5), e.pos.z + rand(-5, 5), 3, 20); }
      if (e.type === 'rustmother') for (let k = 0; k < 5; k++) G.world.addZone('oil', e.pos.x + rand(-5, 5), e.pos.z + rand(-5, 5), 2.5, 30);
      if (e.type === 'choir') {
        // the swarm falls out of the sky
        const dp = e.P.dp;
        for (let i = 0; i < 24; i++) { const j = ((Math.random() * CHOIR_N) | 0) * 3; G.fx.sparks(new V3(dp[j], dp[j + 1], dp[j + 2]), 0xff6ab0, 6, 7); }
        G.fx.debris(c, 0x2a2c33, 60, 12);
      }
      if (e.type === 'undertow') {
        // its body crumbles back into the hole
        for (const s of e.P.segs) if (s.visible) G.fx.debris(s.position.clone(), 0x3a3228, 6, 8);
        G.fx.dust(c.clone().setY(0.3), 40, 3.5, 0x6a5a44);
      }
      if (e.type === 'overcast') {
        // the engines go with it, and the wreck rains onto the street
        for (const p of this.list.slice()) if (p.type === 'engine' && p.ship === e.id) this.kill(p);
        for (let k = 0; k < 8; k++) setTimeout(() => G.fx.explosion(c.clone().add(new V3(rand(-5, 5), rand(-3, 3), rand(-11, 11))), 2), k * 140);
        G.fx.debris(c, 0x2a2c33, 80, 14);
        G.fx.decal('crater', e.pos.x, e.pos.z, 12, 60);
      }
      say('banner', `${e.bossName} DOWN`, `+${e.score.toLocaleString()}`, 2.5, '#39ff7a');
    }
    G.score += Math.round(e.score * (e.lastMult ?? G.combo?.mult ?? 1));
    const me = G.me ?? G.player;
    if (me.held?.ref === e) { me.held = null; me.st.holding = null; }
    this.scene.remove(e.root);
    for (const o of e.P.detached || []) this.scene.remove(o);
    this.list.splice(this.list.indexOf(e), 1);
    this.byId.delete(e.id);
    const drops = big ? 5 : e.armored ? 1 : Math.random() < 0.2 ? 1 : 0;
    for (let k = 0; k < drops; k++) this.dropOrb(c.clone().add(new V3(rand(-2, 2), 0, rand(-2, 2))), ++this.orbSeq);
  }

  dropOrb(p, id = ++this.orbSeq) {
    const m = new THREE.Mesh(this.orbGeo, this.orbMat);
    p.y = Math.max(G.world.groundY(p.x, p.z, p.y) + 0.8, 0.8);
    m.position.copy(p);
    this.scene.add(m);
    this.orbs.push({ mesh: m, pos: p, life: 25, t: rand(0, 6), id });
  }
  takeOrb(id) {
    const o = this.orbs.find((q) => q.id === id);
    if (o) o.life = 0;
  }

  // ------------------------------------------------------------------ attacks
  fireBullet(e) {
    const P = G.player;
    const src = e.P.muzzle.getWorldPosition(new V3());
    const tgt = P.center(_v).add(new V3(rand(-0.4, 0.4), rand(-0.3, 0.3), rand(-0.4, 0.4)));
    const dir = tgt.sub(src).normalize();
    G.proj.spawn('bullet', src, dir.multiplyScalar(36), { owner: 'enemy', dmg: 6, source: e });
    G.fx.emit('add', src, { count: 3, color: 0xffd070, spread: 1.5, life: [0.05, 0.12], size: [0.2, 0.3], intensity: 3 });
  }
  fireWater(e, from, at = null) {
    const P = G.player;
    const src = from || e.P.muzzle.getWorldPosition(new V3());
    const tgt = at ? _v.copy(at) : P.center(_v).add(new V3(rand(-1, 1), 0, rand(-1, 1)));
    const d = tgt.clone().sub(src);
    const T = clamp(d.length() / 20, 0.3, 1.6);
    const vel = d.divideScalar(T); vel.y += 0.5 * 9 * T;
    G.proj.spawn('water', src, vel, { owner: 'enemy', dmg: 4, source: e });
    G.audio.play('splash', 0.15);
  }
  fireLaser(e, from, aim) {
    const P = G.player, W = G.world;
    const dir = aim.clone().sub(from).normalize();
    let len = Math.min(W.raycast(from, dir, 60), 60);
    let end = from.clone().addScaledVector(dir, len);
    // crystal pillars block lasers
    for (const c of G.crystals.list) {
      if (!c.solid || c.hp <= 0) continue;
      const cp = _v2.set(c.x, Math.min(from.y, c.h * 0.6), c.z);
      if (pointSegDist(cp, from, end) < c.r) { len = from.distanceTo(cp); end = from.clone().addScaledVector(dir, len); G.crystals.damage(c, 20); break; }
    }
    const pc = P.center(new V3());
    let hitPlayer = pointSegDist(pc, from, end) < P.radius + 0.35 && pc.distanceTo(from) < len + 1;
    if (hitPlayer) {
      const res = P.hurt(24, 'laser');
      if (res === 'reflect') {
        end = pc.clone();
        // redirect along where Shardjaw is aiming
        const out = P.aim.point.clone().sub(pc).normalize();
        const rLen = Math.min(W.raycast(pc, out, 70), 70);
        const rEnd = pc.clone().addScaledVector(out, rLen);
        for (const t of this.list.slice()) {
          if (pointSegDist(this.center(t, _v), pc, rEnd) < t.radius + 0.6) this.damage(t, t.boss ? 90 : 75, { burn: 1 });
        }
        G.fx.beam(pc, rEnd, 0x7affb0, 0.22, 0.3, 3.5);
        G.fx.burst(pc, 0x7affb0, 0.3, 1.6, 0.25, 0.8);
        G.audio.play('reflect');
        G.hud.toast('Laser redirected!', 0.9);
      } else if (res !== 'dodge' && res !== 'immune') end = pc.clone();
    }
    G.fx.beam(from, end, 0xff2050, 0.18, 0.22, 3.5);
    G.fx.sparks(end, 0xff6080, 8, 6);
    if (end.y < 0.3) G.fx.decal('scorch', end.x, end.z, 0.9, 12);
    G.audio.play('laser', 0.05);
  }
  fireSonic(e, origin, maxR = 20, dmg = 11) { this.addSonic(origin.clone(), maxR, dmg); }
  addSonic(c, maxR, dmg) {
    const ring = { c, r: 0.5, maxR, speed: 15, hit: false, hitCr: new Set(), dmg };
    this.sonics.push(ring);
    for (const [y, k] of [[0, 1], [0.9, 0.8], [1.8, 0.6]]) {
      G.fx.ring(c.clone().setY(c.y - 0.9 + y), 0xff4ab0, 0.5, maxR, maxR / 15, { intensity: 1.6 * k, alpha: 0.9 });
    }
    G.audio.play('sonic', 0.1);
  }
  fireMissile(e, from) {
    const vel = new V3(rand(-4, 4), 14, rand(-4, 4));
    // target: in co-op, every copy of the missile homes on the player it was fired at
    G.proj.spawn('missile', from, vel, { owner: 'enemy', dmg: 16, source: e, life: 6, target: G.player.pid });
  }
  // a lobbed glob of oil that leaves a slick where it lands
  fireOil(e, from, at) {
    const d = at.clone().sub(from);
    const T = clamp(d.length() / 16, 0.6, 1.8);
    const vel = d.divideScalar(T); vel.y += 0.5 * 9 * T;
    G.proj.spawn('oil', from, vel, { owner: 'enemy', dmg: 10, source: e, life: 5 });
    G.audio.play('splash', 0.1);
  }
  // a lobbed chunk of street (the Undertow spits them)
  fireRock(e, from, at) {
    const d = at.clone().sub(from);
    const T = clamp(d.length() / 18, 0.6, 1.6);
    const vel = d.divideScalar(T); vel.y += 0.5 * 14 * T;
    G.proj.spawn('rock', from, vel, { owner: 'enemy', dmg: 14, source: e, life: 5 });
  }

  // ------------------------------------------------------------------ update
  // noAI: robots keep their physics (knockback, falling) but don't think, attack or spawn;
  // used while an ultimate cutscene plays
  update(dt, { noAI = false } = {}) {
    const P = G.player, W = G.world;
    const crystalCols = G.crystals.colliders();
    for (const e of this.list.slice()) {
      if (e.dead || e.rival != null) continue;
      e.t += dt;
      e.stun = Math.max(0, e.stun - dt);
      e.topple = Math.max(0, e.topple - dt);
      e.tied = Math.max(0, e.tied - dt);
      e.trip = Math.max(0, e.trip - dt);
      e.lifted = Math.max(0, e.lifted - dt);
      // the big movers can't be stunned, tied, caged or lifted (they'd hang frozen in the air),
      // and nothing burns underground
      if (e.noPhys) { e.stun = e.tied = e.trip = e.lifted = 0; e.caged = null; if (e.under) e.burn = 0; }
      if (e.burn > 0) {
        e.burn -= dt;
        e.hp -= 7 * dt;
        if (e.hp <= 0) { this.kill(e); continue; }
      }
      const disabled = e.stun > 0 || e.tied > 0 || e.caged || e.grabbed || e.thrown || e.lifted > 0;

      // ---------- physics
      if (e.launched) this.launchTick(e);
      if (!e.grabbed && e.lifted <= 0 && !e.noPhys) {
        const py = e.pos.y;
        e.pos.addScaledVector(e.kv, dt);
        // (from where it was before this step, so a fast fall onto a roof lands on it; the top of
        // the Overcast is ground too, for its boarding crew)
        const gy0 = W.groundY(e.pos.x, e.pos.z, Math.max(py, e.pos.y));
        const dk = e.flying ? null : this.deckY(e.pos.x, e.pos.z, Math.max(py, e.pos.y));
        const gy = dk && dk.y > gy0 ? dk.y : gy0;
        if (e.flying && !e.thrown && e.hp > 0) {
          e.kv.multiplyScalar(Math.exp(-3 * dt));
          if (e.fallDmg) e.fallDmg = false;
        } else {
          const air = e.pos.y > gy + 0.02 || e.kv.y > 0;
          if (air) e.kv.y -= 30 * dt;
          if (e.pos.y <= gy && e.kv.y <= 0) {
            if (e.thrown || (e.fallDmg && e.kv.y < -8)) this.slam(e);
            e.pos.y = gy; e.kv.y = 0; e.fallDmg = false;
            e.kv.x *= Math.exp(-7 * dt); e.kv.z *= Math.exp(-7 * dt);
          }
        }
        e.deck = dk && gy === dk.y && e.pos.y <= gy + 0.02 ? dk.ship : null; // (riding it: ocFrame)
        const hit = W.resolveCircle(e.pos, e.radius, crystalCols);
        if (hit && e.thrown && e.kv.length() > 8) this.slam(e);
        if (e.dead) continue;
        if (e.thrown) {
          for (const o of this.list) {
            if (o === e || o.dead) continue;
            if (this.center(o, _v).distanceTo(this.center(e, _v2)) < o.radius + e.radius + 0.3) { this.damage(o, 35, { knock: e.kv.clone().multiplyScalar(0.5), stun: 1 }); this.slam(e); break; }
          }
          if (e.dead) continue;
        }
      }

      // ---------- AI
      // co-op: each robot hunts one of the players (G.player stands in for it while it thinks)
      const T = G.mp ? G.mp.targetFor(e) : P;
      const toP = _v3.set(T.pos.x - e.pos.x, 0, T.pos.z - e.pos.z);
      const dist = toP.length();
      if (!disabled && !G.over && !noAI) {
        const wantYaw = Math.atan2(toP.x, toP.z);
        e.yaw = turnToward(e.yaw, wantYaw, (e.boss ? 1.2 : 6) * dt);
        G.player = T;
        try { this.think(e, dt, dist, toP); } finally { G.player = P; }
        if (T !== P) T.afterThink();
      }
      if (e.boarder != null) this.keepAboard(e);
      // stuck → detour sideways for a moment
      if (!noAI) e.stuckT += dt;
      if (e.stuckT > 1) {
        if (e.pos.distanceTo(e.lastPos) < 0.6 && dist > e.range * 0.8 && !disabled) { e.detour = 1.6; e.detourDir = Math.random() < 0.5 ? 1 : -1; }
        e.lastPos.copy(e.pos); e.stuckT = 0;
      }
      // separation
      for (const o of this.list) {
        if (e.noPhys) break;
        if (o === e || o.dead || o.grabbed || e.grabbed || o.rival != null) continue;
        const dx = e.pos.x - o.pos.x, dz = e.pos.z - o.pos.z, rr = e.radius + o.radius, d2 = dx * dx + dz * dz;
        if (d2 < rr * rr && d2 > 1e-6 && Math.abs(e.pos.y - o.pos.y) < 2) {
          const d = Math.sqrt(d2), push = (rr - d) * 0.5;
          e.pos.x += dx / d * push; e.pos.z += dz / d * push;
        }
      }

      // ---------- visuals
      // (purely cosmetic, so a co-op host doesn't send it: guests animate their own copies)
      if (G.mp) G.mp.as(null, () => this.animate(e, dt, disabled));
      else this.animate(e, dt, disabled);
    }

    if (!noAI) this.tickSonics(dt, P);
    this.tickOrbs(dt, P);
    if (!noAI) this.waves.update(dt);
  }

  // a guest moves its stand-ins toward where the host last said they were, and animates them
  updateReplicas(dt) {
    const me = G.me;
    for (const e of this.list) {
      if (!e.net) continue;
      e.t += dt;
      const n = e.net;
      n.age += dt;
      if (me.held?.ref !== e) { // the one in our own fists goes where we carry it
        _v.copy(n.p).addScaledVector(n.v, Math.min(n.age, 0.25));
        if (e.pos.distanceToSquared(_v) > 64) e.pos.copy(_v);
        else e.pos.lerp(_v, 1 - Math.exp(-dt * 12));
        e.yaw += wrapAngle(n.yaw - e.yaw) * (1 - Math.exp(-dt * 12));
      }
      const disabled = e.stun > 0 || e.tied > 0 || e.caged || e.grabbed || e.thrown || e.lifted > 0;
      this.animate(e, dt, disabled);
    }
    this.tickSonics(dt, me);
    this.tickOrbs(dt, me);
  }

  // sonic rings (each machine checks its own player against its copy of the ring)
  tickSonics(dt, P) {
    const pc = P.center(new V3());
    for (let i = this.sonics.length - 1; i >= 0; i--) {
      const s = this.sonics[i];
      s.r += s.speed * dt;
      const d = Math.hypot(pc.x - s.c.x, pc.z - s.c.z);
      if (!s.hit && Math.abs(d - s.r) < 1.1 && pc.y < s.c.y + 3 && pc.y > s.c.y - 2.5) {
        s.hit = true;
        if (!(P.form === 'velo' && P.pos.y > s.c.y + 1)) P.hurt(s.dmg, 'sonic');
      }
      for (const c of G.crystals.list) {
        if (!c.solid || s.hitCr.has(c)) continue;
        if (Math.abs(Math.hypot(c.x - s.c.x, c.z - s.c.z) - s.r) < c.r + 0.3) { s.hitCr.add(c); G.crystals.damage(c, 45); }
      }
      if (s.r > s.maxR) this.sonics.splice(i, 1);
    }
  }

  tickOrbs(dt, P) {
    const fx = G.fx, pc = P.center(new V3());
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const o = this.orbs[i];
      o.t += dt; o.life -= dt;
      o.mesh.position.set(o.pos.x, o.pos.y + Math.sin(o.t * 3) * 0.2, o.pos.z);
      o.mesh.scale.setScalar(o.life < 3 ? (Math.sin(o.t * 20) > 0 ? 1 : 0.4) : 1 + Math.sin(o.t * 5) * 0.1);
      if (Math.random() < 0.2) fx.emit('add', o.mesh.position, { count: 1, color: 0x39ff7a, spread: 0.5, up: 1.5, life: [0.3, 0.6], size: [0.1, 0.2], intensity: 2 });
      if (o.life > 0 && !P.down && o.pos.distanceTo(pc) < P.radius + 1.3) {
        P.hp = Math.min(P.maxHp, P.hp + (P.form === 'boy' ? 30 : 60));
        G.audio.play('pickup');
        fx.emit('add', o.pos, { count: 20, color: 0x39ff7a, spread: 4, life: [0.3, 0.6], size: [0.1, 0.2], intensity: 2.5 });
        o.life = 0;
        G.mp?.orbTaken(o.id);
      }
      if (o.life <= 0) { this.scene.remove(o.mesh); this.orbs.splice(i, 1); }
    }
  }

  slam(e) {
    // thrown or dropped robots crash
    const c = this.center(e, new V3());
    G.fx.dust(c, 10, 1.2);
    G.fx.sparks(c, 0xffc060, 14, 9);
    G.fx.shake(0.25);
    G.audio.play('punch');
    const wasThrown = e.thrown;
    e.thrown = false; e.fallDmg = false;
    e.kv.set(0, 0, 0);
    e.stun = Math.max(e.stun, 1);
    // (e.dropDmg: dropped from a height by Cinderskull's Sky Carry: the fall's damage, by height)
    const drop = e.dropDmg; e.dropDmg = undefined;
    if (wasThrown && drop == null) this.aoe(c, 3.5, 30, { exclude: e, knock: 8, up: 4 });
    this.damage(e, drop ?? (wasThrown ? 50 : 15), {});
  }

  think(e, dt, dist, toP) {
    const P = G.player, W = G.world;
    const dir = toP.clone().divideScalar(Math.max(dist, 0.01));
    const side = new V3(-dir.z, 0, dir.x);
    const move = new V3();
    e.strafeT -= dt;
    if (e.strafeT <= 0) { e.strafe *= -1; e.strafeT = rand(2, 5); }
    const pc = P.center(new V3());
    const eye = this.center(e, new V3());
    e.cd -= dt;
    // these move themselves
    if (e.type === 'choir') { this.choirThink(e, dt, dist, pc); this.choirKeep(e, dt); return; }
    if (e.type === 'undertow') return this.utThink(e, dt, dist, pc);
    if (e.type === 'overcast') return this.ocThink(e, dt, dist, pc);
    if (e.type === 'engine') return this.podThink(e, dt, dist, pc);

    if (e.type === 'skitter') {
      e.orbit += dt * 1.4 * e.strafe;
      if (e.dart > 0) {
        e.dart -= dt;
        move.copy(dir).multiplyScalar(2.2);
        if (dist < P.radius + e.radius + 0.5 && !e.bit) { e.bit = true; P.hurt(6, 'melee', { attacker: e }); G.audio.play('hit'); }
      } else {
        const tgt = new V3(P.pos.x + Math.cos(e.orbit) * 5.5, 0, P.pos.z + Math.sin(e.orbit) * 5.5);
        move.subVectors(tgt, e.pos).setY(0);
        if (move.length() > 1) move.normalize();
        if (e.cd <= 0 && dist < 9) { e.dart = 0.45; e.bit = false; e.cd = rand(1.2, 2.2); }
      }
      e.oilT -= dt;
      if (e.oilT <= 0) { e.oilT = rand(4, 7); W.addZone('oil', e.pos.x, e.pos.z, 1.8, 35); }
    } else if (e.type === 'boss') {
      if (dist > e.range) move.copy(dir); else if (dist < 14) move.copy(dir).negate().multiplyScalar(0.5); else move.copy(side).multiplyScalar(0.4 * e.strafe);
      this.bossThink(e, dt, dist, pc);
    } else if (e.type === 'tidecaller') {
      if (dist > e.range) move.copy(dir); else if (dist < 10) move.copy(dir).negate().multiplyScalar(0.6); else move.copy(side).multiplyScalar(0.5 * e.strafe);
      if (e.act) move.multiplyScalar(0.3);
      this.tideThink(e, dt, dist, pc);
    } else if (e.type === 'rustmother') {
      if (e.act?.kind === 'pounce') move.set(0, 0, 0);
      else if (dist > e.range) move.copy(dir); else if (dist < 8) move.copy(dir).negate().multiplyScalar(0.7); else move.copy(side).multiplyScalar(0.8 * e.strafe);
      this.rustThink(e, dt, dist, pc);
    } else {
      if (dist > e.range * 0.85) move.copy(dir);
      else if (dist < e.range * 0.4) move.copy(dir).negate();
      else move.copy(side).multiplyScalar(e.strafe * 0.7);
      if (e.type === 'trooper') {
        if (e.burst > 0) {
          e.burstT -= dt;
          if (e.burstT <= 0) { this.fireBullet(e); e.burst--; e.burstT = 0.13; }
        } else if (e.cd <= 0 && dist < e.range && !W.lineBlocked(eye, pc)) { e.burst = 3; e.burstT = 0; e.cd = rand(1.6, 2.6); }
        if (e.burst > 0) move.multiplyScalar(0.3);
      } else if (e.type === 'soaker') {
        if (e.burst > 0) {
          e.burstT -= dt;
          if (e.burstT <= 0) { this.fireWater(e); e.burst--; e.burstT = 0.11; }
        } else if (e.cd <= 0 && dist < e.range + 4 && !W.lineBlocked(eye, pc)) { e.burst = 7; e.burstT = 0; e.cd = rand(2.2, 3.4); }
      } else if (e.type === 'lancer') {
        if (e.charge > 0) {
          e.charge -= dt;
          e.aimPt.lerp(pc, 1 - Math.exp(-dt * 2.2));
          const m = e.P.muzzle.getWorldPosition(new V3());
          if (Math.random() < 0.8) G.fx.beam(m, e.aimPt.clone().sub(m).setLength(60).add(m), 0xff2050, 0.025, 0.05, 2);
          e.P.lens.scale.setScalar(1 + (0.9 - e.charge) * 0.8);
          if (e.charge <= 0) { this.fireLaser(e, m, e.aimPt); e.cd = rand(3, 4.5); e.P.lens.scale.setScalar(1); }
          move.set(0, 0, 0);
        } else if (e.cd <= 0 && dist < e.range && !W.lineBlocked(eye, pc)) {
          e.charge = 0.9; e.aimPt.copy(pc).add(new V3(rand(-3, 3), 0, rand(-3, 3)));
          G.audio.play('laserCharge', 0.2);
        }
      } else if (e.type === 'howler') {
        if (e.cd <= 0 && dist < e.range + 3) { this.fireSonic(e, eye.clone().setY(e.pos.y + 1.1)); e.cd = rand(2.6, 3.4); e.pulse = 0.4; }
      }
    }
    if (e.detour > 0) { e.detour -= dt; move.copy(side).multiplyScalar(e.detourDir).addScaledVector(dir, 0.3); }
    if (move.lengthSq() > 1) move.normalize();
    e.pos.addScaledVector(move, e.speed * dt);
    e.moving = move.length();
    if (e.flying) {
      const gy = W.groundY(e.pos.x, e.pos.z, 999);
      const ty = Math.max(gy + 4, e.altitude) + Math.sin(e.t * 1.3) * 0.6;
      e.pos.y = damp(e.pos.y, ty, 2, dt);
    }
  }

  bossThink(e, dt, dist, pc) {
    const P = G.player;
    // summon adds at health thresholds
    const frac = e.hp / e.maxHp;
    if ((frac < 0.66 && e.summoned < 1) || (frac < 0.33 && e.summoned < 2)) {
      e.summoned++;
      for (let k = 0; k < 4; k++) this.spawn('skitter', e.pos.x + rand(-4, 4), e.pos.z + rand(-4, 4));
      say('toast', 'The Warden deploys skitters!', 1.6);
    }
    if (e.act) {
      const a = e.act;
      a.t += dt;
      if (a.kind === 'lasers') {
        const lenses = e.P.lenses.map((l) => l.getWorldPosition(new V3()));
        a.pts.forEach((p, i) => p.lerp(pc.clone().add(a.offs[i]), 1 - Math.exp(-dt * 2)));
        if (a.t < 1.1) { if (Math.random() < 0.8) lenses.forEach((l, i) => G.fx.beam(l, a.pts[i].clone().sub(l).setLength(80).add(l), 0xff2050, 0.03, 0.05, 2)); }
        else { lenses.forEach((l, i) => this.fireLaser(e, l, a.pts[i])); e.act = null; }
      } else if (a.kind === 'water') {
        a.n = a.n ?? 0; a.next = a.next ?? 0;
        if (a.t >= a.next && a.n < 12) { this.fireWater(e, e.P.water.localToWorld(new V3(0, 0, 1.3))); a.n++; a.next += 0.08; }
        if (a.n >= 12) e.act = null;
      } else if (a.kind === 'sonic') {
        a.n = a.n ?? 0; a.next = a.next ?? 0;
        if (a.t >= a.next && a.n < 3) { this.fireSonic(e, e.P.dishG.localToWorld(new V3(0, 0, 1)).setY(e.pos.y + 1.2), 28, 13); a.n++; a.next += 0.45; e.pulse = 0.4; }
        if (a.n >= 3) e.act = null;
      } else if (a.kind === 'missiles') {
        a.n = a.n ?? 0; a.next = a.next ?? 0;
        if (a.t >= a.next && a.n < 6) { this.fireMissile(e, e.body.localToWorld(new V3(a.n % 2 ? 1.2 : -1.2, 9.2, -1.6))); a.n++; a.next += 0.15; G.audio.play('whoosh', 0.05); }
        if (a.n >= 6) e.act = null;
      } else if (a.kind === 'stomp') {
        if (a.t > 0.6) {
          G.fx.ring(new V3(e.pos.x, 0.3, e.pos.z), 0xffe0c0, 2, 16, 0.6, { intensity: 1.4 });
          G.fx.dust(e.pos.clone().setY(0.3), 30, 3);
          G.fx.decal('crater', e.pos.x, e.pos.z, 9, 40);
          G.fx.shake(0.9);
          G.audio.play('land');
          if (dist < 16 && P.pos.y < 1.2) { P.hurt(20, 'explosion'); P.vel.y = 9; P.onGround = false; }
          G.world.smash(e.pos, 6);
          e.act = null;
        }
      }
      return;
    }
    if (e.cd > 0) return;
    const options = ['lasers', 'water', 'sonic', 'missiles'];
    if (dist < 14) options.push('stomp', 'stomp');
    const kind = pick(options);
    e.act = { kind, t: 0 };
    if (kind === 'lasers') { e.act.offs = [new V3(-3, 0, 0), new V3(0, 0, 0), new V3(3, 0, 0)]; e.act.pts = e.act.offs.map((o) => pc.clone().add(o)); G.audio.play('laserCharge'); }
    if (kind === 'stomp') { e.kv.y = 0; say('toast', 'The Warden rears up!', 0.8); }
    e.cd = rand(2.2, 3.4);
  }

  // TIDECALLER: torrents from twin cannons, a stomp that floods the street, a sprinkler barrage;
  // calls in soaker drones as it weakens
  tideThink(e, dt, dist, pc) {
    const P = G.player;
    const frac = e.hp / e.maxHp;
    if ((frac < 0.66 && e.summoned < 1) || (frac < 0.33 && e.summoned < 2)) {
      e.summoned++;
      for (let k = 0; k < 3; k++) this.spawn('soaker', e.pos.x + rand(-5, 5), e.pos.z + rand(-5, 5));
      say('toast', 'The Tidecaller calls in soakers!', 1.6);
    }
    if (e.act) {
      const a = e.act;
      a.t += dt;
      if (a.kind === 'torrent') {
        a.n = a.n ?? 0; a.next = a.next ?? 0.35;
        if (a.t >= a.next && a.n < 16) {
          const c = e.P.cannons[a.n % 2];
          this.fireWater(e, c.localToWorld(new V3(0, 0, 1.4)));
          a.n++; a.next += 0.07;
        }
        if (a.n >= 16) e.act = null;
      } else if (a.kind === 'flood') {
        e.P.rear = Math.sin(Math.PI * clamp(a.t / 0.75, 0, 1)) * 0.25;
        if (a.t > 0.75) {
          const c = new V3(e.pos.x, 0.3, e.pos.z);
          G.fx.ring(c, 0x6ab8ff, 2, 14, 0.8, { intensity: 1.4 });
          G.fx.water(c.clone().setY(1.5), 50, { x: 0, y: 6, z: 0 }, 8);
          for (let k = 0; k < 9; k++) { const an = k / 9 * Math.PI * 2 + rand(-0.2, 0.2), r = rand(4, 11); G.world.addZone('puddle', e.pos.x + Math.cos(an) * r, e.pos.z + Math.sin(an) * r, rand(1.8, 2.8), 30); }
          G.fx.shake(0.6);
          G.audio.play('land'); G.audio.play('splash');
          if (dist < 13 && P.pos.y < 1.2) { P.hurt(16, 'water'); P.vel.y = 7; P.onGround = false; }
          e.P.rear = 0;
          e.act = null;
        }
      } else if (a.kind === 'sprinkler') {
        a.n = a.n ?? 0; a.next = a.next ?? 0.2;
        e.P.crown.rotation.y += dt * 14;
        if (a.t >= a.next && a.n < 14) {
          const from = e.P.crown.localToWorld(new V3(0, 0.4, 0));
          const at = new V3(P.pos.x + rand(-7, 7), 0, P.pos.z + rand(-7, 7));
          this.fireWater(e, from, at);
          a.n++; a.next += 0.1;
        }
        if (a.n >= 14) e.act = null;
      }
      return;
    }
    if (e.cd > 0) return;
    const options = ['torrent', 'torrent', 'sprinkler'];
    if (dist < 14) options.push('flood', 'flood');
    const kind = pick(options);
    e.act = { kind, t: 0 };
    if (kind === 'flood') say('toast', 'The Tidecaller rears up!', 0.8);
    if (kind === 'torrent') G.audio.play('laserCharge', 0.2);
    e.cd = rand(2.0, 3.2);
  }

  // RUSTMOTHER: lays broods of skitters, lobs oil, and pounces with a ground-shaking landing
  rustThink(e, dt, dist, pc) {
    const P = G.player;
    e.broodT = (e.broodT ?? 6) - dt;
    if (e.broodT <= 0) {
      e.broodT = rand(9, 12);
      const n = this.list.filter((o) => o.type === 'skitter').length;
      const lay = Math.min(4, 10 - n);
      if (lay > 0) {
        const back = new V3(e.pos.x - Math.sin(e.yaw) * 2.5, 0, e.pos.z - Math.cos(e.yaw) * 2.5);
        for (let k = 0; k < lay; k++) this.spawn('skitter', back.x + rand(-2, 2), back.z + rand(-2, 2));
        G.fx.emit('norm', back.clone().setY(1), { add: false, count: 20, color: 0x0a0a0c, spread: 4, up: 3, life: [0.4, 0.8], size: [0.2, 0.4], grav: -15 });
        say('toast', 'The Rustmother lays a brood!', 1.4);
      }
    }
    if (e.act) {
      const a = e.act;
      a.t += dt;
      if (a.kind === 'oil') {
        a.n = a.n ?? 0; a.next = a.next ?? 0.3;
        if (a.t >= a.next && a.n < 5) {
          const from = e.P.muzzle.getWorldPosition(new V3());
          const at = new V3(P.pos.x + rand(-4, 4), 0, P.pos.z + rand(-4, 4));
          this.fireOil(e, from, at);
          a.n++; a.next += 0.16;
        }
        if (a.n >= 5) e.act = null;
      } else if (a.kind === 'pounce') {
        if (!a.jumped && a.t > 0.55) {
          // leap toward where the player is now
          a.jumped = true;
          const T = 0.95;
          const to = new V3(P.pos.x - e.pos.x, 0, P.pos.z - e.pos.z);
          const d = to.length();
          to.setLength(Math.max(0, d - 2.5)).divideScalar(T);
          e.kv.set(to.x, 0.5 * 30 * T, to.z);
          e.pos.y += 0.05;
          G.audio.play('whoosh');
        }
        if (a.jumped && a.t > 0.62 && e.pos.y <= G.world.groundY(e.pos.x, e.pos.z, e.pos.y) + 0.05) {
          const c = new V3(e.pos.x, 0.3, e.pos.z);
          G.fx.ring(c, 0xffe0c0, 2, 12, 0.6, { intensity: 1.3 });
          G.fx.dust(c, 30, 2.6);
          G.fx.decal('crater', e.pos.x, e.pos.z, 7, 35);
          G.fx.shake(0.8);
          G.audio.play('land');
          if (Math.hypot(P.pos.x - e.pos.x, P.pos.z - e.pos.z) < 7 && P.pos.y < 1.5) { P.hurt(22, 'explosion'); P.vel.y = 8; P.onGround = false; }
          G.world.smash(e.pos, 4);
          e.kv.set(0, 0, 0);
          e.act = null;
        }
        if (a.t > 3) e.act = null;
      }
      return;
    }
    if (e.cd > 0) return;
    const options = ['oil', 'oil'];
    if (dist < 24 && dist > 5) options.push('pounce', 'pounce');
    const kind = pick(options);
    e.act = { kind, t: 0 };
    if (kind === 'pounce') say('toast', 'The Rustmother crouches to pounce!', 0.8);
    e.cd = rand(1.8, 3.0);
  }

  // THE CHOIR: a swarm of drones round a small core. It drifts overhead, then pulls itself into a
  // fist that slams down, a two-armed scythe that sweeps the street, a twister that chases you, a
  // screaming face, or peels drones off as a volley of shots. (The drones' places are in choirSlot,
  // so every machine in a co-op game draws the same shapes from the move and its time.)
  choirThink(e, dt, dist, pc) {
    const P = G.player, W = G.world;
    const frac = e.hp / e.maxHp;
    const floor = (x, z, y) => W.groundY(x, z, y);
    // drift to `keep` m from the player, at height h over whatever is below
    const hover = (h, keep, k = 2) => {
      const to = _a.set(P.pos.x - e.pos.x, 0, P.pos.z - e.pos.z), d = to.length() || 1;
      to.divideScalar(d);
      const mv = _b.set(-to.z, 0, to.x).multiplyScalar(0.6 * e.strafe).addScaledVector(to, clamp((d - keep) / 4, -1, 1));
      if (mv.lengthSq() > 1) mv.normalize();
      e.pos.addScaledVector(mv, e.speed * dt);
      e.pos.y = damp(e.pos.y, Math.max(h, floor(e.pos.x, e.pos.z, 999) + 3, e.over || 0), k, dt); // (e.over: choirKeep)
    };
    const chase = (speed) => {
      const to = _a.set(P.pos.x - e.pos.x, 0, P.pos.z - e.pos.z), d = to.length();
      if (d > 0.5) e.pos.addScaledVector(to, Math.min(d, speed * dt) / d);
    };
    const end = () => { e.act = null; e.cd = rand(1.2, 2.2); };
    e.dense = false;
    const a = e.act;
    if (!a) {
      hover(7.5, 14);
      if (e.cd > 0) return;
      const opts = ['fist', 'fist', 'volley', 'scythe'];
      if (frac < 0.7) opts.push('funnel', 'face');
      if (frac < 0.4) opts.push('funnel', 'scythe');
      const kind = pick(opts);
      e.act = { kind, t: 0 };
      if (kind === 'fist') say('toast', 'The Choir forms a fist!', 1);
      if (kind === 'scythe') say('toast', 'The Choir sweeps the street: jump!', 1.2);
      if (kind === 'funnel') say('toast', 'The Choir becomes a twister!', 1.2);
      if (kind === 'face') say('toast', 'The Choir screams!', 1);
      return;
    }
    a.t += dt;
    if (a.kind === 'fist') {
      if (a.t < 1.5) {
        // hang over the player, its shadow ringing the spot it will hit
        e.pos.x = damp(e.pos.x, P.pos.x, 3.5, dt); e.pos.z = damp(e.pos.z, P.pos.z, 3.5, dt);
        e.pos.y = damp(e.pos.y, Math.max(0, P.pos.y) + 11, 3, dt);
        a.ring = (a.ring ?? 0) - dt;
        if (a.ring <= 0) { a.ring = 0.35; G.fx.ring(new V3(e.pos.x, floor(e.pos.x, e.pos.z, e.pos.y) + 0.15, e.pos.z), 0xff4ab0, 0.6, 5, 0.35, { intensity: 1.3 }); }
      } else if (!a.hit) {
        if (a.y0 == null) { a.y0 = e.pos.y; a.gy = floor(e.pos.x, e.pos.z, e.pos.y); G.audio.play('whoosh'); }
        const u = clamp((a.t - 1.5) / 0.22, 0, 1);
        e.pos.y = lerp(a.y0, a.gy + 1.8, u * u);
        if (u >= 1) {
          a.hit = true;
          const c = new V3(e.pos.x, a.gy + 0.3, e.pos.z);
          G.fx.ring(c, 0xffd0e8, 1.5, 11, 0.55, { intensity: 1.5 });
          G.fx.dust(c, 30, 2.8);
          G.fx.sparks(c, 0xff6ab0, 20, 10);
          G.fx.decal('crater', c.x, c.z, 7, 40);
          G.fx.shake(0.7);
          G.world.smash(c, 4);
          G.audio.play('land'); G.audio.play('explode', 0.1);
          if (Math.hypot(P.pos.x - c.x, P.pos.z - c.z) < 5.5 && P.pos.y < a.gy + 3) { P.hurt(30, 'explosion'); P.vel.y = 10; P.onGround = false; }
        }
      } else if (a.t < 3.3) { e.dense = true; e.pos.y = a.gy + 1.8; } // stuck in the crater: hit it now
      else { e.pos.y = damp(e.pos.y, 7.5, 2.5, dt); if (a.t > 4.2) end(); }
    } else if (a.kind === 'volley') {
      // drones peel off the swarm as shots
      hover(7.5, 14);
      a.next = (a.next ?? 0.3) - dt;
      if (a.next <= 0 && a.t < 1.9) {
        a.next = 0.07;
        const n = e.P.shown, dp = e.P.dp;
        const j = ((Math.random() * Math.max(1, n)) | 0) * 3;
        const from = n ? new V3(dp[j], dp[j + 1], dp[j + 2]) : e.pos.clone();
        const dir = pc.clone().add(new V3(rand(-0.6, 0.6), rand(-0.4, 0.4), rand(-0.6, 0.6))).sub(from).normalize();
        G.proj.spawn('bullet', from, dir.multiplyScalar(30), { owner: 'enemy', dmg: 5, source: e });
      }
      if (a.t > 2.1) end();
    } else if (a.kind === 'scythe') {
      const gy = floor(e.pos.x, e.pos.z, e.pos.y + 1);
      e.pos.y = damp(e.pos.y, gy + 1.0, 4, dt);
      if (a.t >= 0.9 && a.t < 5.6) {
        chase(2.8);
        // two arms of drones sweep round at knee height: jump them (each as long as the street
        // lets it be: choirReach)
        const th = choirAngle(a.t), cx = Math.cos(th), cz = Math.sin(th), [r0, r1] = this.choirReach(e);
        const y = e.pos.y;
        const from = _a.set(e.pos.x - cx * r1, y, e.pos.z - cz * r1), to = _b.set(e.pos.x + cx * r0, y, e.pos.z + cz * r0);
        a.hitCd = (a.hitCd ?? 0) - dt;
        if (a.hitCd <= 0 && P.pos.y < y + 0.1 && P.pos.y + (P.height ?? 2) > y - 0.4 && pointSegDist(_c.set(P.pos.x, y, P.pos.z), from, to) < P.radius + 0.8) {
          a.hitCd = 0.8;
          P.hurt(18, 'melee', { attacker: e });
        }
        a.wh = (a.wh ?? 0) - dt;
        if (a.wh <= 0) { a.wh = 1.0; G.audio.play('whoosh', 0.1); }
      } else if (a.t >= 5.6) { e.pos.y = damp(e.pos.y, 7.5, 2, dt); if (a.t > 6.4) end(); }
    } else if (a.kind === 'funnel') {
      const gy = floor(e.pos.x, e.pos.z, e.pos.y);
      e.pos.y = damp(e.pos.y, gy + 3, 4, dt);
      if (a.t >= 0.8 && a.t < 6.8) {
        e.dense = true;
        chase(6.5);
        if (Math.random() < 0.4) G.fx.dust(new V3(e.pos.x + rand(-2, 2), gy + 0.2, e.pos.z + rand(-2, 2)), 2, 1.6);
        a.tick = (a.tick ?? 0) - dt;
        if (a.tick <= 0 && Math.hypot(P.pos.x - e.pos.x, P.pos.z - e.pos.z) < 3.4 && P.pos.y < gy + 11) {
          a.tick = 0.3;
          P.hurt(6, 'melee', { attacker: e });
          P.vel.y = Math.max(P.vel.y, 10); P.onGround = false;
        }
      } else if (a.t >= 6.8) { e.pos.y = damp(e.pos.y, 7.5, 2, dt); if (a.t > 7.6) end(); }
    } else if (a.kind === 'face') {
      hover(10, 18);
      a.n = a.n ?? 0;
      if (a.t >= 1 + a.n && a.n < 3) {
        if (!a.n) G.audio.play('bossRoar', 0.3);
        this.addSonic(new V3(e.pos.x, floor(e.pos.x, e.pos.z, e.pos.y) + 1, e.pos.z), 30, 12);
        a.n++;
      }
      if (a.t > 4.2) end();
    }
  }
  // where drone i of the Choir goes right now (world space)
  choirSlot(e, i, out) {
    const N = CHOIR_N, c = e.pos, t = e.t, kind = e.act?.kind, at = e.act?.t ?? 0;
    if (kind === 'fist' && at > 0.3) {
      // a block of knuckles with a forearm rising from it
      if (i < 100) return out.set(c.x + (i % 5 - 2) * 0.72, c.y + ((((i / 5) | 0) % 4) - 1.5) * 0.72, c.z + (((i / 20) | 0) - 2) * 0.72);
      const k = i - 100, an = k * 2.4;
      return out.set(c.x + Math.cos(an) * 1.1, c.y + 1.8 + k * 0.16, c.z + Math.sin(an) * 1.1);
    }
    if (kind === 'scythe' && at < 5.8) {
      const th = choirAngle(at), side = i & 1 ? 1 : -1, j = i >> 1, arm = this.choirReach(e)[i & 1 ? 0 : 1];
      const along = (1.4 + j / (N / 2) * (arm - 1.4)) * side;
      return out.set(c.x + Math.cos(th) * along, c.y + Math.sin(j * 1.7) * 0.25, c.z + Math.sin(th) * along);
    }
    if (kind === 'funnel' && at > 0.4 && at < 7) {
      const h = i / N * 11, r = 0.7 + h * 0.36, an = i * 2.4 + t * (7 - h * 0.35);
      return out.set(c.x + Math.cos(an) * r, c.y - 3 + h, c.z + Math.sin(an) * r);
    }
    if (kind === 'face' && at > 0.4) {
      // an outline, two eyes and a mouth that opens as it screams, turned to face its target
      let x, y;
      if (i < 70) { const an = i / 70 * Math.PI * 2; x = Math.cos(an) * 5; y = Math.sin(an) * 5.6; }
      else if (i < 100) { const k = i - 70, an = (k % 15) / 15 * Math.PI * 2; x = (k < 15 ? -1.9 : 1.9) + Math.cos(an) * 0.8; y = 1.5 + Math.sin(an) * 0.5; }
      else { const an = (i - 100) / (N - 100) * Math.PI * 2, open = at > 1 ? 0.8 + 0.7 * Math.abs(Math.sin(at * 3)) : 0.3; x = Math.cos(an) * 2.2; y = -2 + Math.sin(an) * open; }
      return out.set(c.x + Math.cos(e.yaw) * x, c.y + y, c.z - Math.sin(e.yaw) * x);
    }
    // a churning cloud (looser while it fires drones off)
    const k = (i + 0.5) / N, phi = Math.acos(1 - 2 * k), th = i * 2.39996 + t * (0.5 + (i % 3) * 0.25) * (i & 1 ? 1 : -1);
    const r = 2.6 + Math.sin(t * 1.3 + i * 0.7) * 0.6 + (kind === 'volley' ? 1.2 : 0);
    return out.set(c.x + Math.sin(phi) * Math.cos(th) * r, c.y + Math.cos(phi) * r * 0.8, c.z + Math.sin(phi) * Math.sin(th) * r);
  }

  // The Choir's swarm doesn't fly through buildings. It's about r m round the core, reaching
  // `below` m under it (by formation); out of any wall it drifts into it's pushed back sideways (so
  // it slides round), and coming down onto a roof it stays on top until it's clear of it. hover()
  // also lifts it over roofs (e.over): low ones nearby, and any it has been pressed against for a
  // moment.
  choirKeep(e, dt) {
    const kind = e.act?.kind, at = e.act?.t ?? 0;
    const [r, below] = kind === 'fist' && at > 0.3 ? [2.4, 1.6] : kind === 'scythe' ? [1.6, 0.6] : kind === 'funnel' ? [3, 3]
      : kind === 'face' && at > 0.4 ? [5, 5.6] : [4, 3];
    const p = _a.set(e.pos.x, e.pos.y - below, e.pos.z), y0 = (e.cy0 ?? e.pos.y) - below;
    let pressed = 0, over = 0;
    for (const b of G.world.buildings) {
      if (b.small) continue;
      const g = rectGap(b, p.x, p.z);
      if (g < r + 4 && b.h < e.pos.y + 10) over = Math.max(over, b.h);
      if (g >= r || p.y >= b.h - 0.05) continue;
      if (y0 >= b.h - 0.3) p.y = b.h;
      else if (pushRect(p, r, b)) pressed = Math.max(pressed, b.h);
    }
    // (wedged between two buildings, out of one is into the other: then it stays where it was)
    if (pressed && e.cx0 != null && G.world.buildings.some((b) => !b.small && p.y < b.h - 0.05 && rectGap(b, p.x, p.z) < r - 0.05)) { p.x = e.cx0; p.z = e.cz0; }
    e.cx0 = p.x; e.cz0 = p.z;
    e.wallT = pressed ? (e.wallT || 0) + dt : 0;
    if (e.wallT > 0.6) over = Math.max(over, pressed);
    e.over = over ? over + below + 1 : 0;
    e.pos.set(p.x, p.y + below, p.z);
    e.cy0 = e.pos.y;
  }
  // how far each arm of the Choir's scythe reaches right now ([forward, back] along choirAngle):
  // its full length, or short of the first wall in the way
  choirReach(e) {
    if (e.armT === e.t) return e.arm;
    e.armT = e.t; e.arm = e.arm || [CHOIR_ARM, CHOIR_ARM];
    const th = choirAngle(e.act?.t ?? 0), o = _d1.set(e.pos.x, e.pos.y + 0.1, e.pos.z);
    for (const k of [0, 1]) {
      const s = k ? -1 : 1, d = _d2.set(Math.cos(th) * s, 0, Math.sin(th) * s);
      e.arm[k] = clamp(G.world.raycast(o, d, CHOIR_ARM) - 0.5, 1.4, CHOIR_ARM);
    }
    return e.arm;
  }

  // THE UNDERTOW: tunnels toward the player under the street (untouchable, but its trail cracks
  // the road), rings the spot it's about to hit, then breaches in an arc and dives back in. Hurt,
  // it sometimes rears up out of the hole and spits chunks of road. A heavy blow over it while it's
  // under (applyDamage → jam) wedges it half out of the street for a few seconds.
  utThink(e, dt, dist, pc) {
    const P = G.player, D = UT_DEPTH;
    e.jamCd = Math.max(0, (e.jamCd || 0) - dt);
    const prevY = e.pos.y, a = e.act;
    if (!a) {
      e.diveT = Math.max(0, (e.diveT || 0) - dt);
      const d = this.utSlither(e, dt, P.pos.x, P.pos.z, 6, d0 => (d0 > 40 || e.diveT > 0 ? 18 : e.speed));
      this.utRumble(e, dt);
      e.huntT = (e.huntT ?? 4) - dt;
      if ((e.huntT <= 0 && d < 9) || e.huntT < -5) {
        // surface in the open street nearest the player (never inside a building: it would hide
        // in there, looking stuck). A player up on a roof gets it rearing up beside the building.
        const p0 = new V3(P.pos.x, 0, P.pos.z);
        const open = this.utOpen(p0);
        const rear = !open || P.pos.y > 2 || (e.hp / e.maxHp < 0.65 && Math.random() < 0.45);
        e.act = { kind: 'warn', t: 0, p0, rear };
        G.audio.play('crack', 0.2);
      }
    } else {
      a.t += dt;
      // (a safety net: no move lasts this long, so if one does, go back to hunting)
      if (a.t > 12) { e.act = null; e.huntT = rand(2, 3); }
      else if (a.kind === 'warn') {
        this.utSlither(e, dt, a.p0.x, a.p0.z, 2.5, () => 8); // (coiling under the spot)
        this.utRumble(e, dt);
        a.ring = (a.ring ?? 0) - dt;
        if (a.ring <= 0) { a.ring = 0.3; G.fx.ring(new V3(a.p0.x, 0.15, a.p0.z), 0xffa040, 0.5, 5, 0.35, { intensity: 1.4 }); }
        if (a.t > 1.0) {
          // breach along a clear line of street (no building in the way, and back down in the
          // open); with no clear line, rear up instead
          let p1 = null;
          if (!a.rear) {
            const an0 = rand(0, Math.PI * 2);
            for (let k = 0; k < 8 && !p1; k++) {
              const an = an0 + k * Math.PI / 4, c = new V3(a.p0.x + Math.sin(an) * 16, 0, a.p0.z + Math.cos(an) * 16);
              if (this.utClear(a.p0, c)) p1 = c;
            }
          }
          e.act = p1 ? { kind: 'breach', t: 0, p0: a.p0, p1 } : { kind: 'rear', t: 0, p0: a.p0 };
        }
      } else if (a.kind === 'breach') {
        // out of the street and back in, in a 13 m high arc
        const u = clamp(a.t / 2.4, 0, 1);
        e.pos.x = lerp(a.p0.x, a.p1.x, u); e.pos.z = lerp(a.p0.z, a.p1.z, u);
        e.pos.y = D + 4 * (13 - D) * u * (1 - u);
        e.yaw = Math.atan2(a.p1.x - a.p0.x, a.p1.z - a.p0.z);
        if (prevY < 0 && e.pos.y >= 0) this.utErupt(e, e.pos, 26);
        if (prevY >= 0 && e.pos.y < 0) this.utErupt(e, e.pos, 14);
        if (u >= 1) { e.act = null; e.huntT = rand(3, 5); e.hd = e.yaw; e.diveT = 2.5; } // (swims on fast the way it dived, drawing its body under)
      } else if (a.kind === 'rear' || a.kind === 'jam') {
        const rear = a.kind === 'rear', top = rear ? 8 : 3.2, hold = rear ? 5.5 : 4.5, rise = rear ? 0.7 : 0.35;
        if (a.t < rise) e.pos.y = lerp(D, top, ease(a.t / rise));
        else if (a.t < hold) e.pos.y = top + Math.sin(a.t * 2) * 0.4;
        else e.pos.y = lerp(top, D, clamp((a.t - hold) / 0.8, 0, 1));
        const sway = rear ? Math.sin(a.t * 1.3) * 1.2 : Math.sin(a.t * 9) * 0.25;
        e.pos.x = a.p0.x + sway * Math.cos(e.yaw); e.pos.z = a.p0.z - sway * Math.sin(e.yaw);
        if (prevY < 0 && e.pos.y >= 0) this.utErupt(e, a.p0, rear ? 26 : 0);
        if (rear && a.t > rise && a.t < hold) {
          a.spit = (a.spit ?? 0.4) - dt;
          if (a.spit <= 0) {
            a.spit = 1.1;
            const from = new V3(e.pos.x + Math.sin(e.yaw) * 2.6, e.pos.y, e.pos.z + Math.cos(e.yaw) * 2.6);
            for (let k = 0; k < 3; k++) this.fireRock(e, from, new V3(P.pos.x + rand(-3, 3), 0, P.pos.z + rand(-3, 3)));
            G.audio.play('whoosh', 0.1);
          }
        }
        if (!rear && Math.random() < 0.3) G.fx.sparks(e.pos.clone(), 0xffc060, 3, 4);
        if (a.t > hold + 0.8) { e.act = null; e.huntT = rand(2.5, 4); }
      }
    }
    e.under = e.pos.y < 0.4;
    e.xs = [e.under ? 1 : 0];
  }
  // Swim underground toward (x, z), never stopping: within `ring` m of it, it circles instead, so
  // its body keeps flowing (and any of it still out of the street slides back under). speed(d)
  // gives m/s for a distance d. Returns the distance to (x, z).
  utSlither(e, dt, x, z, ring, speed) {
    const dx = x - e.pos.x, dz = z - e.pos.z, d = Math.hypot(dx, dz);
    if (e.hd == null) e.hd = Math.atan2(dx, dz);
    e.spin = e.spin || (Math.random() < 0.5 ? 1 : -1);
    // head for it; near it, swing round to a tangent (with a pull back onto the circle)
    const tang = clamp(1.4 - d / ring, 0, 1) * (Math.PI / 2) * e.spin;
    const want = Math.atan2(dx, dz) - tang;
    e.hd += clamp(wrapAngle(want - e.hd), -2.6 * dt, 2.6 * dt);
    const v = speed(d);
    e.pos.x += Math.sin(e.hd) * v * dt; e.pos.z += Math.cos(e.hd) * v * dt;
    e.pos.y = damp(e.pos.y, UT_DEPTH, 3, dt);
    e.yaw = e.hd;
    return d;
  }
  utRumble(e, dt) {
    e.dustT = (e.dustT ?? 0) - dt;
    if (e.dustT > 0) return;
    e.dustT = 0.12;
    G.fx.dust(new V3(e.pos.x + rand(-1, 1), 0.2, e.pos.z + rand(-1, 1)), 2, 1.3, 0x6a5a44);
    if (Math.random() < 0.25) G.fx.decal('crater', e.pos.x, e.pos.z, 1.6, 10);
  }
  // bursting out of (or diving into) the street at `at`; hurts the player for dmg if near
  utErupt(e, at, dmg) {
    const P = G.player, c = new V3(at.x, 0.3, at.z);
    G.fx.dust(c, 40, 3.2, 0x6a5a44);
    G.fx.debris(c, 0x3a3228, 26, 13);
    G.fx.ring(c, 0xd8c8a0, 1, 9, 0.5, { intensity: 1 });
    G.fx.decal('crater', c.x, c.z, 7, 45);
    G.fx.shake(0.5);
    G.world.smash(c, 4.5);
    G.audio.play('land'); G.audio.play('crack', 0.15);
    if (dmg && Math.hypot(P.pos.x - c.x, P.pos.z - c.z) < 5 && P.pos.y < 3) { P.hurt(dmg, 'explosion'); P.vel.y = 13; P.onGround = false; }
    // badly hurt, it churns skitters up out of the hole
    if (dmg >= 26 && e.hp / e.maxHp < 0.5 && this.list.filter((o) => o.type === 'skitter').length < 6) {
      for (let k = 0; k < 2; k++) this.spawn('skitter', c.x + rand(-3, 3), c.z + rand(-3, 3));
    }
  }
  // Nudge a surfacing spot p (moved in place) out to open street, clear of buildings by the
  // worm's girth. False if it couldn't find open ground.
  utOpen(p, m = 2.6) {
    for (let k = 0; k < 4; k++) {
      p.x = clamp(p.x, -IN, IN); p.z = clamp(p.z, -IN, IN);
      const b = G.world.buildings.find((q) => p.x > q.minX - m && p.x < q.maxX + m && p.z > q.minZ - m && p.z < q.maxZ + m);
      if (!b) return true;
      // out through the nearest side
      const dl = p.x - (b.minX - m), dr = b.maxX + m - p.x, dn = p.z - (b.minZ - m), df = b.maxZ + m - p.z, mn = Math.min(dl, dr, dn, df);
      if (mn === dl) p.x = b.minX - m; else if (mn === dr) p.x = b.maxX + m; else if (mn === dn) p.z = b.minZ - m; else p.z = b.maxZ + m;
    }
    return false;
  }
  // is the street from a to b free of buildings (and inside the city)?
  utClear(a, b) {
    for (let k = 1; k <= 6; k++) {
      const x = lerp(a.x, b.x, k / 6), z = lerp(a.z, b.z, k / 6);
      if (Math.abs(x) > IN || Math.abs(z) > IN) return false;
      if (G.world.buildings.some((q) => x > q.minX - 2.2 && x < q.maxX + 2.2 && z > q.minZ - 2.2 && z < q.maxZ + 2.2)) return false;
    }
    return true;
  }
  jam(e) {
    if (e.jamCd > 0 || (e.act && e.act.kind !== 'warn')) return;
    e.jamCd = 9;
    const p0 = e.pos.clone().setY(0);
    this.utOpen(p0);
    e.act = { kind: 'jam', t: 0, p0 };
    say('toast', 'The Undertow is jammed in the street! Hit it!', 1.6);
  }

  // THE OVERCAST: an airship circling high over the player. In the air its hull can't be hurt: the
  // way to bring it down is its four engines (separate 'engine' robots). Each powers one of its
  // attacks (OC_SYS: the gun, the searchlight, the bomb bay, the engines' own missiles), which dies
  // with it, and each one lost leaves it lower, slower and listing toward the gap. The last one
  // sends it nose first into the street (e.ocPhase 'crash'), where the wreck takes full damage while
  // its crew pours out ('wreck'). The searchlight hunts the player: stay in it too long and it
  // drops troopers and missiles on you. Every so often it lines up a bombing run.
  ocThink(e, dt, dist, pc) {
    const P = G.player, W = G.world;
    if (!e.pods) {
      e.pods = OC_PODS.map(([x, y, z], i) => {
        const p = this.spawn('engine', e.pos.x, e.pos.z);
        p.ship = e.id; p.slot = [x, y, z]; p.sys = OC_SYS[i];
        this.podPlace(p, e);
        return p;
      });
      e.hd = e.yaw; e.orbitDir = e.strafe; e.spot = new V3(P.pos.x, 0, P.pos.z); e.heat = 0; e.spotCd = 4; e.gunT = 3; e.runT = rand(7, 10);
      e.lost = 0; // (bit i: engine i is gone)
    }
    if (e.ocPhase) return this.ocDown(e, dt);
    const up = e.pods.filter((p) => !p.dead).length;
    e.pods.forEach((p, i) => {
      if (!p.dead || e.lost & (1 << i)) return;
      e.lost |= 1 << i;
      if (up) say('toast', `Engine down: ${OC_SYS_NAME[p.sys]} goes dead! ${up} to go`, 2.2);
    });
    e.podsUp = up;
    if (!up) return this.ocCrash(e);
    const has = (s) => e.pods.some((p) => p.sys === s && !p.dead);
    if (!has('light')) { e.spot = null; e.heat = 0; }
    if (!has('gun')) e.burst = 0;
    if (!has('bombs') && e.act?.kind === 'run') { e.act = null; }
    // players up on its top: the searchlight and the gun can't see them there, so its crew climbs
    // out of the hatches to deal with them (they stand and ride on the hull like the players do),
    // and the engines fire at them three times as often (podThink)
    const riders = this.ocRiders(e), onTop = riders.includes(P);
    e.boarded = riders.length > 0;
    if (e.boarded) {
      if (!e.toldBoard) { e.toldBoard = true; say('toast', 'BOARDERS! The Overcast sends its crew up on deck, and its engines open fire!', 2.6); }
      e.crewT = (e.crewT ?? 1.5) - dt;
      if (e.crewT <= 0) { e.crewT = 7; this.ocCrew(e, pick(riders)); }
    } else e.crewT = Math.max(e.crewT ?? 1.5, 1.5);
    const a = e.act;
    let spd = e.speed * (a?.kind === 'run' ? 1.6 : 1) * (0.5 + 0.5 * up / 4);
    // steer: circle the player, or line up on the bombing run's target
    let want = e.hd;
    if (a?.kind === 'run') { if (!a.drop) want = Math.atan2(a.at.x - e.pos.x, a.at.z - e.pos.z); }
    else if (onTop) want = e.hd + 0.3 * e.orbitDir; // (its target is aboard: it wheels round in circles)
    else {
      const rx = e.pos.x - P.pos.x, rz = e.pos.z - P.pos.z, rd = Math.hypot(rx, rz) || 1;
      const k = ((up ? 32 : 20) - rd) / 12;
      want = Math.atan2(-rz / rd * e.orbitDir + rx / rd * k, rx / rd * e.orbitDir + rz / rd * k);
    }
    // ...round any tower in the way too tall to climb over, slowing as it closes on one
    const av = this.ocAvoid(e, want, spd, up, dt);
    want += av.off;
    if (av.clear < OC_FLY.look) spd *= Math.max(0.3, av.clear / OC_FLY.look);
    const turn = (a?.kind === 'run' || av.off ? 0.8 : 0.5) * dt;
    e.hd += clamp(wrapAngle(want - e.hd), -turn, turn);
    e.pos.x = clamp(e.pos.x + Math.sin(e.hd) * spd * dt, -IN, IN);
    e.pos.z = clamp(e.pos.z + Math.cos(e.hd) * spd * dt, -IN, IN);
    e.yaw = e.hd;
    this.ocFly(e, up, dt);

    // the searchlight creeps after the player; too long in it and they're spotted
    const sp = e.spot;
    if (sp) {
    const to = _a.set(P.pos.x - sp.x, 0, P.pos.z - sp.z), d = to.length();
    if (d > 0.01) sp.addScaledVector(to, Math.min(d, 8 * dt) / d);
    const off = _b.set(sp.x - e.pos.x, 0, sp.z - e.pos.z);
    if (off.length() > 40) { off.setLength(40); sp.set(e.pos.x + off.x, 0, e.pos.z + off.z); }
    e.heat = clamp(e.heat + (d < 4.2 && !P.down && !onTop ? dt : -dt * 0.6), 0, 1.2);
    e.spotCd -= dt;
    }
    if (sp && e.heat >= 1.2 && e.spotCd <= 0) {
      e.spotCd = 11; e.heat = 0;
      say('toast', 'SPOTTED! The Overcast drops troopers!', 1.6);
      G.audio.play('laserCharge', 0.2);
      const n = Math.min(3, 7 - this.list.filter((o) => o.type === 'trooper').length);
      for (let k = 0; k < n; k++) {
        const t = this.spawn('trooper', sp.x + rand(-4, 4), sp.z + rand(-4, 4));
        t.pos.y = e.pos.y - 5;
      }
      const from = e.P.bay.localToWorld(new V3());
      if (has('missiles')) for (let k = 0; k < 4; k++) this.fireMissile(e, from.clone().add(new V3(rand(-1, 1), 0, rand(-1, 1))));
    }

    // the gondola's gun
    if (e.burst > 0) {
      e.burstT -= dt;
      if (e.burstT <= 0) { this.fireBullet(e); e.burst--; e.burstT = 0.12; }
    } else {
      e.gunT -= dt;
      const m = e.P.muzzle.getWorldPosition(_c);
      if (e.gunT <= 0 && has('gun') && !onTop && pc.distanceTo(m) < 60 && !W.lineBlocked(m, pc)) { e.burst = 5; e.burstT = 0; e.gunT = rand(2.6, 4); }
    }

    // bombing run: fly over where the player was and lay a line of bombs
    e.runT -= dt;
    if (!a && e.runT <= 0 && !onTop && has('bombs')) {
      e.act = { kind: 'run', t: 0, at: new V3(P.pos.x, 0, P.pos.z), n: 0, next: 0 };
      say('toast', 'The Overcast lines up a bombing run!', 1.4);
    }
    if (a?.kind === 'run') {
      a.t += dt;
      if (!a.drop && Math.hypot(a.at.x - e.pos.x, a.at.z - e.pos.z) < 16) a.drop = true;
      if (a.drop) {
        a.next -= dt;
        if (a.next <= 0 && a.n < 14) {
          a.next = 0.18; a.n++;
          const from = e.P.bay.localToWorld(new V3());
          G.proj.spawn('bomb', from, new V3(Math.sin(e.hd) * spd * 0.8 + rand(-1, 1), -3, Math.cos(e.hd) * spd * 0.8 + rand(-1, 1)), { owner: 'enemy', dmg: 18, source: e, life: 8 });
        }
      }
      if (a.n >= 14 || a.t > 14) { e.act = null; e.runT = rand(9, 13); }
    }
    this.ocXs(e);
  }
  // what a co-op guest's stand-in needs to draw it: the searchlight (or none), which engines are
  // gone (for the list and the smoke), and its phase and fall (0 .. 1)
  ocXs(e) {
    const sp = e.spot;
    e.xs = [sp ? 1 : 0, sp?.x ?? 0, sp?.z ?? 0, e.heat || 0, e.lost || 0, e.ocPhase === 'crash' ? 1 : e.ocPhase === 'wreck' ? 2 : 0, e.fall || 0];
  }

  // The last engine is gone: it noses over into the nearest open street ahead.
  ocCrash(e) {
    e.ocPhase = 'crash'; e.act = null; e.spot = null; e.heat = 0; e.burst = 0; e.fall = 0;
    const land = new V3(e.pos.x + Math.sin(e.hd) * 14, 0, e.pos.z + Math.cos(e.hd) * 14);
    this.utOpen(land, 8);
    e.crash = { t: 0, from: e.pos.clone(), land };
    say('toast', 'ENGINES OUT! The Overcast is going down!', 2.2);
    G.audio.play('bossRoar', 0.2);
    this.ocXs(e);
  }
  // falling, then lying in the street: there it takes full damage, and its crew climbs out to fight
  ocDown(e, dt) {
    const c = e.crash;
    if (e.ocPhase === 'crash') {
      c.t += dt;
      const k = clamp(c.t / OC_FALL, 0, 1);
      e.fall = k;
      e.pos.x = lerp(c.from.x, c.land.x, ease(k)); e.pos.z = lerp(c.from.z, c.land.z, ease(k));
      e.pos.y = lerp(c.from.y, OC_WRECK_Y, k * k);
      if (Math.random() < 0.5) G.fx.explosion(this.center(e, _v).add(_a.set(rand(-4, 4), rand(-2, 2), rand(-8, 8))), 0.6);
      if (k >= 1) {
        // impact: a crater, a shock that throws anyone close, and the hull cracked open
        e.ocPhase = 'wreck'; e.crewT = 2.5;
        const g = e.pos.clone().setY(0.2);
        G.fx.explosion(g, 3); G.fx.shake(1.6); G.audio.play('explode');
        G.fx.debris(g, 0x2a2c33, 60, 14); G.fx.dust(g, 50, 6, 0x6a5a44);
        G.fx.decal('crater', g.x, g.z, 14, 60);
        for (let n = 0; n < 5; n++) setTimeout(() => G.fx.explosion(g.clone().add(new V3(rand(-6, 6), rand(1, 4), rand(-10, 10))), 1.4), n * 120);
        const me = G.me ?? G.player;
        if (!me.down && Math.hypot(me.pos.x - g.x, me.pos.z - g.z) < 14 && me.pos.y < 8) { me.hurt(30, 'explosion'); me.vel.y = 12; me.onGround = false; }
        e.hp = Math.max(1, e.hp - e.maxHp * 0.25);
        e.hitFlash = 0.2;
        say('banner', 'IT\'S DOWN', 'Smash the wreck!', 2.2, '#ffb03a');
      }
    } else {
      // the crew climbs out of the wreck, a couple at a time
      e.crewT -= dt;
      if (e.crewT <= 0) {
        e.crewT = 7;
        const n = Math.min(2, 6 - this.list.filter((o) => o.type === 'trooper').length);
        for (let q = 0; q < n; q++) {
          const s = q ? -1 : 1, x = e.pos.x + Math.cos(e.yaw) * 7 * s, z = e.pos.z - Math.sin(e.yaw) * 7 * s;
          const t = this.spawn('trooper', x, z);
          G.fx.emit('add', t.pos.clone().setY(1), { count: 14, color: 0xffd070, spread: 2.5, up: 3, life: [0.2, 0.5], size: [0.15, 0.3], intensity: 2 });
        }
        if (n > 0) say('toast', 'Its crew climbs out of the wreck!', 1.2);
      }
    }
    this.ocXs(e);
  }
  // an engine rides on its airship (and goes down with it), firing the odd missile
  podThink(e, dt, dist) {
    const s = this.byId.get(e.ship);
    if (!s || s.dead) { this.kill(e); return; }
    this.podPlace(e, s);
    e.mslT = (e.mslT ?? rand(5, 9)) - dt * (s.boarded ? 3 : 1); // (players on the deck: flat out)
    // (only while the missile racks' engine still runs)
    if (e.mslT <= 0 && !s.pods?.some((p) => p.sys === 'missiles' && !p.dead)) e.mslT = 2;
    else if (e.mslT <= 0) {
      e.mslT = rand(7, 11);
      if (dist < 70) { this.fireMissile(e, e.pos.clone().setY(e.pos.y - 0.6)); G.audio.play('whoosh', 0.1); }
    }
  }
  podPlace(p, s) {
    const [x, y, z] = p.slot, c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
    p.pos.set(s.pos.x + x * c + z * sn, s.pos.y + y, s.pos.z - x * sn + z * c);
    p.yaw = s.yaw;
  }

  // Look ahead along headings fanning out from `want` for buildings the hull would hit (ones it
  // can't have climbed over by the time it gets there) and take the nearest clear one; boxed in,
  // the one that stays clear longest. { off: added to want, clear: m clear ahead }, rechecked a few
  // times a second.
  ocAvoid(e, want, spd, up, dt) {
    const av = e.av || (e.av = { t: 0, off: 0, clear: OC_FLY.look });
    if ((av.t -= dt) > 0) return av;
    av.t = 0.2; av.off = 0; av.clear = OC_FLY.look;
    const F = OC_FLY, i = up ? 0 : 1, reach = F.look + F.r + 14;
    const near = G.world.buildings.filter((b) => !b.small && b.h + F.clear > e.pos.y && rectGap(b, e.pos.x, e.pos.z) < reach);
    if (!near.length) return av;
    let best = -1;
    for (const o of OC_TRY) {
      const off = o * (e.orbitDir || 1), c = this.ocClear(e, want + off, near, spd, F.climb[i], F.ceil[i]);
      if (c > best) { best = c; av.off = off; av.clear = c; }
      if (c >= F.look) break;
    }
    return av;
  }
  // how far (m, up to OC_FLY.look) the hull can fly along heading h before its nose meets a building
  // it can't have climbed over by then
  ocClear(e, h, near, spd, climb, ceil) {
    const F = OC_FLY, sx = Math.sin(h), sz = Math.cos(h);
    for (let d = 2; d <= F.look; d += 3) {
      const x = e.pos.x + sx * (d + 7), z = e.pos.z + sz * (d + 7);
      if (Math.abs(x) > IN + 4 || Math.abs(z) > IN + 4) return d; // (the edge of the city, too)
      const alt = Math.min(ceil, e.pos.y + climb * d / Math.max(spd, 1));
      for (const b of near) if (b.h + F.clear > alt && rectGap(b, x, z) < F.r + 1) return d;
    }
    return F.look;
  }
  // Its height: cruising, lifted over the roofs under it and just ahead (up to its ceiling: taller
  // ones it steers round), and never sinking onto one. Then the hull is pushed sideways out of any
  // building still taller than its gondola, so it slides along a wall rather than into it.
  ocFly(e, up, dt) {
    const F = OC_FLY, i = up ? 0 : 1, sx = Math.sin(e.yaw), sz = Math.cos(e.yaw), ceil = F.ceil[i];
    let roof = 0;
    for (const b of G.world.buildings) {
      if (b.small || b.h <= roof) continue;
      let hit = F.ring.some((k) => rectGap(b, e.pos.x + sx * k, e.pos.z + sz * k) < F.r);
      if (!hit && b.h + F.clear <= ceil) for (let d = 12; d <= 30 && !hit; d += 6) hit = rectGap(b, e.pos.x + sx * d, e.pos.z + sz * d) < F.r;
      if (hit) roof = b.h;
    }
    const alt = up ? F.alt[0] - (4 - up) * 3.5 : F.alt[1]; // (lower with each engine lost)
    const tgt = Math.min(Math.max(alt + Math.sin(e.t * 0.6) * 0.8, roof + F.clear), ceil);
    e.pos.y = tgt > e.pos.y ? Math.min(tgt, e.pos.y + F.climb[i] * dt) : damp(e.pos.y, tgt, 0.5, dt);
    const bot = e.pos.y - F.clear + 0.3;
    for (const k of F.ring) {
      const p = _a.set(e.pos.x + sx * k, 0, e.pos.z + sz * k), x0 = p.x, z0 = p.z;
      for (const b of G.world.buildings) if (!b.small && b.h > bot) pushRect(p, F.r, b);
      e.pos.x += p.x - x0; e.pos.z += p.z - z0;
    }
    e.pos.x = clamp(e.pos.x, -IN, IN); e.pos.z = clamp(e.pos.z, -IN, IN);
  }

  // ------------------------------------------------------------------ standing on the Overcast
  // The top of its envelope under (x, z), if something at height y can step onto it (as
  // World.groundY does roofs): { y, ship }, or null.
  deckY(x, z, y) {
    let best = null;
    for (const e of this.list) {
      if (e.type !== 'overcast' || e.dead || !e.inv) continue;
      const [A, B, C] = OC_ENV, mw = e.body.matrixWorld;
      // (twice: the hull is tilted, so the spot over (x, z) on its top is found by refining)
      let wy = y, ok = true;
      for (let k = 0; k < 2 && ok; k++) {
        const L = _d1.set(x, wy, z).applyMatrix4(e.inv), s = (L.x / A) ** 2 + (L.z / C) ** 2;
        if (s >= OC_DECK) ok = false;
        else { L.y = B * Math.sqrt(1 - s); wy = L.applyMatrix4(mw).y; }
      }
      if (ok && y >= wy - 1 && (!best || wy > best.y)) best = { y: wy, ship: e };
    }
    return best;
  }
  // The big bosses' bodies are solid: push a body standing at p (its feet; radius r, height h) out
  // of the Undertow's exposed coils and the Overcast's hull, sideways like a wall (rising into the
  // hull from under it, its head stops against it). prevY: its feet before this step. vel (if
  // given) loses any upward speed against a ceiling. True if it touched one.
  solidPush(p, r, h, prevY, vel = null) {
    let hit = false;
    for (const e of this.list) {
      if (e.dead) continue;
      if (e.type === 'undertow' && e.P.look) hit = this.utPush(e, p, r, h) || hit;
      else if (e.type === 'overcast' && e.inv) hit = this.ocPush(e, p, r, h, prevY, vel) || hit;
    }
    return hit;
  }
  // the Undertow's head (collar and drill) and its segments above the street, as balls
  utPush(e, p, r, h) {
    const P = e.P;
    let hit = false;
    const ball = (c, rad) => {
      const dy = clamp(c.y, p.y, p.y + h) - c.y;
      if (Math.abs(dy) >= rad) return;
      const cr = Math.sqrt(rad * rad - dy * dy) + r;
      let dx = p.x - c.x, dz = p.z - c.z;
      const d = Math.hypot(dx, dz);
      if (d >= cr) return;
      if (d < 1e-4) { dx = 1; dz = 0; } else { dx /= d; dz /= d; }
      p.x = c.x + dx * cr; p.z = c.z + dz * cr;
      hit = true;
    };
    if (P.head.visible) { ball(e.pos, 2); ball(_d2.copy(e.pos).addScaledVector(P.look, 2.6), 1.2); }
    P.segs.forEach((g, k) => { if (g.visible) ball(g.position, (1.75 - k * 0.06) * 0.92); });
    return hit;
  }
  // the Overcast's envelope (an ellipsoid) and gondola (a box), worked out in its body's frame
  ocPush(e, p, r, h, prevY, vel) {
    const [A, B, C] = OC_ENV, G0 = OC_GON, L = _d1.copy(p).applyMatrix4(e.inv), y0 = L.y + prevY - p.y;
    let hit = false;
    if (L.y < B && L.y + h > -B) {
      const s = (L.x / A) ** 2 + (L.z / C) ** 2, top = s < 1 ? B * Math.sqrt(1 - s) : 0;
      if (s < 1 && y0 + h <= -top + 0.3 && L.y + h > -top) { L.y = -top - h; if (vel && vel.y > 0) vel.y = 0; hit = true; }
      else if (!(s < 1 && L.y >= top - 0.25)) { // (on its top: that's the deck, see deckY)
        // out of its cross-section at the height of him nearest its middle
        const yc = clamp(0, L.y, L.y + h), k = Math.sqrt(Math.max(0, 1 - (yc / B) ** 2));
        const a = A * k + r, c = C * k + r, q = (L.x / a) ** 2 + (L.z / c) ** 2;
        if (q < 1) {
          if (q < 1e-6) L.x = a; else { const m = 1 / Math.sqrt(q); L.x *= m; L.z *= m; }
          hit = true;
        }
      }
    }
    if (L.y < G0.y1 && L.y + h > G0.y0) {
      const inside = L.x > G0.minX && L.x < G0.maxX && L.z > G0.minZ && L.z < G0.maxZ;
      if (inside && y0 + h <= G0.y0 + 0.3) { L.y = G0.y0 - h; if (vel && vel.y > 0) vel.y = 0; hit = true; }
      else hit = pushRect(L, r, G0) || hit;
    }
    if (hit) p.copy(L.applyMatrix4(e.body.matrixWorld));
    return hit;
  }
  // the players standing on the Overcast's top (every machine sends where its own player is)
  ocRiders(e) {
    const out = [], me = G.me ?? G.player;
    for (const p of G.mp ? [me, ...G.mp.remotes.values()] : [me]) {
      if (!p || p.down || (p !== me && !p.seen)) continue;
      const d = this.deckY(p.pos.x, p.pos.z, p.pos.y + 0.5);
      if (d?.ship === e && p.pos.y < d.y + 0.8) out.push(p);
    }
    return out;
  }
  // a couple of its crew climb out of the hatches on its top (the ones furthest from P), up to
  // three on deck at a time
  ocCrew(e, P) {
    const on = this.list.filter((o) => o.boarder === e.id && !o.dead).length;
    const n = Math.min(2, 3 - on, 8 - this.list.filter((o) => o.type === 'trooper').length);
    if (n <= 0 || !e.inv) return;
    const [A, B, C] = OC_ENV, mw = e.body.matrixWorld;
    const spots = OC_HATCH.map(([x, z]) => _d1.set(x, B * Math.sqrt(1 - (x / A) ** 2 - (z / C) ** 2) + 0.05, z).applyMatrix4(mw).clone())
      .sort((u, v) => v.distanceToSquared(P.pos) - u.distanceToSquared(P.pos));
    for (let k = 0; k < n; k++) {
      const w = spots[k], t = this.spawn('trooper', w.x, w.z);
      t.pos.copy(w); t.root.position.copy(w);
      t.boarder = e.id; t.deck = e; t.cd = rand(0.8, 1.6);
      G.fx.emit('add', w.clone().setY(w.y + 0.5), { count: 14, color: 0xffd070, spread: 2.5, up: 3, life: [0.2, 0.5], size: [0.15, 0.3], intensity: 2 });
    }
    G.audio.play('hit', 0.1);
    say('toast', 'Crew on deck!', 1);
  }
  // a trooper that boarded stays on the deck (unless a real blow throws it overboard, or the ship
  // goes down under it)
  keepAboard(e) {
    const s = this.byId.get(e.boarder);
    if (!s || s.dead || !s.inv) { e.boarder = null; e.deck = null; e.fallDmg = true; return; }
    if (e.deck !== s) { if (e.pos.y < s.pos.y - 3) e.boarder = null; return; }
    if (e.thrown || e.grabbed || Math.hypot(e.kv.x, e.kv.z) > 3) return;
    const L = _d1.copy(e.pos).applyMatrix4(s.inv), q = (L.x / OC_ENV[0]) ** 2 + (L.z / OC_ENV[2]) ** 2;
    if (q > 0.45) { const m = Math.sqrt(0.45 / q); L.x *= m; L.z *= m; e.pos.copy(L.applyMatrix4(s.body.matrixWorld)); }
  }
  // the Overcast's frame this step: what stands on its top rides along with it (turning with it),
  // from where the hull was last step to where it is now
  ocFrame(e) {
    e.root.updateMatrixWorld(true);
    const mw = e.body.matrixWorld;
    if (e.inv) {
      const turn = wrapAngle(e.yaw - e.yaw0);
      const me = G.me ?? G.player;
      if (me.deck === e) { me.pos.applyMatrix4(e.inv).applyMatrix4(mw); me.facing += turn; me.moveYaw += turn; }
      for (const o of this.list) if (o.deck === e && !o.dead && !o.grabbed && !(o.lifted > 0)) { o.pos.applyMatrix4(e.inv).applyMatrix4(mw); o.yaw += turn; }
    } else e.inv = new THREE.Matrix4();
    e.inv.copy(mw).invert();
    e.yaw0 = e.yaw;
  }

  animate(e, dt, disabled) {
    const P = e.P, r = e.root;
    r.position.copy(e.pos);
    r.rotation.y = e.yaw;
    e.phase += dt * (e.moving || 0) * e.speed * (e.type === 'skitter' ? 1.6 : 1.4);
    const s = Math.sin(e.phase);
    if (P.legs) {
      if (e.type === 'skitter') P.legs.forEach((L) => { L.rotation.y = Math.sin(e.phase * 2 + L.userData.row * 2 + (L.userData.s > 0 ? 0 : Math.PI)) * 0.5; });
      else if (e.type === 'rustmother') P.legs.forEach((L) => { L.rotation.y = Math.sin(e.phase * 0.9 + L.userData.row * 1.7 + (L.userData.s > 0 ? 0 : Math.PI)) * 0.3; });
      else if (e.type === 'lancer' || e.type === 'boss' || e.type === 'tidecaller') P.legs.forEach((L, i) => { L.rotation.x = Math.sin(e.phase * 0.7 + i * 1.6) * 0.18; });
      else { P.legs[0].rotation.x = s * 0.6; P.legs[1].rotation.x = -s * 0.6; }
    }
    if (e.type === 'choir') this.animChoir(e, dt);
    if (e.type === 'undertow') this.animUndertow(e, dt);
    if (e.type === 'overcast') this.animOvercast(e, dt);
    if (e.type === 'engine') {
      P.prop.rotation.z += dt * 30;
      if (e.hp < e.maxHp * 0.4 && Math.random() < 0.3) G.fx.smoke(e.pos, 1, 0x2a2a2a, 1.2);
    }
    if (e.type === 'tidecaller') {
      P.crown.rotation.y += dt * 1.5;
      P.water.position.y = 4.4 + Math.sin(e.t * 2.3) * 0.08;
      P.water.scale.y = 0.4 + 0.6 * clamp(e.hp / e.maxHp, 0, 1);
      P.water.position.y -= (1 - P.water.scale.y) * 0.5;
    }
    if (e.type === 'rustmother') {
      const crouch = e.act?.kind === 'pounce' && !e.act.jumped ? clamp(e.act.t / 0.5, 0, 1) : 0;
      e.body.position.y = -0.6 * crouch;
      P.mandibles.forEach((m, i) => { m.rotation.y = (i ? 1 : -1) * (0.15 + Math.abs(Math.sin(e.t * 6)) * 0.25); });
      P.sacs.forEach((sac, i) => sac.scale.setScalar(1 + Math.sin(e.t * 3 + i) * 0.06));
    }
    if (e.type === 'trooper') {
      const aiming = e.burst > 0 || e.cd < 0.5;
      P.gunArm.rotation.x = damp(P.gunArm.rotation.x, aiming ? -1.5 : -0.2 + s * 0.3, 10, dt);
      P.armL.rotation.x = -s * 0.4;
    }
    if (e.type === 'soaker') { P.rotors.forEach((b, i) => (b.rotation.y += dt * 40 * (i ? 1 : -1))); e.body.rotation.z = Math.sin(e.t * 1.7) * 0.1; e.body.rotation.x = e.moving * 0.2; }
    if (e.type === 'howler' || e.type === 'boss') {
      e.pulse = Math.max(0, (e.pulse || 0) - dt);
      if (P.core) P.core.scale.setScalar(1 + e.pulse * 0.8 + Math.sin(e.t * 12) * 0.04);
    }
    if (e.type === 'lancer' && e.charge <= 0) P.cannon.rotation.x = 0;
    // statuses
    const lying = e.trip > 0 && !e.grabbed;
    e.body.rotation.x = damp(e.body.rotation.x, lying ? -1.45 : (e.type === 'soaker' ? e.body.rotation.x : -(P.rear || 0)), 12, dt);
    if (e.grabbed) { e.body.rotation.z = Math.sin(e.t * 25) * 0.15; }
    else if (e.topple > 0) {
      // toppled by Earthbreaker: keeled over on its side, struggling
      e.body.rotation.z = damp(e.body.rotation.z, 0.42 + Math.sin(e.t * 7) * 0.03, 6, dt);
      e.body.position.y = damp(e.body.position.y, -e.height * 0.12, 6, dt);
    } else if (e.type !== 'soaker') {
      e.body.rotation.z = e.lifted > 0 ? Math.sin(e.t * 9) * 0.5 : damp(e.body.rotation.z, 0, 8, dt);
      if (e.boss && e.type !== 'rustmother') e.body.position.y = damp(e.body.position.y, 0, 4, dt);
    }
    if (e.thrown) { e.body.rotation.x += dt * 12; }
    P.tie.visible = e.tied > 0;
    if (P.tie.visible) {
      P.tie.scale.setScalar(e.radius + 0.25);
      P.tie.position.y = e.flying ? 0 : e.height * 0.5 + Math.sin(e.t * 6) * 0.15;
      P.tie.rotation.y += dt * 4;
    }
    if (e.burn > 0 && Math.random() < 0.5) G.fx.fire(this.center(e, _v), 0.5, 1);
    if (e.stun > 0 && !e.caged && !e.tied && Math.random() < 0.3) {
      const a = e.t * 6;
      G.fx.emit('add', new V3(e.pos.x + Math.cos(a) * 0.5, e.pos.y + (e.flying ? 0.8 : e.height + 0.3), e.pos.z + Math.sin(a) * 0.5), { count: 1, color: 0xffe060, spread: 0.1, life: [0.2, 0.3], size: [0.12, 0.18], intensity: 2.5 });
    }
    e.hitFlash = Math.max(0, e.hitFlash - dt);
    P.metal.emissiveIntensity = e.hitFlash > 0 ? 1.2 : 0;
    // health bar
    const hb = P.hb;
    hb.visible = (e.hp < e.maxHp || e.boss) && !e.under;
    if (hb.visible) {
      hb.position.set(0, e.hbY ?? (e.flying ? 1.1 : e.height + 0.5), 0);
      hb.quaternion.copy(r.quaternion).invert().multiply(G.camera.quaternion);
      P.hbFg.scale.x = Math.max(0.001, e.hp / e.maxHp);
    }
    if (e.type === 'overcast') this.ocFrame(e); // (now it's posed: carry what stands on it)
  }

  // the Choir's drones: one per sliver of health, each sprung toward its place in the formation
  animChoir(e, dt) {
    const P = e.P, dp = P.dp, dv = P.dv;
    const shown = Math.ceil(CHOIR_N * clamp(e.hp / e.maxHp, 0, 1));
    if (!P.init) {
      P.init = true;
      for (let i = 0; i < CHOIR_N; i++) { dp[i * 3] = e.pos.x + rand(-3, 3); dp[i * 3 + 1] = e.pos.y + rand(-3, 3); dp[i * 3 + 2] = e.pos.z + rand(-3, 3); }
    }
    // drones lost since last frame burst apart
    for (let i = shown; i < P.shown; i++) {
      _a.set(dp[i * 3], dp[i * 3 + 1], dp[i * 3 + 2]);
      if (Math.random() < 0.6) G.fx.sparks(_a, 0xff6ab0, 4, 5);
      if (Math.random() < 0.3) G.fx.debris(_a, 0x2a2c33, 2, 5);
    }
    P.shown = shown;
    const kind = e.act?.kind, tight = kind === 'scythe' || kind === 'funnel';
    const h = Math.min(dt, 1 / 30), k = (tight ? 90 : kind === 'fist' ? 45 : 24) * h, drag = Math.exp(-(tight ? 16 : 7) * h);
    // (no drone flies through a wall on its way to its place: one that would is put straight there,
    // or held where it is if that's in a wall too)
    const near = G.world.buildings.filter((b) => !b.small && rectGap(b, e.pos.x, e.pos.z) < CHOIR_ARM + 4);
    const walled = (x, y, z) => near.some((b) => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ && y < b.h);
    for (let i = 0; i < shown; i++) {
      this.choirSlot(e, i, _b);
      const j = i * 3;
      dv[j] = (dv[j] + (_b.x - dp[j]) * k) * drag;
      dv[j + 1] = (dv[j + 1] + (_b.y - dp[j + 1]) * k) * drag;
      dv[j + 2] = (dv[j + 2] + (_b.z - dp[j + 2]) * k) * drag;
      const nx = dp[j] + dv[j] * h, ny = dp[j + 1] + dv[j + 1] * h, nz = dp[j + 2] + dv[j + 2] * h;
      if (near.length && walled(nx, ny, nz)) {
        if (!walled(_b.x, _b.y, _b.z)) { dp[j] = _b.x; dp[j + 1] = _b.y; dp[j + 2] = _b.z; }
        dv[j] = dv[j + 1] = dv[j + 2] = 0;
      } else { dp[j] = nx; dp[j + 1] = ny; dp[j + 2] = nz; }
      _c.set(dv[j], dv[j + 1], dv[j + 2]);
      const sp = _c.length();
      if (sp > 0.3) _q.setFromUnitVectors(FWD, _c.divideScalar(sp)); else _q.identity();
      _m4.compose(_a.set(dp[j], dp[j + 1], dp[j + 2]), _q, ONE);
      P.drones.setMatrixAt(i, _m4); P.eyes.setMatrixAt(i, _m4);
    }
    P.drones.count = P.eyes.count = shown;
    P.drones.instanceMatrix.needsUpdate = P.eyes.instanceMatrix.needsUpdate = true;
    P.core.rotation.y += dt * 2; P.core.rotation.x += dt * 1.3;
    P.core.scale.setScalar(1 + Math.sin(e.t * 8) * 0.08 + (e.act?.kind === 'face' ? 0.3 : 0));
    P.rings.forEach((r, i) => { r.rotation.x += dt * (1 + i * 0.6); r.rotation.y += dt * (0.7 - i * 0.4); });
  }

  // the Undertow's body follows the path its head took (so it arcs out of the street and back in)
  animUndertow(e, dt) {
    const P = e.P;
    if (e.net) e.under = !!e.xs?.[0];
    if (!P.trail) {
      P.trail = [];
      for (let k = 40; k >= 1; k--) P.trail.push(new V3(e.pos.x, e.pos.y - k * 0.8, e.pos.z));
      P.look = new V3(0, 0, 1);
    }
    const tr = P.trail;
    // backing down its own path (sinking into the hole it rose from): the body retracts with it,
    // rather than being laid back out along the way it came
    const hole = e.act?.kind === 'rear' || e.act?.kind === 'jam';
    while (tr.length > 2) {
      const n = tr.length;
      // (risen out of a hole, nothing of it is above its head: sinking pulls it all back in)
      if (!(hole && tr[n - 1].y > e.pos.y + 0.3) && e.pos.distanceToSquared(tr[n - 2]) >= tr[n - 1].distanceToSquared(tr[n - 2])) break;
      tr.pop();
    }
    if (tr[tr.length - 1].distanceToSquared(e.pos) > 0.09) { tr.push(e.pos.clone()); if (tr.length > 300) tr.shift(); }
    // (keep enough path for the whole body: extend the tail straight down)
    while (tr.length < 60) tr.unshift(tr[0].clone().setY(tr[0].y - 0.8));
    // the head looks where it's going, or at its prey while it rears up
    const up = (e.act?.kind === 'rear' || e.act?.kind === 'jam') && e.pos.y > 0;
    if (up) _a.set(Math.sin(e.yaw), -0.25, Math.cos(e.yaw));
    else { _a.subVectors(e.pos, tr[Math.max(0, tr.length - 4)]); if (_a.lengthSq() < 1e-4) _a.copy(P.look); }
    P.look.lerp(_a.normalize(), 1 - Math.exp(-dt * 8)).normalize();
    P.head.position.copy(e.pos);
    P.head.lookAt(_b.copy(e.pos).add(P.look));
    P.head.visible = e.pos.y > -2.6;
    P.drill.rotation.z += dt * (e.under ? 18 : 9);
    // lay the segments along the trail, nose to tail
    const segs = P.segs;
    let k = 0, want = 2.3, walked = 0;
    for (let i = tr.length - 1; i > 0 && k < segs.length; i--) {
      const a = tr[i], b = tr[i - 1], L = a.distanceTo(b);
      while (k < segs.length && walked + L >= want) {
        const g = segs[k];
        g.position.lerpVectors(a, b, (want - walked) / L);
        g.lookAt(_b.copy(g.position).add(_c.subVectors(a, b)));
        g.visible = g.position.y > -2.2;
        k++; want += 1.75;
      }
      walked += L;
    }
    for (; k < segs.length; k++) segs[k].visible = false;
  }

  // the Overcast: listing toward each engine it has lost (smoke pouring from the empty pylons), nose
  // first into the street when the last goes, and its searchlight beam on the street
  animOvercast(e, dt) {
    const P = e.P;
    // (a co-op guest's stand-in: from the host's e.xs, see ocXs)
    let lost = e.lost || 0, phase = e.ocPhase === 'crash' ? 1 : e.ocPhase === 'wreck' ? 2 : 0, fall = e.fall || 0;
    if (e.net && e.xs) {
      const x = e.xs;
      if (x[0]) { e.spot = e.spot || new V3(); e.spot.set(x[1], 0, x[2]); e.heat = x[3]; } else e.spot = null;
      lost = x[4] | 0; phase = x[5] | 0; fall = x[6] || 0;
    }
    // the list: down on the side (and end) whose engines are gone
    let side = 0, end = 0;
    OC_PODS.forEach(([x, , z], i) => { if (lost & (1 << i)) { side += Math.sign(x); end += Math.sign(z); } });
    let pitch = -0.06 * end, roll = -0.07 * side;
    if (phase) { pitch = lerp(pitch, -0.45, ease(phase === 2 ? 1 : fall)); roll *= 1.5; }
    if (phase === 2) pitch = -0.16; // (settled: its nose dug into the street)
    if (!e.net) P.rear = pitch; // (sent to guests with the rest of its pose)
    e.roll = damp(e.roll || 0, roll, 2, dt);
    e.root.rotation.z = Math.sin(e.t * 0.5) * 0.03 * (phase === 2 ? 0 : 1) + e.roll;
    // smoke from each empty pylon; the whole hull burns once it's falling or down
    OC_PODS.forEach(([x, y, z], i) => {
      if (!(lost & (1 << i)) || Math.random() > 0.5) return;
      G.fx.smoke(e.body.localToWorld(_a.set(x * 0.8, y, z)), 1, 0x222222, 2.2);
      if (Math.random() < 0.3) G.fx.sparks(e.body.localToWorld(_a.set(x * 0.8, y, z)), 0xff8a3a, 3, 4);
    });
    if (phase && Math.random() < 0.7) G.fx.smoke(e.body.localToWorld(_a.set(rand(-3, 3), rand(0, 3), rand(-8, 8))), 1, 0x1e1e1e, 3);
    P.beam.visible = P.disc.visible = !!e.spot;
    if (!e.spot) return;
    e.root.updateMatrixWorld();
    const from = P.lamp.getWorldPosition(_a);
    const to = _b.set(e.spot.x, G.world.groundY(e.spot.x, e.spot.z, 999) + 0.06, e.spot.z);
    const d = _c.subVectors(to, from);
    // an oblique cone: its tip at the lamp and its base the lit circle on the ground (the disc), so
    // it meets the street all the way round. (A cone pointed along lamp -> spot has its base tilted
    // square to that line: with the ship off to one side, the rim on the ship's side hung metres up
    // in the air and the beam stopped short of the ground there.) Its unit geometry's y = 0 .. -1
    // runs lamp -> spot; x and z stay level.
    P.beam.matrix.set(1, -d.x, 0, from.x, 0, -d.y, 0, from.y, 0, -d.z, 1, from.z, 0, 0, 0, 1);
    P.beam.matrixWorldNeedsUpdate = true;
    P.disc.position.copy(to);
    // white while it searches, red as it locks on
    const hot = clamp((e.heat || 0) / 1.2, 0, 1);
    P.beamMat.color.setRGB(lerp(1.6, 2.2, hot), lerp(1.5, 0.3, hot), lerp(1.1, 0.2, hot));
    P.discMat.color.copy(P.beamMat.color).multiplyScalar(0.7);
    // with the camera inside the cone the beam would fill the screen (and bloom it out): fade it
    // to a faint haze there, so a spotted player can still see what they're fighting
    // (its level slice at the camera's height: a circle of radius r round lamp + d * t)
    const cam = G.camera.position, t = clamp((from.y - cam.y) / -d.y, 0, 1);
    const r = lerp(0.3, 4.2, t), off = Math.hypot(from.x + d.x * t - cam.x, from.z + d.z * t - cam.z);
    P.beamMat.opacity = 0.1 * clamp((off - r) / 3, 0.12, 1);
    // draw one wall of the cone, never both: from outside the near wall (it covers the whole beam
    // down to the ground, where a sight line through the near wall leaves by the open base and never
    // meets the far wall), from inside the far wall all round
    P.beamMat.side = off < r ? THREE.BackSide : THREE.FrontSide;
  }
}

// ------------------------------------------------------------------ waves
// clearing a wave patches the kid up (or banks a full heal for when the alien times out)
export function healAfterWave(P) {
  if (P.down) return;
  if (P.form === 'boy') P.hp = P.maxHp;
  else P.boyHp = 100;
}

class Waves {
  constructor(en) {
    this.en = en; this.i = -1; this.state = 'idle'; this.t = 0; this.queue = []; this.spawnT = 0;
  }
  start() {
    // testing: ?wave=N in the address starts at wave N
    const n = +new URLSearchParams(location.search).get('wave');
    if (n > 1) this.i = Math.min(n, WAVES.length) - 2;
    this.next();
  }
  get total() { return WAVES.length; }
  next() {
    this.i++;
    if (this.i >= WAVES.length) { this.state = 'done'; G.gameOver(true); return; }
    const w = WAVES[this.i];
    this.queue = [];
    const mult = (G.diff?.count ?? 1) * (G.mp?.waveScale ?? 1); // co-op: more robots per extra player
    for (const k in w.list) {
      const n = isBossType(k) ? w.list[k] : Math.max(1, Math.round(w.list[k] * mult));
      for (let q = 0; q < n; q++) this.queue.push(k);
    }
    this.queue.sort(() => Math.random() - 0.5);
    // the boss walks in first
    const bi = this.queue.findIndex(isBossType);
    if (bi > 0) this.queue.unshift(...this.queue.splice(bi, 1));
    const boss = Object.keys(w.list).find(isBossType);
    const lvl = LEVELS[w.level];
    const firstOfLevel = this.i === 0 || WAVES[this.i - 1].level !== w.level;
    this.state = 'intro'; this.t = firstOfLevel ? 4.4 : 3.2;
    if (firstOfLevel) {
      say('banner', `LEVEL ${w.level + 1}`, lvl.name, 2.2, '#39ff7a');
      setTimeout(() => say('banner', `WAVE ${this.i + 1}`, w.name, 2.2, '#ffffff'), 2200);
    } else say('banner', boss ? 'BOSS' : `WAVE ${this.i + 1}`, w.name, 3, boss ? '#ff4a8a' : '#ffffff');
    G.audio.play(boss ? 'bossRoar' : 'wave');
    G.world.setRain(!!w.rain && !(G.ult?.rainHold > 0));
    if (w.rain) setTimeout(() => say('toast', 'A storm rolls in…', 1.8), 1200);
    if (w.hint) setTimeout(() => say('toast', w.hint, 4.5), w.rain ? 3300 : firstOfLevel ? 2600 : 1600);
  }
  get raining() { return !!WAVES[Math.max(0, Math.min(this.i, WAVES.length - 1))]?.rain; }
  spawnOne() {
    const type = this.queue.shift();
    const pp = G.player.pos;
    const dist = ([x, z]) => Math.hypot(x - pp.x, z - pp.z);
    let cands = SPAWNS.filter((s) => dist(s) > 55 && dist(s) < 125);
    if (!cands.length) cands = SPAWNS.filter((s) => dist(s) > 55).sort((a, b) => dist(a) - dist(b)).slice(0, 4);
    if (!cands.length) cands = SPAWNS;
    const [x, z] = pick(cands);
    this.en.spawn(type, x + rand(-3, 3), z + rand(-3, 3));
  }
  update(dt) {
    if (this.state === 'idle' || this.state === 'done') return;
    const alive = this.en.list.length;
    if (this.state === 'intro') {
      this.t -= dt;
      if (this.t <= 0) { this.state = 'spawning'; this.spawnT = 0; }
    } else if (this.state === 'spawning' || this.state === 'fighting') {
      if (this.queue.length) {
        this.spawnT -= dt;
        if (this.spawnT <= 0 && alive < 14) { this.spawnOne(); this.spawnT = 0.75; }
      } else this.state = 'fighting';
      if (!this.queue.length && alive === 0) {
        this.state = 'clear'; this.t = 6;
        const bonus = 500 * (this.i + 1);
        G.score += bonus;
        if (this.i < WAVES.length - 1) say('banner', WAVES[this.i + 1].level !== WAVES[this.i].level ? `LEVEL ${WAVES[this.i].level + 1} CLEAR` : 'WAVE CLEAR', `+${bonus} bonus`, 3, '#39ff7a');
        G.audio.play('pickup');
        healAfterWave(G.player);
        G.mp?.healAll();
      }
    } else if (this.state === 'clear') {
      this.t -= dt;
      if (this.t <= 0) this.next();
    }
    const w = WAVES[Math.min(this.i, WAVES.length - 1)];
    const left = alive + this.queue.length;
    const boss = this.en.list.find((e) => e.bossName);
    const inLevel = WAVES.filter((q) => q.level === w.level), k = inLevel.indexOf(w) + 1;
    G.hud.setWave(`LEVEL ${w.level + 1} · ${LEVELS[w.level].name} · ${k}/${inLevel.length}`,
      this.state === 'clear' ? 'Next wave incoming…' : boss ? this.bossLine(boss, left) : `${w.name} · ${left} robot${left === 1 ? '' : 's'} left`);
  }
  // (the Overcast in the air: its health doesn't move, so count down its engines instead)
  bossLine(b, left) {
    if (b.type === 'overcast' && !b.ocPhase && b.podsUp != null) {
      const n = b.podsUp;
      return `${b.bossName} · ${n} engine${n === 1 ? '' : 's'} left · ${left - 1 - n} others`;
    }
    return `${b.bossName} ${Math.ceil(b.hp / b.maxHp * 100)}% · ${left - 1} others`;
  }
}
