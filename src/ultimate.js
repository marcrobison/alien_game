import * as THREE from 'three';
import { G } from './state.js';
import { Input } from './input.js';
import { FORMS } from './player.js';
import { V3, clamp, damp, lerp, rand } from './util.js';

// Ultimates: each alien's signature super move, played as its own cinematic.
//
// The meter fills while you're transformed, from damage you deal and damage you take, and
// carries over between forms. When it's full, R aims the current alien's ultimate (a preview of
// its reach and of every robot it will hit: see AIM) and R or LMB unleashes it:
//   CINDERSKULL  SUPERNOVA        rises on a flame pillar, becomes a sun and detonates; boils
//                                 away every puddle, hydrant and rain shower; wipes out Soakers
//   QUADBRUTE    EARTHBREAKER     sky-high leap and a four-fist slam that splits the street;
//                                 the only thing that topples a boss
//   VELOCIRAZOR  STOPWATCH        runs so fast time stops; strikes a chain of robots (fliers too),
//                                 each the next within reach of the last, and they all take the
//                                 hits at once when time resumes
//   SHARDJAW     PRISM CATHEDRAL  a ring of giant spires and a sky prism that rains a lattice of
//                                 beams on every robot in sight; the spires stay, drinking
//                                 bullets and lasers and refracting them back
//
// While a cutscene plays the robots don't think (their physics still runs, so blasts fling
// them), the player can't be hurt and the alien timer holds. Space / click skips to the payoff.

const OUT_T = 0.9; // seconds to swing back to the gameplay camera
const UP = new V3(0, 1, 0);
const ss = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const lin = (a, b, t) => clamp((t - a) / (b - a), 0, 1);
const _a = new V3(), _b = new V3(), _c = new V3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();

// a point around c, relative to a facing yaw: ang 0 = in front of it, PI = behind
function around(c, yaw, ang, dist, h, out = new V3()) {
  return out.set(c.x + Math.sin(yaw + ang) * dist, c.y + h, c.z + Math.cos(yaw + ang) * dist);
}
const flatDist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const alive = (maxD, from) => G.enemies.list.filter((e) => !e.dead && flatDist(e.pos, from) < maxD);

// ------------------------------------------------------------------ shared props
// The props' lights exist from load on (Ultimate.warm), one each, shared by whoever's ultimate is
// showing: adding a light to the scene mid-game makes three.js recompile every material in the
// city, which froze the first Supernova for seconds.
let SUN_LIGHT = null, PRISM_LIGHT = null;
function lights() {
  if (SUN_LIGHT) return;
  SUN_LIGHT = new THREE.PointLight(0xff9a40, 0, 90, 1.4);
  PRISM_LIGHT = new THREE.PointLight(0x39ff7a, 0, 60, 1.4);
  G.scene.add(SUN_LIGHT, PRISM_LIGHT);
}
// the meshes: one set per player whose ultimate is showing ('me', or a remote player's id in
// multiplayer); every set shares its materials' shaders, so a new one compiles nothing
const SUNS = new Map();
function sun(key = 'me') {
  if (SUNS.has(key)) return SUNS.get(key);
  const g = new THREE.Group();
  const core = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 3, 1.2) }));
  const shell = new THREE.Mesh(new THREE.SphereGeometry(1.35, 32, 20), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 0.7, 0.12), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
  const corona = new THREE.Mesh(new THREE.SphereGeometry(1.9, 32, 20), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.35, 0.05), transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide }));
  g.add(core, shell, corona);
  g.visible = false;
  G.scene.add(g);
  lights();
  const S = { g, core, shell, corona, light: SUN_LIGHT };
  SUNS.set(key, S);
  return S;
}
const PRISMS = new Map();
function prism(key = 'me') {
  if (PRISMS.has(key)) return PRISMS.get(key);
  const mat = G.crystals.mat.clone();
  mat.emissive.set(0x1aff7a); mat.emissiveIntensity = 1.2;
  const m = new THREE.Mesh(new THREE.OctahedronGeometry(1, 0), mat);
  m.scale.set(1, 1.6, 1);
  const halo = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.05, 8, 48), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 3, 1.6), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
  halo.rotation.x = Math.PI / 2;
  const g = new THREE.Group();
  g.add(m, halo);
  g.visible = false;
  G.scene.add(g);
  lights();
  const R = { g, m, halo, mat, light: PRISM_LIGHT };
  PRISMS.set(key, R);
  return R;
}
// where the Prism Cathedral's prism hangs over a spot: as high as the sky allows
function prismAt(B) {
  const room = G.world.raycast(_a.copy(B).setY(B.y + 2.5), UP, 16) + 2.5;
  return B.clone().setY(B.y + clamp(room - 2, 7, 13));
}
// Velocirazor's afterimages: frozen copies of the model in a see-through blue
const ghostMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 0.8, 2.4), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false });
function ghost(model) {
  const g = model.root.clone(true);
  g.traverse((o) => { if (o.isMesh) { o.material = ghostMat; o.castShadow = false; } });
  G.scene.add(g);
  return g;
}

// ------------------------------------------------------------------ aiming (R)
// R doesn't fire the ultimate straight off: it shows what it will do first (rings on the ground
// for its reach, a marker on every robot it will hit, Earthbreaker's arc and fissures), and R or
// LMB unleashes exactly that. What each one reaches, in metres:
//   leap   how far Earthbreaker carries him (to the spot under the crosshair, short of buildings)
//   slam   its blast round the landing; crack: how near the fissures reach; topple: bosses
//   first  Stopwatch's first robot: picked by the crosshair, within this of him
//   hop    and on from each robot to the nearest one not yet hit, while there's one this close:
//          a long line of robots goes down one after the other; a lone one, just that one
//   prism  Prism Cathedral's lattice (and the beams the spires send back after)
//   nova   Supernova's blast
export const AIM = { leap: 36, slam: 13, crack: 3.4, topple: 18, first: 22, hop: 13, maxChain: 40, prism: 40, nova: 28 };
const COLORS = { quad: 0xff5a3a, velo: 0x5aa8ff, shard: 0x39ff7a, cinder: 0xff8a2a };

// Earthbreaker: the spot under the crosshair (no lock-on), no further than AIM.leap, and short of
// any building in the way (he doesn't come down inside one)
function quakePlan(P) {
  const a = P.aim, W = G.world, B = P.pos;
  const t = W.raycast(a.origin, a.dir, 220);
  const dir = new V3();
  if (t < 220) dir.set(a.origin.x + a.dir.x * t - B.x, 0, a.origin.z + a.dir.z * t - B.z);
  else dir.set(a.dir.x, 0, a.dir.z).multiplyScalar(1000); // the sky: as far as he can
  let d = dir.length();
  if (d < 0.01) { dir.set(Math.sin(P.facing), 0, Math.cos(P.facing)); d = 0; } else dir.divideScalar(d);
  d = Math.min(d, AIM.leap);
  const hit = W.raycast(_a.copy(B).setY(B.y + 1), dir, d + 3);
  if (hit < d + 3) d = Math.max(0, hit - 3.5);
  const to = B.clone().addScaledVector(dir, d);
  to.y = W.groundY(to.x, to.z, B.y + 1);
  // who it hits: the blast round the landing, and anyone along the fissures
  const perp = new V3(-dir.z, 0, dir.x), cracks = [[dir, 8 * 2.6], [dir.clone().negate(), 8 * 2.6], [perp, 4 * 2.3], [perp.clone().negate(), 4 * 2.3]];
  const hits = [], bosses = [];
  for (const e of G.enemies.list) {
    if (e.dead) continue;
    const dx = e.pos.x - to.x, dz = e.pos.z - to.z, r = Math.hypot(dx, dz);
    if (e.boss && e.rival == null && r < AIM.topple) bosses.push(e);
    let near = r < AIM.slam;
    for (const [v, len] of cracks) {
      if (near) break;
      const along = clamp(dx * v.x + dz * v.z, 0, len), off = Math.hypot(dx - v.x * along, dz - v.z * along);
      near = off < AIM.crack;
    }
    if (near) hits.push(e);
  }
  return { to, dir, perp, d, cracks, hits, bosses };
}

