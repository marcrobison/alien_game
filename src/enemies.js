import * as THREE from 'three';
import { G } from './state.js';
import { V3, rand, pick, clamp, lerp, damp, turnToward, wrapAngle, pointSegDist, dirFromYaw } from './util.js';
import { ROADS } from './world.js';
import { detailNormal, wornRoughness } from './textures.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const _v = new V3(), _v2 = new V3(), _v3 = new V3();
// HUD lines that everyone in a multiplayer game should see (the host runs the robots and waves)
const say = (fn, ...a) => { G.hud[fn](...a); G.mp?.say(fn, a); };

const DEF = {
  trooper: { hp: 70, speed: 5.5, range: 24, radius: 0.55, height: 2.0, score: 100 },
  soaker: { hp: 50, speed: 7, range: 15, radius: 0.85, height: 1.0, score: 150, flying: true },
  lancer: { hp: 110, speed: 3.6, range: 40, radius: 1.0, height: 2.1, score: 200 },
  howler: { hp: 95, speed: 4.2, range: 17, radius: 0.85, height: 1.8, score: 200 },
  skitter: { hp: 28, speed: 13, range: 5, radius: 0.45, height: 0.7, score: 60 },
  // bosses: one at the end of each level
  tidecaller: { hp: 2000, speed: 3.2, range: 26, radius: 2.6, height: 6.5, score: 3000, boss: 'TIDECALLER' },
  rustmother: { hp: 2300, speed: 4.6, range: 20, radius: 2.8, height: 4.2, score: 3500, boss: 'RUSTMOTHER' },
  boss: { hp: 2800, speed: 2.8, range: 32, radius: 3.0, height: 9, score: 5000, boss: 'WARDEN' },
};
export const isBossType = (t) => !!DEF[t]?.boss;

// Three levels of two waves; the second wave of each level brings its boss.
export const LEVELS = [
  { name: 'DOWNTOWN', sub: 'The Syndicate rolls in' },
  { name: 'STORM DISTRICT', sub: 'Oil, rain and a nest of skitters' },
  { name: 'THE WARDEN', sub: 'Their war machine comes for you' },
];
const WAVES = [
  { level: 0, name: 'Scrap Troopers', list: { trooper: 5 }, hint: 'Press Q to pop the dial, pick a form, click to slam it down.' },
  { level: 0, name: 'TIDECALLER', list: { tidecaller: 1, trooper: 3, soaker: 3 }, hint: 'A walking water tank. It floods the street — bad news for Cinderskull, unless he goes Supernova.' },
  { level: 1, name: 'Skitter Swarm', list: { trooper: 4, skitter: 6, lancer: 2 }, hint: 'Skitters leak oil (Velocirazor beware). Shardjaw can reflect Lancer lasers with Shift.' },
  { level: 1, name: 'RUSTMOTHER', list: { rustmother: 1, howler: 2, soaker: 2, trooper: 3 }, rain: true, hint: 'The skitter queen. She lays swarms and lobs oil — Velocirazor\'s Stopwatch tears through broods.' },
  { level: 2, name: 'Full Assault', list: { lancer: 3, howler: 3, trooper: 6, soaker: 3, skitter: 6 }, hint: 'Ultimates charge as you deal and take damage while transformed. R unleashes one.' },
  { level: 2, name: 'WARDEN Mk-IX', list: { boss: 1, trooper: 4, skitter: 6 }, rain: true, hint: 'The Syndicate\'s war machine. Topple it with Quadbrute\'s Earthbreaker.' },
];