// Stopwatch's chain: the robot nearest the crosshair within AIM.first of him, and every robot
// linked to it through robots no more than AIM.hop apart (a long line of them: the lot; a lone one:
// just that one), struck in the order of a quick tour (always the nearest one left next)
function chainPlan(P) {
  const B = P.pos, a = P.aim, left = G.enemies.list.filter((e) => !e.dead);
  let first = null, best = Infinity;
  for (const e of left) {
    if (flatDist(e.pos, B) > AIM.first) continue;
    const c = G.enemies.center(e, _b).sub(a.origin), len = c.length() || 1;
    const off = 1 - c.dot(a.dir) / len + (e === a.target ? -1 : 0); // (how far off the crosshair)
    if (off < best) { best = off; first = e; }
  }
  if (!first) return { chain: [], hits: [] };
  // everyone linked to the first, hop by hop
  const linked = [first];
  left.splice(left.indexOf(first), 1);
  for (let i = 0; i < linked.length && linked.length < AIM.maxChain; i++) {
    for (let j = left.length - 1; j >= 0; j--) {
      if (flatDist(left[j].pos, linked[i].pos) <= AIM.hop) linked.push(left.splice(j, 1)[0]);
    }
  }
  linked.length = Math.min(linked.length, AIM.maxChain);
  // the tour
  const chain = [first], rest = linked.slice(1);
  while (rest.length) {
    const at = chain[chain.length - 1].pos;
    let k = 0;
    for (let j = 1; j < rest.length; j++) if (flatDist(rest[j].pos, at) < flatDist(rest[k].pos, at)) k = j;
    chain.push(rest.splice(k, 1)[0]);
  }
  return { chain, hits: chain };
}

const PLANS = {
  quad: quakePlan,
  velo: chainPlan,
  shard: (P) => ({ hits: alive(AIM.prism, P.pos) }),
  cinder: (P) => ({ hits: alive(AIM.nova, P.pos) }),
};

// the preview's meshes: the markings on the ground hide behind things like anything else (so
// they don't paint over the alien), the arc, the chain and the markers on the robots never do
class AimViz {
  constructor() {
    const mat = (op, onTop) => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: op, depthTest: !onTop, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const mesh = (geo, op, onTop = false) => {
      const m = new THREE.Mesh(geo, mat(op, onTop));
      m.renderOrder = 990; m.frustumCulled = false; m.visible = false;
      G.scene.add(m);
      return m;
    };
    this.ring = mesh(new THREE.BufferGeometry(), 0.9);
    this.ring2 = mesh(new THREE.BufferGeometry(), 0.5);
    this.disc = mesh(new THREE.CircleGeometry(1, 96).rotateX(-Math.PI / 2), 0.1);
    this.strips = [0, 1, 2, 3].map(() => mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), 0.28));
    const markGeo = new THREE.RingGeometry(0.78, 1, 40).rotateX(-Math.PI / 2);
    this.marks = Array.from({ length: AIM.maxChain + 10 }, () => mesh(markGeo, 0.95, true));
    // Stopwatch: a bubble AIM.hop across round each robot in the chain (two bubbles touching: he
    // can hop from one to the other)
    const bubGeo = new THREE.RingGeometry(AIM.hop / 2 - 0.18, AIM.hop / 2, 72).rotateX(-Math.PI / 2);
    this.bubbles = Array.from({ length: AIM.maxChain }, () => mesh(bubGeo, 0.55));
    this.dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.17, 8, 6), mat(0.9, true), 500);
    this.dots.renderOrder = 991; this.dots.frustumCulled = false; this.dots.visible = false;
    G.scene.add(this.dots);
    this.all = [this.ring, this.ring2, this.disc, ...this.strips, ...this.marks, ...this.bubbles, this.dots];
    this._m = new THREE.Matrix4(); this._s = new V3(); this._p = new V3();
    this.t = 0;
  }
  hide() { for (const m of this.all) m.visible = false; }
  color(hex) { for (const m of this.all) m.material.color.setHex(hex); }
  // a flat ring, radius r, w wide (the geometry is rebuilt only when r changes)
  setRing(m, at, r, w = 0.4) {
    if (m._r !== r) { m.geometry.dispose(); m.geometry = new THREE.RingGeometry(Math.max(0.05, r - w), r, 160).rotateX(-Math.PI / 2); m._r = r; }
    m.position.set(at.x, at.y + 0.25, at.z); m.visible = true;
  }
  dot(i, p, s) { this._m.makeScale(s, s, s).setPosition(p); this.dots.setMatrixAt(i, this._m); }
  // dots streaming along a path of points (flowing away from its start)
  path(pts, n0 = 0, step = 1.3) {
    let n = n0, carry = (this.t * 6) % step;
    for (let i = 0; i + 1 < pts.length && n < 500; i++) {
      const a = pts[i], b = pts[i + 1], len = a.distanceTo(b);
      for (let s = carry; s < len && n < 500; s += step) this.dot(n++, this._p.lerpVectors(a, b, s / len), 1);
      carry = ((carry - len) % step + step) % step;
    }
    return n;
  }
  mark(i, e, big = false) {
    const m = this.marks[i];
    if (!m) return;
    const r = (e.radius || 1) + (big ? 1.4 : 0.7), k = 1 + Math.sin(this.t * 9 + i) * 0.08;
    m.scale.set(r * k, 1, r * k);
    m.position.set(e.pos.x, e.pos.y + 0.2, e.pos.z);
    m.visible = true;
  }
  draw(form, P, plan, dt) {
    this.t += dt;
    this.hide();
    this.color(COLORS[form]);
    const B = P.pos;
    let n = 0;
    if (form === 'quad') {
      const { to, cracks, bosses } = plan;
      this.setRing(this.ring, to, AIM.slam, 0.45);
      this.disc.position.set(to.x, to.y + 0.22, to.z); this.disc.scale.setScalar(AIM.slam); this.disc.visible = true;
      if (bosses.length) this.setRing(this.ring2, to, AIM.topple, 0.3);
      // the fissures the slam splits the street with
      cracks.forEach(([v, len], i) => {
        const s = this.strips[i];
        s.scale.set(AIM.crack * 1.2, 1, len);
        s.position.set(to.x + v.x * len / 2, to.y + 0.23, to.z + v.z * len / 2);
        s.rotation.y = Math.atan2(v.x, v.z);
        s.visible = true;
      });
      // the arc of the leap (to his 15 m apex)
      const pts = [];
      for (let i = 0; i <= 24; i++) { const k = i / 24; pts.push(new V3().lerpVectors(B, to, k).setY(lerp(B.y, to.y, k) + 1 + 15 * 4 * k * (1 - k))); }
      n = this.path(pts, 0, 1.4);
      plan.hits.forEach((e, i) => this.mark(i, e, bosses.includes(e)));
    } else if (form === 'velo') {
      const { chain } = plan;
      this.setRing(this.ring2, B, AIM.first, 0.3); // (how near the first one has to be)
      const pts = [P.center(new V3())];
      chain.forEach((e) => pts.push(G.enemies.center(e, new V3())));
      n = this.path(pts, 0, 1.1);
      chain.forEach((e, i) => {
        this.mark(i, e);
        const b = this.bubbles[i];
        b.position.set(e.pos.x, e.pos.y + 0.25, e.pos.z); b.visible = true;
      });
    } else {
      const r = form === 'shard' ? AIM.prism : AIM.nova;
      this.setRing(this.ring, B, r, 0.55);
      this.disc.position.set(B.x, B.y + 0.22, B.z); this.disc.scale.setScalar(r); this.disc.visible = true;
      if (form === 'shard') this.setRing(this.ring2, B, 5.6, 0.25); // (where the spires rise)
      plan.hits.forEach((e, i) => this.mark(i, e));
    }
    this.dots.count = n;
    this.dots.visible = n > 0;
    this.dots.instanceMatrix.needsUpdate = true;
  }
}

// ------------------------------------------------------------------ the four ultimates
// Each script: len (seconds before the hand-back), title [from, to] for the name card,
// setup(c) once at the start, pose(u, P, c) places the alien, beats [time, fn] fire once,
// tick(u, P, c, dt) runs every frame, cam(u, P, c) → { pos, look, fov }, and optional
// world(u) / fx(u) time scales and grade(u) colour grading. c is the shared shot context.
const ULTS = {
  // ================================================================ SUPERNOVA
  cinder: {
    name: 'SUPERNOVA', tag: 'Ultimate · Burn the sky', len: 4.9, title: [3.25, 4.7],
    setup(c) {
      // rise as high as the sky allows (stay under overhangs)
      const room = G.world.raycast(_a.copy(c.base).setY(c.base.y + 2.4), UP, 14) + 2.4;
      c.sunH = clamp(room - 2.6, 3.5, 9);
      sun();
    },
    pose(u, P, c) {
      let y = 0;
      if (u < 3.1) y = c.sunH * ss(0.9, 2.2, u) + (u > 2.2 ? Math.sin((u - 2.2) * 11) * 0.04 : 0);
      else { const k = lin(3.35, 3.95, u); y = c.sunH * (1 - k * k); }
      P.pos.set(c.base.x, c.base.y + y, c.base.z);
    },
    beats: [
      [0.02, () => G.audio.play('ultCharge')],
      [0.9, (P, c) => {
        G.audio.play('roarCinder'); G.audio.play('whoosh');
        G.fx.decal('scorch', c.base.x, c.base.z, 5, 30, undefined, 1, { y: c.base.y });
        G.fx.ring(_a.copy(c.base).setY(c.base.y + 0.2), 0xff7a20, 0.5, 8, 0.7);
        G.fx.light(c.chest, 0xff7a20, 40, 18, 0.8);
        G.fx.shake(0.5);
      }],
      [2.2, () => G.audio.play('sunHum')],
      [3.1, (P, c) => supernova(P, c)],
      [3.95, (P, c) => {
        G.fx.decal('crater', c.base.x, c.base.z, 6, 40, undefined, 1, { y: c.base.y });
        G.fx.dust(_a.copy(c.base).setY(c.base.y + 0.3), 24, 2.2);
        G.fx.ring(_a.copy(c.base).setY(c.base.y + 0.3), 0xffc080, 1, 9, 0.5, { intensity: 1.2 });
        G.fx.shake(0.8); G.audio.play('land');
      }],
    ],
    props(u, P, c, dt, S = sun()) {
      const cc = P.center(_a);
      // the sun: forms around him, then blows out to a huge fading shell
      const grow = ss(2.15, 3.0, u), blow = lin(3.1, 3.5, u);
      S.g.visible = u > 2.15 && u < 3.5;
      if (S.g.visible) {
        S.g.position.copy(cc);
        const pulse = 1 + Math.sin(u * 40) * 0.04 * grow;
        const r = (0.2 + 3.0 * grow) * pulse + 18 * (1 - Math.pow(1 - blow, 3));
        S.g.scale.setScalar(r);
        S.core.material.color.setRGB(5, 3, 1.2).multiplyScalar(1 - blow);
        S.shell.material.opacity = 0.5 * (1 - blow);
        S.corona.material.opacity = 0.22 * (1 - blow);
        S.core.visible = blow < 0.5;
      }
      S.light.position.copy(cc);
      S.light.intensity = 220 * grow * (1 - blow);
    },
    hide(key) { const S = SUNS.get(key); if (S) { S.g.visible = false; S.light.intensity = 0; } },
    tick(u, P, c, dt, skipped) {
      this.props(u, P, c, dt);
      if (skipped) return;
      const cc = P.center(_a);
      if (u < 0.9) {
        // embers drawn in from all around
        for (let i = 0; i < 4; i++) {
          const a = rand(0, 6.28), r = rand(4, 7);
          _b.set(c.base.x + Math.cos(a) * r, c.base.y + rand(0.2, 3), c.base.z + Math.sin(a) * r);
          G.fx.emit('add', _b, { count: 1, color: 0xff7a20, spread: 0.2, vel: _c.subVectors(cc, _b).multiplyScalar(1.6), life: [0.5, 0.6], size: [0.15, 0.3], intensity: 2.4, drag: 0 });
        }
        for (const f of G.world.fires) if (flatDist(f.pos, c.base) < 14) f.intensity = Math.max(0, f.intensity - dt * 0.6);
      } else if (u < 2.2) {
        // the flame pillar he rides up on
        for (let i = 0; i < 3; i++) {
          _b.set(P.pos.x + rand(-0.3, 0.3), P.pos.y, P.pos.z + rand(-0.3, 0.3));
          G.fx.emit('add', _b, { count: 3, color: 0xff7a20, spread: 1.4, vel: { x: 0, y: -16, z: 0 }, life: [0.2, 0.45], size: [0.5, 0.9], grow: 1.4, intensity: 2.6, colorVar: 0.3, drag: 0.4 });
        }
        if (Math.random() < 0.5) G.fx.smoke(_b.copy(c.base).setY(c.base.y + 0.3), 1, 0x2a2624, 1.6);
      } else if (u < 3.1) {
        // everything nearby is pulled into the star
        for (let i = 0; i < 5; i++) {
          const a = rand(0, 6.28), e = rand(-0.6, 0.9), r = rand(7, 12);
          _b.set(cc.x + Math.cos(a) * Math.cos(e) * r, cc.y + Math.sin(e) * r, cc.z + Math.sin(a) * Math.cos(e) * r);
          G.fx.emit('add', _b, { count: 1, color: 0xffb050, spread: 0.1, vel: _c.subVectors(cc, _b).multiplyScalar(1.7), life: [0.5, 0.55], size: [0.2, 0.4], intensity: 2.6, drag: 0 });
        }
      } else if (u < 4.2 && Math.random() < 0.6) {
        G.fx.fire(_b.set(c.base.x + rand(-14, 14), c.base.y + rand(0, 1), c.base.z + rand(-14, 14)), 1.2, 2);
      }
    },
    world: (u) => (u >= 3.1 && u < 3.75 ? 0.3 : 1),
    grade(u) {
      const k = ss(2.0, 3.0, u) * (1 - ss(3.1, 3.4, u));
      return { desat: 0.15 * k, tint: [1, 0.86 - 0.12 * k, 0.75 - 0.2 * k], expo: 1 - 0.3 * k, radial: 0.05 * (1 - lin(3.1, 3.5, u)) * (u >= 3.1 ? 1 : 0) };
    },
    cam(u, P, c) {
      const B = c.base, Y = c.yaw;
      if (u < 0.9) { const k = ss(0, 0.9, u); return { pos: around(B, Y, lerp(0.45, 0.2, k), lerp(3.6, 2.9, k), lerp(0.75, 0.6, k)), look: _b.copy(B).addScaledVector(UP, 1.25), fov: lerp(50, 44, k) }; }
      if (u < 2.2) { const k = ss(0.9, 2.2, u); return { pos: around(B, Y, lerp(0.35, 0.18, k), lerp(5.5, 7.5, k), 0.35), look: P.center(_b), fov: 60 }; }
      if (u < 3.75) { const k = ss(2.2, 3.1, u); return { pos: around(B, Y, lerp(0.22, 0.3, k), lerp(12, 22, k), lerp(5.5, 8, k)), look: _b.copy(B).addScaledVector(UP, c.sunH * 0.7), fov: 54 }; }
      const k = ss(3.75, 4.9, u);
      return { pos: around(B, Y, lerp(0.75, 0.55, k), lerp(5.6, 4.8, k), lerp(0.6, 1.1, k)), look: _b.copy(B).addScaledVector(UP, 1.3), fov: 48 };
    },
  },

  // ================================================================ EARTHBREAKER
  quad: {
    name: 'EARTHBREAKER', tag: 'Ultimate · Split the street', len: 4.7, title: [2.85, 4.45],
    setup(c) {
      const B = c.base;
      const dir = c.fwd.clone();
      let d = 12;
      if (c.plan) {
        // where the player aimed it (quakePlan); only kept out of a boss it lands right on
        const p = c.plan;
        dir.copy(p.dir); d = p.d;
        c.boss = p.bosses.sort((a, b) => flatDist(a.pos, p.to) - flatDist(b.pos, p.to))[0] || null;
        if (c.boss && flatDist(c.boss.pos, p.to) < c.boss.radius + 2.8) d = Math.max(0, flatDist(c.boss.pos, B) - c.boss.radius - 2.8);
        c.to = B.clone().addScaledVector(dir, d);
        c.to.y = p.d === d ? p.to.y : G.world.groundY(c.to.x, c.to.z, B.y + 1);
        c.setYaw(Math.atan2(dir.x, dir.z));
        c.apex = 15; c.cracks = []; c.cracked = 0;
        return;
      }
      // (no aim given: the nearest boss, else the thickest crowd ahead, else straight on)
      const bosses = alive(40, B).filter((e) => e.boss).sort((a, b) => flatDist(a.pos, B) - flatDist(b.pos, B));
      c.boss = bosses[0] || null;
      if (c.boss) {
        dir.set(c.boss.pos.x - B.x, 0, c.boss.pos.z - B.z);
        d = dir.length() - c.boss.radius - 2.8; dir.normalize();
      } else {
        const crowd = alive(28, B).filter((e) => !e.flying && (e.pos.x - B.x) * c.fwd.x + (e.pos.z - B.z) * c.fwd.z > 2);
        if (crowd.length) {
          const m = new V3();
          crowd.forEach((e) => m.add(e.pos));
          m.divideScalar(crowd.length);
          dir.set(m.x - B.x, 0, m.z - B.z);
          d = dir.length(); dir.normalize();
        }
      }
      d = clamp(d, 0, 32);
      // don't land inside a building
      const hit = G.world.raycast(_a.copy(B).setY(B.y + 1), dir, d + 3);
      if (hit < d + 3) d = Math.max(0, hit - 3.5);
      c.to = B.clone().addScaledVector(dir, d);
      c.to.y = G.world.groundY(c.to.x, c.to.z, B.y);
      c.setYaw(Math.atan2(dir.x, dir.z));
      c.apex = 15;
      c.cracks = [];
      c.cracked = 0;
    },
    pose(u, P, c) {
      const B = c.base, T = c.to;
      if (u < 0.8) { P.pos.copy(B); return; }
      if (u >= 2.55) { P.pos.copy(T); return; }
      const h = ss(0.8, 2.42, u);
      let y;
      if (u < 1.9) { const k = lin(0.8, 1.9, u); y = c.apex * (1 - (1 - k) * (1 - k)); }
      else if (u < 2.3) y = c.apex + Math.sin(lin(1.9, 2.3, u) * Math.PI) * 0.4;
      else { const k = lin(2.3, 2.55, u); y = c.apex * (1 - k * k); }
      P.pos.lerpVectors(B, T, h);
      P.pos.y = lerp(B.y, T.y, h) + y;
    },
    beats: [
      [0.05, () => { G.audio.play('roarQuad'); G.audio.play('ultCharge'); G.fx.shake(0.3); }],
      [0.8, (P, c) => {
        G.audio.play('land'); G.audio.play('whoosh');
        G.fx.decal('crater', c.base.x, c.base.z, 4.5, 30, undefined, 1, { y: c.base.y });
        G.fx.dust(_a.copy(c.base).setY(c.base.y + 0.3), 26, 2.4);
        G.fx.ring(_a.copy(c.base).setY(c.base.y + 0.3), 0xffe0c0, 1, 9, 0.5, { intensity: 1.2 });
        G.fx.shake(0.7);
      }],
      [1.9, () => G.audio.play('sunHum')],
      [2.55, (P, c) => earthbreak(P, c)],
    ],
    tick(u, P, c, dt, skipped) {
      // the fissure tears outward from the impact a little at a time
      while (c.cracked < c.cracks.length && c.cracks[c.cracked].t <= u) {
        const k = c.cracks[c.cracked++];
        G.fx.decal('crater', k.p.x, k.p.z, k.size, 45, rand(0, 6.28), 1.5, { y: c.to.y });
        if (skipped) continue;
        G.fx.dust(k.p, 4, 0.9);
        G.fx.debris(k.p, 0x5a5048, 8, 9);
        G.enemies.aoe(_a.copy(k.p).setY(k.p.y + 1), 3.4, 60, { up: 15, knock: 5, stun: 1.5, noCharge: true });
        G.world.smash(k.p, 2);
        G.audio.play('punch', 0.06);
      }
      if (skipped) return;
      if (u > 0.8 && u < 2.55) {
        G.fx.emit('add', P.center(_a), { count: 1, color: 0xffd8b0, spread: 0.3, life: [0.15, 0.3], size: [0.25, 0.4], intensity: 1.4 });
        if (u > 2.3) G.fx.emit('norm', P.pos, { add: false, count: 2, color: 0xc8b8a0, spread: 0.5, vel: { x: 0, y: 12, z: 0 }, life: [0.2, 0.4], size: [0.4, 0.8], alpha: 0.5 });
      }
    },
    world: (u) => (u >= 2.55 && u < 3.35 ? 0.22 : 1),
    fx: (u) => (u >= 2.55 && u < 3.2 ? 0.45 : 1),
    grade(u) {
      const k = ss(1.85, 2.0, u) * (1 - ss(2.5, 2.6, u));
      return { desat: 0.25 * k, tint: [1, 0.97, 0.92], expo: 1, radial: 0.07 * (1 - lin(2.55, 2.9, u)) * (u >= 2.55 ? 1 : 0) };
    },
    cam(u, P, c) {
      const B = c.base, T = c.to, Y = c.yaw;
      if (u < 0.8) { const k = ss(0, 0.8, u); return { pos: around(B, Y, lerp(0.55, 0.35, k), lerp(8.2, 6.8, k), lerp(1.0, 0.8, k)), look: _b.copy(B).addScaledVector(UP, 2.4), fov: 52 }; }
      if (u < 1.9) return { pos: around(B, Y, 0.95, 5.5, 0.4), look: P.center(_b), fov: 50 };
      if (u < 2.3) return { pos: _a.copy(P.pos).addScaledVector(c.side, 9).addScaledVector(c.fwd, -4), look: P.center(_b), fov: 52 };
      if (u < 3.4) {
        const k = ss(2.3, 3.4, u), F = c.boss ? _c.copy(T).lerp(c.boss.pos, 0.4) : _c.copy(T);
        return { pos: around(F, Y, 2.0, lerp(15, 19, k), lerp(2, 3.5, k)), look: _b.copy(F).addScaledVector(UP, lerp(5.5, 4.5, k)), fov: 58 };
      }
      const k = ss(3.4, 4.7, u);
      return { pos: around(T, Y, lerp(0.55, 0.42, k), lerp(8.6, 7.6, k), lerp(0.9, 1.4, k)), look: _b.copy(T).addScaledVector(UP, 2.3), fov: 50 };
    },
  },

  // ================================================================ STOPWATCH
  velo: {
    name: 'STOPWATCH', tag: 'Ultimate · Time is a suggestion', len: 4.3, title: [3.0, 4.2],
    setup(c) {
      const B = c.base;
      // hit order: the chain the player saw (chainPlan: robot to robot while the next is within
      // AIM.hop), then back to where he started
      const left = (c.plan ? c.plan.chain : chainPlan(G.player).chain).filter((e) => !e.dead);
      c.targets = [];
      c.pts = [B.clone()];
      let at = B;
      while (left.length) {
        const t = left.shift();
        const d = _a.set(t.pos.x - at.x, 0, t.pos.z - at.z);
        const len = d.length() || 1;
        const p = t.pos.clone().addScaledVector(d.divideScalar(len), -(t.radius + 1.0));
        p.y = t.flying ? t.pos.y - 0.6 : G.world.groundY(p.x, p.z, t.pos.y + 1);
        c.targets.push(t); c.pts.push(p); at = p;
      }
      if (!c.targets.length) c.pts.push(B.clone().addScaledVector(c.fwd, 9).addScaledVector(c.side, 4), B.clone().addScaledVector(c.fwd, 9).addScaledVector(c.side, -4));
      c.pts.push(B.clone());
      c.legDur = 2.0 / (c.pts.length - 1);
      c.ghosts = [];
      c.center = new V3();
      c.pts.forEach((p) => c.center.add(p));
      c.center.divideScalar(c.pts.length).setY(B.y);
      c.radius = Math.max(12, ...c.pts.map((p) => flatDist(p, c.center))) + 7;
      // a strike beat on arrival at each robot
      c.beats = c.targets.map((t, i) => [0.8 + (i + 1) * c.legDur, () => {
        if (c.skipped) return;
        c.ghosts.push(ghost(G.player.model));
        const tc = G.enemies.center(t, new V3());
        G.fx.sparks(tc, 0x9ad0ff, 18, 7);
        G.fx.ring(tc, 0x5aa8ff, 0.3, t.radius + 1.2, 0.4, { vertical: true, lookAt: G.camera.position, intensity: 1.6 });
        G.audio.play('tie', 0.02);
      }]);
    },
    pose(u, P, c) {
      if (u < 0.8 || u >= 2.8) { P.pos.copy(c.base); P.facing = c.yaw; return; }
      const f = (u - 0.8) / c.legDur, i = Math.min(Math.floor(f), c.pts.length - 2), k = f - i;
      const a = c.pts[i], b = c.pts[i + 1];
      P.pos.lerpVectors(a, b, k * k * (3 - 2 * k));
      if (flatDist(a, b) > 0.1) P.facing = Math.atan2(b.x - a.x, b.z - a.z);
    },
    beats: [
      [0.0, () => G.audio.play('tick')],
      [0.3, () => G.audio.play('tick')],
      [0.55, () => G.audio.play('tick')],
      [0.8, () => { G.audio.play('timeStop'); G.hud.flash('#a8d4ff', 0.4, 0.3); }],
      [2.8, (P, c) => stopwatchResume(P, c)],
    ],
    tick(u, P, c, dt, skipped) {
      if (u > 0.8 && u < 2.8 && !skipped) {
        P.trail.push(P.center(_a), UP, 1.8); P.trail.update();
        P.trail2.push(P.model.emblemWorld(_a), UP, 2.2); P.trail2.update();
        G.fx.emit('add', P.center(_a), { count: 2, color: 0x3a8cff, spread: 0.2, life: [0.4, 0.6], size: [0.3, 0.5], intensity: 2.2 });
      } else { P.trail.fade(dt); P.trail.update(); P.trail2.fade(dt); P.trail2.update(); }
      ghostMat.opacity = 0.5 * (1 - lin(2.8, 3.5, u));
      if (u >= 3.5 && c.ghosts.length) { c.ghosts.forEach((g) => G.scene.remove(g)); c.ghosts.length = 0; }
    },
    st(u, st) { st.speed = u > 0.8 && u < 2.8 ? 40 : 0; },
    world: (u) => (u >= 0.8 && u < 2.8 ? 0 : 1),
    fx: (u) => (u >= 0.8 && u < 2.8 ? 0 : 1),
    grade(u) {
      const k = ss(0.75, 0.85, u) * (1 - ss(2.8, 3.15, u));
      const kick = (u >= 0.8 ? 1 - lin(0.8, 1.1, u) : 0) + (u >= 2.8 ? 1 - lin(2.8, 3.1, u) : 0);
      return { desat: 0.88 * k, tint: [1 - 0.18 * k, 1 - 0.04 * k, 1 + 0.25 * k], expo: 1, radial: 0.07 * kick };
    },
    cam(u, P, c) {
      const B = c.base, Y = c.yaw;
      if (u < 0.8) {
        const k = ss(0, 0.8, u);
        const head = _b.copy(B).addScaledVector(c.fwd, 0.35).addScaledVector(UP, 1.3);
        return { pos: _a.copy(head).addScaledVector(c.fwd, lerp(1.4, 1.0, k)).addScaledVector(c.side, lerp(0.45, 0.25, k)), look: head, fov: lerp(42, 34, k) };
      }
      if (u < 2.8) {
        const k = lin(0.8, 2.8, u);
        return { pos: around(c.center, Y, lerp(2.3, 1.5, k), c.radius, 4.5 + c.radius * 0.18), look: _b.copy(c.center).lerp(P.center(_c), 0.35).setY(B.y + 1.2), fov: 55 };
      }
      const k = ss(2.8, 4.3, u);
      return { pos: _a.copy(B).addScaledVector(c.fwd, -lerp(2.5, 3.3, k)).addScaledVector(c.side, 1.05).addScaledVector(UP, lerp(1.1, 1.5, k)),
        look: _b.copy(B).addScaledVector(UP, 1).lerp(_c.copy(c.center).addScaledVector(UP, 1.5), 0.75), fov: lerp(48, 58, k) };
    },
    cleanup(c) { c.ghosts.forEach((g) => G.scene.remove(g)); c.ghosts.length = 0; ghostMat.opacity = 0.5; },
  },

  // ================================================================ PRISM CATHEDRAL
  shard: {
    name: 'PRISM CATHEDRAL', tag: 'Ultimate · Every beam is mine', len: 5.0, title: [3.15, 4.75],
    setup(c) {
      const B = c.base;
      c.prismPos = prismAt(B);
      c.spires = [];
      c.stored = 0;
      c.beats = [];
      for (let i = 0; i < 6; i++) {
        const a = c.yaw + Math.PI / 6 + i * Math.PI / 3; // none straight in front of the camera
        c.beats.push([1.05 + i * 0.13, () => {
          const x = B.x + Math.sin(a) * 5.6, z = B.z + Math.cos(a) * 5.6;
          const s = G.crystals.pillar(x, z, { w: rand(1.3, 1.6), h: rand(7.5, 9.5), life: 14.5, hp: 1e9 });
          s.absorb = () => { c.stored = Math.min(c.stored + 1, 30); G.fx.emit('add', new V3(x, rand(1, s.h), z), { count: 6, color: 0x9affc0, spread: 2, life: [0.2, 0.4], size: [0.1, 0.2], intensity: 2.6 }); };
          c.spires.push(s);
          G.fx.dust(new V3(x, B.y + 0.3, z), 10, 1.6, 0x6d8a70);
          G.fx.emit('add', new V3(x, B.y + 2, z), { count: 24, color: 0x39ff7a, spread: 5, up: 6, life: [0.3, 0.7], size: [0.1, 0.25], intensity: 2.2 });
          G.audio.play('crystal', 0.02);
          G.fx.shake(0.25);
        }]);
      }
      prism();
    },
    pose(u, P, c) { P.pos.copy(c.base); },
    beats: [
      [0.02, () => { G.audio.play('ultCharge'); G.audio.play('crystal'); }],
      [0.95, (P, c) => {
        const g = _a.copy(c.base).setY(c.base.y + 0.25);
        G.fx.decal('crater', g.x, g.z, 5, 40, undefined, 1, { y: c.base.y });
        G.fx.ring(g, 0x39ff7a, 0.5, 12, 0.8, { intensity: 1.8 });
        G.fx.dust(g, 20, 2);
        G.crystals.spikes(c.base, 8, 2.4);
        G.fx.shake(0.7);
        G.audio.play('land'); G.audio.play('roarShard');
      }],
      [2.2, () => G.audio.play('prismRise')],
      [3.0, (P, c) => lattice(P, c, 175, 0.32, true)],
      [3.35, (P, c) => lattice(P, c, 30, 0.14, false)],
      [3.7, (P, c) => lattice(P, c, 30, 0.14, false)],
    ],
    props(u, P, c, dt, R = prism()) {
      const k = ss(2.2, 2.8, u);
      R.g.visible = k > 0.01;
      R.g.position.copy(c.prismPos).addScaledVector(UP, Math.sin(u * 2) * 0.15);
      R.g.scale.setScalar(2.2 * k);
      R.m.rotation.y += dt * (1 + 3 * k);
      R.halo.rotation.z += dt * 2;
      R.mat.emissiveIntensity = 1.2 + 2.5 * ss(2.6, 3.0, u) * (1 - ss(3.0, 4.0, u));
      R.light.position.copy(R.g.position);
      R.light.intensity = 120 * k;
    },
    hide(key) { const R = PRISMS.get(key); if (R) { R.g.visible = false; R.light.intensity = 0; } },
    tick(u, P, c, dt, skipped) {
      this.props(u, P, c, dt);
      if (skipped) return;
      const k = ss(2.2, 2.8, u);
      if (u > 2.2 && u < 3.0) {
        // the spires pour their light up into the prism
        for (const s of c.spires) G.fx.beam(_a.set(s.x, s.h * 0.92, s.z), c.prismPos, 0x7affb0, 0.06 + 0.1 * k, 0.06, 2.5);
        G.fx.beam(P.center(_a).addScaledVector(UP, 1), c.prismPos, 0x9affc0, 0.1 * k, 0.06, 3);
      }
    },
    world: () => 1,
    grade(u) {
      const k = ss(2.2, 3.0, u) * (1 - ss(3.2, 4.0, u));
      return { desat: 0.2 * k, tint: [1 - 0.12 * k, 1 + 0.06 * k, 1 - 0.02 * k], expo: 1, radial: 0.05 * (u >= 3.0 ? 1 - lin(3.0, 3.3, u) : 0) };
    },
    cam(u, P, c) {
      const B = c.base, Y = c.yaw;
      if (u < 0.95) { const k = ss(0, 0.95, u); return { pos: around(B, Y, lerp(0.42, 0.3, k), lerp(4.6, 4.0, k), lerp(0.9, 0.7, k)), look: _b.copy(B).addScaledVector(UP, lerp(1.5, 1.8, k)), fov: 50 }; }
      if (u < 2.2) { const k = ss(0.95, 2.2, u); return { pos: around(B, Y, lerp(0.85, 1.25, k), lerp(11, 14, k), lerp(0.8, 7, k)), look: _b.copy(B).addScaledVector(UP, 3.5), fov: 56 }; }
      if (u < 3.0) return { pos: around(B, Y, 0.4, 4.4, 0.5), look: c.prismPos, fov: 62 };
      if (u < 3.95) { const k = ss(3.0, 3.95, u); return { pos: around(B, Y, lerp(2.4, 2.75, k), lerp(25, 29, k), lerp(16, 18, k)), look: _b.copy(B).addScaledVector(UP, 2), fov: 52 }; }
      const k = ss(3.95, 5.0, u);
      return { pos: around(B, Y, lerp(0.62, 0.45, k), lerp(5.3, 4.7, k), lerp(1.0, 1.2, k)), look: _b.copy(B).addScaledVector(UP, 1.6), fov: 48 };
    },
    // the cathedral stays a while: the spires drink bullets and lasers and the prism refracts
    // that energy back at the nearest robots
    linger(c) {
      let t = 0, next = 0.6;
      return (dt) => {
        t += dt;
        const R = prism();
        const live = c.spires.filter((s) => G.crystals.list.includes(s));
        if (!live.length || t > 9.5) { R.g.visible = false; R.light.intensity = 0; return false; }
        const fade = 1 - lin(8.5, 9.5, t);
        R.g.visible = true;
        R.g.scale.setScalar(2.2 * fade);
        R.m.rotation.y += dt * 1.5; R.halo.rotation.z += dt * 2;
        R.light.intensity = 60 * fade;
        R.mat.emissiveIntensity = 1.2 + c.stored * 0.08;
        next -= dt;
        if (next <= 0) {
          next = 1.1;
          const ts = alive(AIM.prism, c.base).sort((a, b) => flatDist(a.pos, c.base) - flatDist(b.pos, c.base)).slice(0, 3);
          if (ts.length) {
            const bonus = Math.min(c.stored, 12) * 5;
            c.stored = Math.max(0, c.stored - 4);
            for (const e of ts) {
              const ec = G.enemies.center(e, new V3());
              G.fx.beam(c.prismPos, ec, 0x7affb0, 0.16, 0.35, 3.5);
              G.fx.sparks(ec, 0x9affc0, 10, 6);
              G.enemies.damage(e, 30 + bonus, { stun: 0.4, noCharge: true });
            }
            G.audio.play('reflect', 0.1);
          }
        }
        return true;
      };
    },
  },
};