const SPAWNS = [];
for (const r of ROADS) SPAWNS.push([r, -114], [r, 114], [-114, r], [114, r]);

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
  }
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
    this.list.splice(this.list.indexOf(e), 1);
    this.byId.delete(e.id);
    const me = G.me;
    if (me?.held?.ref === e) { me.held = null; me.st.holding = null; }
  }

  make(type, id, x, z, hp) {
    const d = DEF[type];
    const { root, body, P } = buildEnemy(type);
    const e = {
      type, root, body, P, ...d, hp, maxHp: hp, boss: !!d.boss, bossName: d.boss || null, topple: 0,
      pos: new V3(x, d.flying ? 12 : 0, z), kv: new V3(), yaw: 0, t: rand(0, 10),
      cd: rand(1, 2.5), stun: 0, tied: 0, trip: 0, burn: 0, caged: null, grabbed: false, thrown: false, lifted: 0,
      strafe: Math.random() < 0.5 ? 1 : -1, strafeT: rand(2, 5), stuckT: 0, lastPos: new V3(x, 0, z), detour: 0, detourDir: 1,
      hitFlash: 0, dead: false, orbit: rand(0, 6.28), oilT: rand(2, 5), burst: 0, burstT: 0, charge: 0, aimPt: new V3(), phase: 0, summoned: 0,
      altitude: rand(6.5, 9), id, netRef: ['E', id],
    };
    this.scene.add(root);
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
      if (e.dead || (filter && !filter(e))) continue;
      const d = Math.hypot(e.pos.x - pos.x, e.pos.z - pos.z) - e.radius;
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  aimTarget(o, dir, maxD, maxAng) {
    let best = null, ba = maxAng;
    for (const e of this.list) {
      if (e.dead || e.grabbed) continue;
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
    G.fx.explosion(c, e.boss ? 3 : e.type === 'skitter' ? 0.5 : 0.8);
    G.fx.debris(c, 0x2a2c33, e.boss ? 40 : 10, 9);
    G.fx.decal('scorch', e.pos.x, e.pos.z, e.boss ? 10 : 2.5, 30);
    G.audio.play('enemyDie', 0.04);
    if (e.boss) {
      G.audio.play('explode'); G.fx.shake(1.5);
      for (let k = 0; k < 6; k++) setTimeout(() => G.fx.explosion(c.clone().add(new V3(rand(-4, 4), rand(-3, 3), rand(-4, 4))), 1.5), k * 180);
      if (e.type === 'tidecaller') { G.fx.water(c, 60, { x: 0, y: 8, z: 0 }, 9); for (let k = 0; k < 6; k++) G.world.addZone('puddle', e.pos.x + rand(-5, 5), e.pos.z + rand(-5, 5), 3, 20); }
      if (e.type === 'rustmother') for (let k = 0; k < 5; k++) G.world.addZone('oil', e.pos.x + rand(-5, 5), e.pos.z + rand(-5, 5), 2.5, 30);
      say('banner', `${e.bossName} DOWN`, `+${e.score.toLocaleString()}`, 2.5, '#39ff7a');
    }
    G.score += Math.round(e.score * (e.lastMult ?? G.combo?.mult ?? 1));
    const me = G.me ?? G.player;
    if (me.held?.ref === e) { me.held = null; me.st.holding = null; }
    this.scene.remove(e.root);
    this.list.splice(this.list.indexOf(e), 1);
    this.byId.delete(e.id);
    const drops = e.boss ? 5 : Math.random() < 0.2 ? 1 : 0;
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
      if (e.burn > 0) {
        e.burn -= dt;
        e.hp -= 7 * dt;
        if (e.hp <= 0) { this.kill(e); continue; }
      }
      const disabled = e.stun > 0 || e.tied > 0 || e.caged || e.grabbed || e.thrown || e.lifted > 0;

      // ---------- physics
      if (e.launched) this.launchTick(e);
      if (!e.grabbed && e.lifted <= 0) {
        const py = e.pos.y;
        e.pos.addScaledVector(e.kv, dt);
        // (from where it was before this step, so a fast fall onto a roof lands on it)
        const gy = W.groundY(e.pos.x, e.pos.z, Math.max(py, e.pos.y));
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
      // stuck → detour sideways for a moment
      if (!noAI) e.stuckT += dt;
      if (e.stuckT > 1) {
        if (e.pos.distanceTo(e.lastPos) < 0.6 && dist > e.range * 0.8 && !disabled) { e.detour = 1.6; e.detourDir = Math.random() < 0.5 ? 1 : -1; }
        e.lastPos.copy(e.pos); e.stuckT = 0;
      }
      // separation
      for (const o of this.list) {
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
    hb.visible = e.hp < e.maxHp || e.boss;
    if (hb.visible) {
      hb.position.set(0, e.flying ? 1.1 : e.height + 0.5, 0);
      hb.quaternion.copy(r.quaternion).invert().multiply(G.camera.quaternion);
      P.hbFg.scale.x = Math.max(0.001, e.hp / e.maxHp);
    }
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
  start() { this.next(); }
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
    let cands = SPAWNS.filter(([x, z]) => Math.hypot(x - pp.x, z - pp.z) > 55);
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
    const boss = this.en.list.find((e) => e.boss);
    const inLevel = WAVES.filter((q) => q.level === w.level), k = inLevel.indexOf(w) + 1;
    G.hud.setWave(`LEVEL ${w.level + 1} · ${LEVELS[w.level].name} · ${k}/${inLevel.length}`,
      this.state === 'clear' ? 'Next wave incoming…' : boss ? `${boss.bossName} ${Math.ceil(boss.hp / boss.maxHp * 100)}% · ${left - 1} others` : `${w.name} · ${left} robot${left === 1 ? '' : 's'} left`);
  }
}