// ------------------------------------------------------------------ payoffs
function supernova(P, c) {
  const g = c.base, E = G.enemies, W = G.world;
  const sc = P.center(new V3());
  G.audio.play('supernova');
  G.hud.flash('#fff1d6', 0.6, 0.45);
  G.fx.shake(1.6);
  G.fx.ring(_a.copy(g).setY(g.y + 0.3), 0xff8a30, 2, 34, 1.3, { intensity: 2 });
  G.fx.ring(_a.copy(g).setY(g.y + 0.6), 0xffd080, 1, 22, 0.9, { intensity: 1.4 });
  G.fx.ring(sc, 0xffd080, 1, 22, 0.9, { vertical: true, lookAt: G.camera.position, intensity: 1.4 });
  G.fx.explosion(sc, 1.8);
  G.fx.explosion(_a.copy(g).setY(g.y + 1), 1.4);
  G.fx.emit('add', sc, { count: 180, color: 0xff7a20, spread: 20, life: [0.5, 1.1], size: [0.5, 1.1], grow: 1.4, intensity: 2.2, colorVar: 0.5, drag: 1.6 });
  G.fx.emit('add', _a.copy(g).setY(g.y + 0.5), { count: 110, color: 0xffa040, spread: 22, vel: { x: 0, y: 3, z: 0 }, life: [0.7, 1.4], size: [0.5, 1.1], grow: 1.6, intensity: 2, colorVar: 0.5, drag: 1.2, flatJitter: true });
  G.fx.decal('scorch', g.x, g.z, 34, 50, undefined, 1, { y: g.y });
  G.fx.decal('glow', g.x, g.z, 16, 7, undefined, 1, { y: g.y });
  G.fx.light(sc, 0xff8a30, 240, 90, 1.1);
  // the blast itself
  E.aoe(_a.copy(g).setY(g.y + 1), AIM.nova, 240, { knock: 30, up: 14, burn: 6, noCharge: true });
  for (const e of E.list.slice()) {
    if (e.dead) continue;
    const d = flatDist(e.pos, g);
    if (e.type === 'soaker' && d < 45) E.damage(e, 999, { noCharge: true });
    else if (e.type === 'tidecaller' && d < 34) E.damage(e, 260, { burn: 6, noCharge: true });
  }
  // every drop of water nearby flashes to steam, every oil slick goes up in flames
  W.evaporate(g, 42);
  P.soak = 0;
  G.ult.holdRain(25);
  W.heatArea(g, 22, 1);
  for (const b of W.barriers) if (b.state === 'solid' && flatDist(b.pos, g) < 22) W.heatBarrier(b, 1);
  for (const car of W.cars) if (car.state === 'parked' && flatDist(car.pos, g) < 22) W.igniteCar(car);
  W.igniteTreesNear(g, 22);
  W.glassShatter(g, 40);
  W.blast(g, 40, 40);
}

function earthbreak(P, c) {
  const T = c.to, E = G.enemies, W = G.world;
  const g = _a.copy(T).setY(T.y + 0.3);
  G.audio.play('earthbreak'); G.audio.play('land');
  G.hud.flash('#fff4e0', 0.45, 0.35);
  G.fx.shake(1.6);
  G.fx.decal('crater', T.x, T.z, 13, 60, undefined, 1, { y: T.y });
  G.fx.ring(g, 0xffe0c0, 2, 30, 1.1, { intensity: 1.8 });
  G.fx.ring(g, 0xffffff, 1, 14, 0.5, { intensity: 1.5 });
  G.fx.dust(g, 18, 2);
  G.fx.debris(g, 0x5a5048, 60, 16);
  // the street splits: a long crack along the line of the leap, two shorter across it
  const perp = new V3(-c.fwd.z, 0, c.fwd.x);
  const lines = [[c.fwd, 8, 2.6, perp], [c.fwd.clone().negate(), 8, 2.6, perp], [perp, 4, 2.3, c.fwd], [perp.clone().negate(), 4, 2.3, c.fwd]];
  for (const [d, n, step, across] of lines) {
    for (let k = 1; k <= n; k++) {
      const p = T.clone().addScaledVector(d, k * step).addScaledVector(across, rand(-0.6, 0.6));
      p.y = T.y + 0.3;
      if (Math.abs(p.x) > 117 || Math.abs(p.z) > 117) break;
      c.cracks.push({ t: 2.55 + k * 0.055, p, size: 3.6 - k * 0.22 });
    }
  }
  c.cracks.sort((a, b) => a.t - b.t);
  E.aoe(_a.copy(T).setY(T.y + 1), AIM.slam, 170, { knock: 22, up: 18, stun: 2.5, noCharge: true });
  for (const e of E.list.slice()) {
    if (e.dead || !e.boss || e.rival != null || flatDist(e.pos, T) > AIM.topple) continue;
    E.damage(e, 420, { noCharge: true });
    if (e.dead) continue;
    e.topple = 6; e.stun = Math.max(e.stun, 6); e.act = null;
    G.hud.toast(`${e.bossName} TOPPLED!`, 2.4);
  }
  W.smash(T, 10, 2);
  W.glassShatter(T, 30);
  W.blast(T, 32, 36);
}

function stopwatchResume(P, c) {
  const E = G.enemies;
  G.audio.play('timeResume');
  G.hud.flash('#ffffff', 0.3, 0.3);
  G.fx.shake(0.9);
  P.trail.clear(); P.trail2.clear();
  c.targets.forEach((t, i) => {
    if (t.dead) return;
    const tc = E.center(t, new V3());
    const from = c.pts[i];
    const away = new V3(t.pos.x - from.x, 0, t.pos.z - from.z).normalize().multiplyScalar(10).setY(7);
    const dmg = t.rival != null ? 160 : t.boss ? 360 : t.flying || t.type === 'skitter' ? 999 : 160;
    G.fx.sparks(tc, 0xbfe4ff, 20, 10);
    G.fx.ring(tc, 0x8ac8ff, 0.4, t.radius + 2, 0.35, { vertical: true, lookAt: G.camera.position, intensity: 1.8 });
    E.damage(t, dmg, { knock: away, stun: 2.5, noCharge: true });
  });
  G.audio.play('punch'); G.audio.play('explode', 0);
}

function lattice(P, c, dmg, width, big) {
  const E = G.enemies, pp = c.prismPos;
  const ts = alive(AIM.prism, c.base);
  for (const e of ts) {
    const ec = E.center(e, new V3());
    G.fx.beam(pp, ec, 0x7affb0, width, big ? 1.1 : 0.4, 2.4);
    G.fx.sparks(ec, 0x9affc0, big ? 16 : 6, 8);
    if (big && ec.y < 1.5) G.fx.decal('scorch', ec.x, ec.z, 2, 20);
    const away = new V3(e.pos.x - c.base.x, 0, e.pos.z - c.base.z).normalize().multiplyScalar(big ? 6 : 2).setY(big ? 4 : 0);
    E.damage(e, dmg * (e.type === 'lancer' ? 2 : 1), { knock: away, stun: big ? 1.2 : 0.3, noCharge: true });
  }
  // the lattice: spire to spire round the ring, and spire up to the prism
  const sp = c.spires;
  for (let i = 0; i < sp.length; i++) {
    const a = _a.set(sp[i].x, sp[i].h * 0.92, sp[i].z), b = sp[(i + 1) % sp.length];
    G.fx.beam(a, _b.set(b.x, b.h * 0.92, b.z), 0x39ff7a, width * 0.6, big ? 1.1 : 0.4, 2);
    G.fx.beam(a, pp, 0x7affb0, width * 0.5, big ? 1.1 : 0.4, 2);
  }
  if (big) {
    G.audio.play('prismFire');
    G.hud.flash('#7affb0', 0.25, 0.3);
    G.fx.light(pp, 0x39ff7a, 110, 60, 0.8);
    G.fx.ring(_a.copy(c.base).setY(c.base.y + 0.3), 0x39ff7a, 1, 20, 0.9, { intensity: 1.8 });
    G.fx.shake(0.8);
  } else G.audio.play('reflect', 0.05);
}

// ------------------------------------------------------------------ manager
export class Ultimate {
  constructor() {
    this.charge = 0;     // 0..1, carried between forms
    this.active = false;
    this.rainHold = 0;
    this.lingers = [];
    this.worldScale = 1; this.fxScale = 1;
    this.aiming = null; this.plan = null; // (the form whose ultimate R is aiming, and what it will do)
    this.swing = this._swing = 0;         // (how far the shot swings round to see past a building)
    const $ = (id) => document.getElementById(id);
    this.el = { root: $('cine'), card: $('cineCard'), name: $('cineName'), tag: $('cineTag') };
    this.camPos = new V3(); this.look = new V3();
  }

  // at load, once every other light is in the scene: add the props' lights and compile the props'
  // shaders now, so no ultimate ever stalls on it (rt: the render target the scene is drawn into)
  warm(renderer, camera, rt) {
    const S = sun(), R = prism(), tmp = new THREE.Scene();
    S.g.visible = R.g.visible = true;
    tmp.add(S.g, R.g);
    const was = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    try { renderer.compile(tmp, camera, G.scene); } finally { renderer.setRenderTarget(was); }
    S.g.visible = R.g.visible = false;
    G.scene.add(S.g, R.g);
  }

  get ready() { return this.charge >= 1; }
  info(form) { return ULTS[form]; }

  // points: 100 fills the meter (scaled by difficulty). Only charges while transformed.
  gain(points) {
    const P = G.player;
    if (this.active || !P || P.form === 'boy' || !(points > 0)) return;
    const was = this.charge;
    this.charge = Math.min(1, this.charge + points / 100 * (G.diff?.ult ?? 1));
    if (was < 1 && this.charge >= 1) {
      G.audio.play('ultReady');
      G.hud.toast(`ULTIMATE READY: press R for ${ULTS[P.form].name}`, 2.4);
    }
  }

  holdRain(sec) {
    this.rainHold = sec;
    if (G.world.raining) { G.world.setRain(false); this.rainStopped = true; }
  }

  // from the player's update, while he can act: R aims (then R or LMB unleashes), RMB or Esc
  // calls it off. The clicks used here are taken out of Input so his moves don't see them too.
  input() {
    if (Input.hit('KeyR')) { if (this.aiming) this.confirm(); else this.tryStart(); return; }
    if (!this.aiming) return;
    if (Input.mousePressed[0]) { Input.mousePressed[0] = false; this.confirm(); }
    else if (Input.mousePressed[2] || Input.hit('Escape')) { Input.mousePressed[2] = false; Input.pressed.delete('Escape'); this.cancelAim('Ultimate held back'); }
  }

  tryStart() {
    const P = G.player;
    if (this.active || G.cine?.active) return;
    if (P.form === 'boy') { G.hud.toast(this.ready ? 'Transform first: ultimates are alien-only.' : `Ultimate ${Math.floor(this.charge * 100)}%: transform and fight to charge it.`, 1.6); return; }
    if (!this.ready) { G.audio.play('buzz'); G.hud.toast(`Ultimate charging: ${Math.floor(this.charge * 100)}%`, 1.2); return; }
    if (G.watch.state !== 'active') return;
    // aim it first: tick() draws what it will do until R / LMB (confirm) or RMB / Esc (cancelAim)
    if (P.leapAim) P.cancelLeap('');
    this.aiming = P.form;
    this.plan = null;
    G.audio.play('tick');
  }

  // false if no ultimate was being aimed
  cancelAim(msg = '') {
    if (!this.aiming) return false;
    this.aiming = null; this.plan = null;
    this.viz?.hide();
    G.hud.setUltAim(null);
    if (msg) { G.audio.play('whoosh', 0.15); G.hud.toast(msg, 1.2); }
    return true;
  }

  confirm() {
    const P = G.player, form = this.aiming, plan = this.plan;
    if (!plan) return; // (not drawn yet: the very frame R went down)
    if (form === 'velo' && !plan.chain.length) {
      G.audio.play('buzz');
      G.hud.toast(`STOPWATCH needs a robot within ${AIM.first} m to start the chain`, 1.6);
      return;
    }
    this.cancelAim();
    this.start(form, plan);
  }

  // while aiming: work out what it will do from here, and show it
  aimTick(dt) {
    const P = G.player, form = this.aiming;
    if (P.form !== form || P.dead || G.over || G.watch.state !== 'active' || !this.ready || G.cine?.active) { this.cancelAim(); return; }
    const plan = this.plan = PLANS[form](P);
    (this.viz || (this.viz = new AimViz())).draw(form, P, plan, dt);
    const n = plan.hits.length, col = '#' + COLORS[form].toString(16).padStart(6, '0');
    let info;
    if (form === 'velo') info = n ? `CHAIN ×${n} · hops up to ${AIM.hop} m between robots` : `No robot within ${AIM.first} m to start from`;
    else if (form === 'quad') info = (n ? `${n} in the blast` : 'No one in the blast') + ` · lands ${Math.round(plan.d)} m away` + (plan.bosses.length ? ` · TOPPLES ${plan.bosses[0].bossName || 'THE BOSS'}` : '');
    else info = n ? `${n} in range · ${form === 'shard' ? AIM.prism : AIM.nova} m` : `No one within ${form === 'shard' ? AIM.prism : AIM.nova} m`;
    G.hud.setUltAim(ULTS[form].name, info, col, !n);
  }

  start(form, plan = null) {
    const P = G.player;
    this.cancelAim();
    this.active = true;
    this.swing = this._swing = 0;
    this.form = form;
    this.s = ULTS[form];
    this.t = 0;
    this.skipped = false;
    this.charge = 0;
    // settle the alien: drop whatever he's doing, plant him on the ground facing where the
    // camera looks (so the hand-back lands behind him)
    P.dropHeld(true);
    if (P.vortex) P.endVortex();
    P.dash = null; P.raying = false; P.rayMesh.visible = false; P.prism = false; P.flying = false; P.wallRun = null; P.spinout = 0;
    P.cling = null; P.plunge = false; P.leaping = false; P.leapAim = false; P.skyhook = null; P.hideLeap();
    G.skycut?.finish();
    P.stopLoops();
    P.speed = 0; P.vel.set(0, 0, 0);
    P.pos.y = G.world.groundY(P.pos.x, P.pos.z, P.pos.y + 0.5);
    P.onGround = true;
    P.facing = P.moveYaw = G.camYaw;
    const H = FORMS[form].height;
    if (P.cgrab) P.cgEnd();
    const c = this.c = {
      base: P.pos.clone(), H, skipped: false, plan,
      setYaw(y) {
        this.yaw = y; P.facing = P.moveYaw = y; G.camYaw = y;
        this.fwd = new V3(Math.sin(y), 0, Math.cos(y));
        this.side = new V3(this.fwd.z, 0, -this.fwd.x); // to his left
      },
    };
    c.setYaw(P.facing);
    c.chest = c.base.clone().setY(c.base.y + H * 0.6);
    this.s.setup?.(c);
    this.beats = [...this.s.beats, ...(c.beats || [])].sort((a, b) => a[0] - b[0]);
    this.fired = 0;
    G.mp?.ultGo(this.s.name);
    this.el.name.textContent = this.s.name;
    this.el.tag.textContent = this.s.tag;
    this.el.card.classList.remove('show');
    this.el.root.classList.add('on', 'ult');
    G.hud.el.hud.classList.add('cine');
    G.hud.banner('', '', 0.01);
  }

  skip() {
    this.skipped = this.c.skipped = true;
    const P = G.player;
    while (this.fired < this.beats.length) this.beats[this.fired++][1](P, this.c);
    this.t = Math.max(this.t, this.s.len);
  }

  finish() {
    const P = G.player, s = this.s, c = this.c;
    this.active = false;
    P.st.ult = null;
    P.invuln = Math.max(P.invuln, 1.2);
    s.cleanup?.(c);
    if (s.linger) this.lingers.push(s.linger(c));
    this.worldScale = this.fxScale = 1;
    this.grade(null);
    this.el.root.classList.remove('on', 'ult');
    this.el.card.classList.remove('show');
    G.hud.el.hud.classList.remove('cine');
    P.moveYaw = P.facing;
  }

  grade(g) {
    const U = G.grade?.uniforms;
    if (!U) return;
    U.uDesat.value = g ? g.desat : 0;
    U.uTint.value.set(...(g ? g.tint : [1, 1, 1]));
    U.uExpo.value = g ? g.expo ?? 1 : 1;
    U.uRadial.value = g ? g.radial ?? 0 : 0;
  }

  update(rdt) {
    if (!this.active) return;
    const P = G.player, st = P.st, s = this.s, c = this.c;
    this.t += rdt; this.rdt = rdt;
    const u = this.t;
    if (u > 0.6 && !this.skipped && (Input.hit('Space') || Input.hit('Enter') || Input.mousePressed[0])) this.skip();

    s.pose(Math.min(this.t, s.len), P, c);
    while (this.fired < this.beats.length && u >= this.beats[this.fired][0]) this.beats[this.fired++][1](P, c);
    s.tick?.(u, P, c, rdt, this.skipped);

    // (in multiplayer the city is shared: time can't stop for everyone else, so it never slows)
    this.worldScale = this.skipped || G.mp ? 1 : s.world?.(u) ?? 1;
    this.fxScale = this.skipped || G.mp ? 1 : s.fx?.(u) ?? 1;
    this.grade(this.skipped ? null : s.grade?.(u));

    // the alien performs (poses in models.js read st.ult)
    P.invuln = Math.max(P.invuln, 0.5);
    st.t += rdt; st.speed = 0; st.air = false; st.flying = false; st.atk = null; st.holding = null; st.intro = null;
    st.ult = u; st.prism = false; st.charge = 0;
    s.st?.(u, st);
    if (this.form === 'cinder') { st.flare = 1; P.flare = 1; P.soak = 0; st.soak = 0; }
    const m = P.model;
    m.anim(st, rdt);
    m.root.position.copy(P.pos);
    m.root.rotation.y = P.facing;
    m.root.visible = true;
    const [lc, li] = FORMS[P.form].light;
    P.light.color.setHex(lc);
    P.light.intensity = li * (this.form === 'cinder' ? 1.6 : 1.3);
    P.center(P.light.position);

    const [t0, t1] = s.title;
    this.el.card.classList.toggle('show', u >= t0 && u < t1);
    if (u >= s.len + OUT_T) this.finish();
  }

  // overrides the gameplay camera (already placed this frame) with the ultimate's shot,
  // blending back to it at the end
  camera(cam) {
    if (!this.active) return;
    const P = G.player, s = this.s;
    _a.copy(cam.position); _q.copy(cam.quaternion);
    const gameFov = cam.fov;
    const gamePos = _a.clone();
    const u = Math.min(this.t, s.len);
    const shot = s.cam(u, P, this.c);
    this.camPos.copy(shot.pos); this.look.copy(shot.look);
    const w = ss(s.len, s.len + OUT_T, this.t);

    // A building between the lens and what it films: swing round what it films (and up a little)
    // to the nearest angle with a clear view, and keep to it while it stays clear, so the shot
    // doesn't hop about. (Only failing every angle does it fall back to closing in.)
    const want = this.swingFor(this.camPos, this.look);
    this.swing = damp(this.swing, want, 9, this.rdt || 1 / 60);
    if (Math.abs(this.swing) > 1e-3) this.orbit(this.camPos, this.look, this.swing);
    // keep the lens out of walls
    const d = _b.subVectors(this.camPos, this.look);
    const len = d.length();
    if (len > 1e-3) {
      d.divideScalar(len);
      const hit = G.world.raycast(this.look, d, len);
      if (hit < len) this.camPos.copy(this.look).addScaledVector(d, Math.max(1.2, hit - 0.4));
    }
    const gy = G.world.groundY(this.camPos.x, this.camPos.z, this.camPos.y);
    if (this.camPos.y < gy + 0.25) this.camPos.y = gy + 0.25;
    if (G.shake > 0) {
      const sk = G.shake * 0.3;
      this.camPos.x += (Math.random() - 0.5) * sk; this.camPos.y += (Math.random() - 0.5) * sk; this.camPos.z += (Math.random() - 0.5) * sk;
    }
    cam.position.copy(this.camPos);
    cam.lookAt(this.look);
    if (w > 0) {
      const e = w * w * (3 - 2 * w);
      _q2.copy(cam.quaternion);
      cam.position.lerp(gamePos, e);
      cam.quaternion.slerpQuaternions(_q2, _q, e);
    }
    cam.fov = lerp(shot.fov, gameFov, w * w);
    cam.updateProjectionMatrix();
  }

  // swing p round look by a (radians), rising up to 4 m the further it swings
  orbit(p, look, a) {
    const x = p.x - look.x, z = p.z - look.z, c = Math.cos(a), s = Math.sin(a);
    p.x = look.x + x * c + z * s; p.z = look.z - x * s + z * c;
    p.y += Math.min(Math.abs(a), 1.2) * 3.3;
    return p;
  }
  clearView(p, look) {
    const d = _c.subVectors(p, look), len = d.length();
    return len < 1e-3 || G.world.raycast(look, d.divideScalar(len), len) >= len - 0.2;
  }
  // the swing the shot needs: none if it's clear as it is, else the last one if that's still
  // clear, else the smallest one (either way round, 15° steps) that is
  swingFor(pos, look) {
    const p = new V3();
    if (this.clearView(pos, look)) return (this._swing = 0);
    if (this._swing && this.clearView(this.orbit(p.copy(pos), look, this._swing), look)) return this._swing;
    for (let i = 1; i <= 12; i++) {
      for (const a of [i * 0.26, -i * 0.26]) if (this.clearView(this.orbit(p.copy(pos), look, a), look)) return (this._swing = a);
    }
    return (this._swing = 0);
  }

  // multiplayer: another player's ultimate, seen from here. Its blows and effects arrive like any
  // other move's; this draws the props only the ultimate has (Supernova's sun, the cathedral's prism)
  spectate(R, dt) {
    const u = R.st?.ult, s = u != null ? ULTS[R.form] : null;
    if (R.ultC && R.ultC.s !== s) { R.ultC.s.hide(R.id); R.ultC = null; }
    if (!s?.props) return;
    if (!R.ultC) R.ultC = { s, base: R.np.clone(), prismPos: prismAt(R.np) };
    s.props(u, R, R.ultC, dt, R.form === 'cinder' ? sun(R.id) : prism(R.id));
  }
  unspectate(R) { if (R.ultC) { R.ultC.s.hide(R.id); R.ultC = null; } }

  // every frame of gameplay: lingering effects, the rain hold, and the HUD meter
  tick(dt) {
    if (this.aiming) this.aimTick(dt);
    for (let i = this.lingers.length - 1; i >= 0; i--) if (!this.lingers[i](dt)) this.lingers.splice(i, 1);
    if (this.rainHold > 0) {
      this.rainHold -= dt;
      if (this.rainHold <= 0 && G.enemies.waves.raining && !G.world.raining) { G.world.setRain(true); G.hud.toast('The storm rolls back in…', 1.6); }
    }
    const P = G.player, f = P.form;
    G.hud.setUlt(this.charge, f === 'boy' ? 'ULTIMATE' : ULTS[f].name, f !== 'boy');
  }
}
