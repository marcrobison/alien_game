import * as THREE from 'three';
import { G } from './state.js';
import { Input } from './input.js';
import { BUILDERS } from './models.js';
import { Ribbon } from './effects.js';
import { V3, clamp, lerp, rand, damp, approach, turnToward, wrapAngle, dirFromYaw, yawFromDir, pointSegDist } from './util.js';
import { POND } from './world.js';
import { CYC, cycSlot, cycHoldAt, Funnel } from './cyclone.js';

// Velocirazor's Wall Flip: its reach (m), the climb (m up the wall) it takes before it's on, the
// damage of the dive, and how near (m) the spot he dives at they must still be for it to land
const FLIP = { range: 26, climb: 1.5, dmg: 75, hit: 2.4 };

export const FORMS = {
  boy:   { name: 'Kid',         color: '#e0712a', maxHp: 100, speed: 6.5, sprint: 10, accel: 40, decel: 40, turn: 14, jump: 9, radius: 0.4, height: 1.5, cam: [5.2, 1.5], light: [0x000000, 0] },
  cinder:{ name: 'Cinderskull', color: '#ff8a2a', maxHp: 280, speed: 10, accel: 40, decel: 40, turn: 14, jump: 10, radius: 0.55, height: 2.15, cam: [7, 2.1], light: [0xff7a20, 6] },
  quad:  { name: 'Quadbrute',   color: '#ff5a4a', maxHp: 440, speed: 8.5, accel: 6.5, decel: 12, turn: 2.4, jump: 12, radius: 1.15, height: 3.6, cam: [10.5, 3.4], light: [0x000000, 0] },
  velo:  { name: 'Velocirazor', color: '#5aa8ff', maxHp: 210, speed: 42, accel: 22, decel: 30, turn: 7, jump: 12, radius: 0.5, height: 1.6, cam: [6.5, 1.7], light: [0x3a8cff, 2] },
  shard: { name: 'Shardjaw',    color: '#4dff9a', maxHp: 380, speed: 7.5, accel: 30, decel: 30, turn: 10, jump: 8.5, radius: 0.62, height: 2.3, cam: [7.5, 2.3], light: [0x39ff7a, 4] },
};

const ABILITIES = {
  boy: [{ key: 'LMB', name: 'Punch', id: 'punch' }, { key: 'SHIFT', name: 'Sprint', id: 'sprint' }, { key: 'Q', name: 'Pop the dial', id: 'dial' }],
  cinder: [{ key: 'LMB', name: 'Fireball', id: 'fire' }, { key: 'RMB', name: 'Heat Ray', id: 'ray' }, { key: 'E', name: 'Sky Carry (grab / drop)', id: 'carry' }, { key: 'F', name: 'Flare Burst', id: 'flare' }, { key: 'SPACE (hold)', name: 'Flame-jet Flight', id: 'fly' }, { key: 'SHIFT', name: 'Hellfire Tackle', id: 'tackle' }, { key: 'T', name: 'Tap Emblem', id: 'tap' }],
  quad: [{ key: 'LMB', name: 'Four-Fist Combo', id: 'punch' }, { key: 'RMB', name: 'Thunderclap', id: 'clap' }, { key: 'E', name: 'Grab / Throw', id: 'grab' }, { key: 'SPACE (hold)', name: 'Charged Leap', id: 'leap' }, { key: 'WASD (on a wall)', name: 'Climb', id: 'climb' }, { key: 'LEAP INTO', name: 'Skyhook', id: 'skyhook' }, { key: 'SHIFT (air)', name: 'Plunge', id: 'plunge' }, { key: 'T', name: 'Tap Emblem', id: 'tap' }],
  velo: [{ key: 'LMB', name: 'Blitz Strike', id: 'strike' }, { key: 'RMB (hold)', name: 'Cyclone Lift', id: 'cyclone' }, { key: 'E', name: 'Tie-Up', id: 'tie' }, { key: 'F (on a wall)', name: 'Wall Flip', id: 'flip' }, { key: 'RUN', name: 'Wall-run / Water-run', id: 'run' }, { key: 'T', name: 'Tap Emblem', id: 'tap' }],
  shard: [{ key: 'LMB', name: 'Shard Volley', id: 'shard' }, { key: 'RMB', name: 'Crystal Wall', id: 'wall' }, { key: 'E', name: 'Crystal Cage', id: 'cage' }, { key: 'F', name: 'Crystal Hammer', id: 'hammer' }, { key: 'SHIFT (hold)', name: 'Prism Stance', id: 'prism' }, { key: 'C (hold)', name: 'Spire Launch', id: 'spire' }, { key: 'V / WHEEL', name: 'Gun / Sword Mode', id: 'mode' }, { key: 'T', name: 'Tap Emblem', id: 'tap' }],
};
// Shardjaw in sword mode: LMB swings the gem sword instead of firing shards
const SWORD_ABILITIES = ABILITIES.shard.map((a) => a.id === 'shard' ? { key: 'LMB', name: 'Gem Sword Combo', id: 'sword' } : a);
const CDMAX = { sword: 0.4, skyhook: 4, fire: 0.3, flare: 7, punch: 0.36, clap: 5, grab: 0.4, strike: 0.45, tie: 4, cyclone: 9, flip: 7, shard: 0.42, wall: 4, cage: 6, hammer: 2.2, spire: 9, tackle: 10, carry: 3 };

const GRAV = 30;
// Basic-attack chains: attack again within CHAIN_GAP seconds of the last one to advance the
// chain; its last step is the form's finisher. CHAIN[form] = [steps, finisher name].
const CHAIN_GAP = 0.9;
const CHAIN = { boy: [3, 'UPPERCUT'], cinder: [4, 'METEOR'], quad: [4, 'QUAD SLAM'], velo: [3, 'RAZOR FLURRY'], shard: [3, 'SHARD STORM'], sword: [3, 'GEM CLEAVER'], pound: [4, 'PILEDRIVER'], swing: [3, 'TIMBER!'] };
const _v = new V3(), _v2 = new V3(), _v3 = new V3(), UP = new V3(0, 1, 0);
const ss01 = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
// distance from p to a building's footprint, on the ground plane (0 inside it)
const rectGap = (b, p) => Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minZ - p.z, 0, p.z - b.maxZ));
// Quadbrute's charged leap: launch speed (m/s) from a tap up to a full charge, and seconds to
// charge fully. A full charge goes about 19 m straight up or 38 m along the street.
// out: off a wall with nothing under the crosshair, he leaps the way he looks (along the wall too),
// unless he looks this far into it (a bound straight up the face). slam: the slowest a leap can
// come in at and still slam.
const LEAP = { vMin: 14, vMax: 34, charge: 0.9, out: -0.3, slam: 6 };
// his landing slam for an impact speed v (m/s): a leap off the street (~20) is the baseline; a
// little hop hits half as hard, a long fall up to 3.2x harder and about 1.5x wider. Damage falls
// off to half at the edge (Enemies.aoe).
export function quadSlam(v, big = true) {
  const k = clamp(v / 20, 0.5, 3.2), s = 0.75 + 0.25 * k;
  return { k, s, r: (big ? 7 : 4) * s, dmg: (big ? 45 : 15) * k };
}
// the splash-zone marker: bright middle (full damage) fading toward a bright rim (half damage)
function splashTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,0.6)');
  g.addColorStop(0.86, 'rgba(255,255,255,0.14)');
  g.addColorStop(0.92, 'rgba(255,255,255,0.85)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const ARC_N = 100; // points in the leap preview's arc (0.05 s apart)
// where hauling himself over a roof's edge puts him: just past the edge, on the roof (p is moved)
function mantleSpot(b, nx, nz, p) {
  if (nx) {
    p.x = (nx > 0 ? b.maxX : b.minX) - nx * Math.min(0.9, (b.maxX - b.minX) / 2);
    p.z = clamp(p.z, b.minZ + 0.3, b.maxZ - 0.3);
  } else {
    p.z = (nz > 0 ? b.maxZ : b.minZ) - nz * Math.min(0.9, (b.maxZ - b.minZ) / 2);
    p.x = clamp(p.x, b.minX + 0.3, b.maxX - 0.3);
  }
  p.y = b.h;
  return p;
}
// Quadbrute on a wall: climbing speeds (m/s), and how far below the roof his feet hang when his
// hands are on the edge (as a share of his height)
const CLIMB = { up: 4.5, down: 7, side: 3.8 }, HANG = 0.8;
// Skyhook: how far past his body (m) his arms catch something in the air
const SKYHOOK_REACH = 1.6;
const HOOK_COL = new THREE.Color(1.6, 1.15, 0.35); // (the leap preview, on course to catch something)

// Skyhook poses, shared with mp.js (another player's Quadbrute, a rival in his fists).
// A Quadbrute mid-flip or mid-spin: his model turned about his middle, not his feet (pitch: the
// flip; yaw: his facing plus the spin).
const _sq = new THREE.Quaternion(), _se = new THREE.Euler(), _sv = new V3();
const Z90 = new THREE.Quaternion().setFromAxisAngle(new V3(0, 0, 1), Math.PI / 2);
export function skyPose(m, pos, H, pitch, yaw, roll = 0) {
  m.root.rotation.set(pitch, yaw, roll, 'YXZ');
  const hc = H * 0.5;
  m.root.position.set(pos.x, pos.y + hc, pos.z).sub(_sv.set(0, hc, 0).applyEuler(m.root.rotation));
}
// Where a rival he's carrying goes: laid across his shoulders above his head, turning through the
// flip with him. pos/H/pitch/yaw: the Quadbrute's; h: the rival's height. Fills out (make one with
// carrySlot()): c the rival's middle, p his feet spot (so his center() gives c), root and q his
// model's position and rotation.
export const carrySlot = () => ({ c: new V3(), p: new V3(), root: new V3(), q: new THREE.Quaternion() });
export function carryPose(pos, H, pitch, yaw, h, out, roll = 0) {
  _sq.setFromEuler(_se.set(pitch, yaw, roll, 'YXZ'));
  const hc = H * 0.5;
  out.c.set(0, H + 0.45 - hc, 0.15).applyQuaternion(_sq);
  out.c.x += pos.x; out.c.y += pos.y + hc; out.c.z += pos.z;
  out.q.copy(_sq).multiply(Z90); // (on his side, head out over one shoulder)
  out.root.copy(out.c).sub(_sv.set(0, h * 0.5, 0).applyQuaternion(out.q));
  out.p.copy(out.c); out.p.y -= h * 0.55;
  return out;
}
const CARRY = carrySlot();
// Cyclone Lift: a rival held in the funnel (h: cycHoldAt's) as a carry slot (carrySlot()), for
// Remote.carried. H: his height; yaw: his facing when caught.
function cycCarry(h, H, yaw, out) { // (h: cycHoldAt's)
  _sq.setFromEuler(_se.set(h.pitch, yaw + h.spin, h.roll, 'YXZ'));
  const hc = H * 0.5;
  out.q.copy(_sq);
  out.p.copy(h.p);
  out.root.set(h.p.x, h.p.y + hc, h.p.z).sub(_sv.set(0, hc, 0).applyQuaternion(_sq));
  out.c.set(h.p.x, h.p.y + H * 0.55, h.p.z);
  return out;
}
// The Skyhook's flair on the way down: turns of [pitch (flip), yaw (spin), roll (cartwheel)].
// Carrying momentum he flips with it (a front flip, or one with a full twist); dropping straight
// down, an airplane spin or a barrel roll. G.skyMove forces one (testing).
const TAU = Math.PI * 2;
export const SKY_MOVES = { flip: [1, 0, 0], corkscrew: [1, 1, 0], spin: [0, 2, 0], barrel: [0, 0, 1] };
// Slammed flat on his back in the crater (a: 0 standing .. 1 flat), turned about his feet.
export function layPose(m, pos, yaw, a) {
  m.root.rotation.set(-a * Math.PI / 2, yaw, 0, 'YXZ');
  m.root.position.set(pos.x, pos.y + a * 0.3, pos.z);
}
const DAZE = 1.3; // (seconds flat on his back after a Skyhook slam)
// Cyclone Lift, on whichever machine owns the robot: the ones held in a funnel (robot → { c, by
// (the guest who lifts it, null: this player), k, off, from, yaw, last }) and the ones flung and
// not down yet (robot → { peak, t, by }). See Player.cycTick.
const LIFTS = new Map(), FALLS = new Map();
const HOLD = cycSlot();

// Shardjaw's Spire Launch: a spike out of the street under a target (a robot on the ground or a
// rival) throws it up at vy (about 12 m up); at the top a ring of shards fires in on it; then the
// fall. range: how far off he can raise one. hang: seconds held at the top (robots: in single
// player the cutscene's slow motion does the hanging; co-op and rivals hang long enough for a
// Quadbrute to Skyhook them). perM/max: a rival's fall damage (Player.throwUp).
const SPIRE = { range: 32, vy: 27, h: 13, spike: 15, ring: 8, ringR: 5.5, ringV: 26, shard: 6, slam: 40,
  hangSolo: 0.25, hangCoop: 1.3, hangRival: 1.4, perM: 3, max: 45 };
// what the cutscene is framed on: the robot or rival he threw up (see SkyhookCut o.subject)
function spireSubject(e, facing) {
  return { pos: e.pos, facing, get radius() { return e.radius; }, get height() { return e.height || 1.6; },
    center: (out = new V3()) => G.enemies.center(e, out) };
}

// Cinderskull's grabs (Player.cgStart). CG: each one's number in st.cg (sent on, so his victim's
// machine knows which it's caught in). SKYC: Sky Carry's reach (m), climb speed while carrying,
// fall damage per metre dropped, and what each blow from what he carries does to him (hp; no time
// limit: he holds on as long as he can take it). TACKLE: speed, range, reach.
const CG = { tackle: 1, carry: 2 };
const SKYC = { reach: 3.2, rise: 6.5, perM: 3, chip: 3, hit: 4 };
// toss: how far ahead (m) a wall makes him let go; glide: how fast (m/s) it flies on alone
const TACKLE = { reach: 3.4, speed: 42, range: 75, dmg: 120, dmgR: 80, toss: 9, glide: 26 };
const _ce = new THREE.Euler(), _cs = new V3(), _cv = new V3(), _cv2 = new V3(), _cv3 = new V3();

// A held tree sits in Quadbrute's two left fists: the trunk runs from the lower-left fist up
// through the upper-left one, so wherever the animation puts his hands (resting over the
// shoulder, winding up, slamming down) the tree goes with them. Used for other players'
// Quadbrutes in multiplayer too, hence a plain function of his model and position.
export function gripTree(m, pos, t) {
  const g = t.group;
  m.root.updateMatrixWorld(true);
  const hi = m.fistWorld(0, _v), lo = m.fistWorld(2, _v2);
  // the trunk rests against the fists on the side away from his body, rather than running
  // through their middles (it's thicker than his fist and would swallow it)
  const out = _v3.subVectors(lo, pos).setY(0);
  const axis = hi.sub(lo).normalize();
  out.addScaledVector(axis, -out.dot(axis)).normalize();
  g.quaternion.setFromUnitVectors(UP, axis);
  g.position.copy(lo).addScaledVector(axis, -0.5).addScaledVector(out, 0.2); // a stub of trunk below the lower fist
}

// ======================================================================== crystal structures
export class Crystals {
  constructor(scene) {
    this.scene = scene;
    this.list = [];
    this.geo = new THREE.OctahedronGeometry(1, 0);
    this.mat = new THREE.MeshPhysicalMaterial({ color: 0x8affb8, emissive: 0x0b6a32, emissiveIntensity: 0.6, roughness: 0.06, metalness: 0,
      transmission: 0.9, thickness: 1.6, ior: 1.58, attenuationColor: new THREE.Color(0x0f8a3e), attenuationDistance: 1.1,
      specularIntensity: 1, clearcoat: 1, clearcoatRoughness: 0.02, flatShading: true, envMap: G.envMap, envMapIntensity: 1.8 });
  }
  // y: what it grows from (a roof; non-solid ones only, the solid ones' tests assume the street)
  pillar(x, z, { w = 0.9, h = 3.4, life = 14, hp = 70, solid = true, tilt = null, delay = 0, cage = null, y = 0 } = {}) {
    const m = new THREE.Mesh(this.geo, this.mat);
    m.position.set(x, y, z);
    m.rotation.y = rand(0, 6.28);
    if (tilt) { m.rotation.x = tilt.x; m.rotation.z = tilt.z; }
    m.scale.set(w, 0.001, w);
    m.castShadow = true;
    this.scene.add(m);
    const c = { mesh: m, x, z, r: w * 0.95, h, w, hp, life, grow: -delay, solid, kind: 'crystal', cage, baseY: y };
    this.list.push(c);
    return c;
  }
  wall(center, perp) {
    for (let k = -2; k <= 2; k++) {
      const x = center.x + perp.x * k * 1.7, z = center.z + perp.z * k * 1.7;
      this.pillar(x, z, { w: rand(0.85, 1.1), h: rand(3, 4.2), delay: Math.abs(k) * 0.05 });
      G.fx.dust(new V3(x, 0.2, z), 4, 0.8, 0x6d8a70);
    }
    G.fx.emit('add', center.clone().setY(1), { count: 30, color: 0x39ff7a, spread: 5, life: [0.3, 0.6], size: [0.1, 0.2], intensity: 2 });
  }
  cage(e) {
    const pieces = [];
    const n = e.boss ? 8 : 6, rr = e.radius + 0.6;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const x = e.pos.x + Math.cos(a) * rr, z = e.pos.z + Math.sin(a) * rr;
      const p = this.pillar(x, z, { w: 0.5, h: e.height + 1.2, life: e.boss ? 2.5 : 7, hp: 999, solid: false, tilt: { x: Math.sin(a) * 0.3, z: -Math.cos(a) * 0.3 }, delay: k * 0.03 });
      p.mesh.position.y = e.pos.y;
      p.baseY = e.pos.y;
      pieces.push(p);
    }
    const cage = { pieces, enemy: e, life: e.boss ? 2.5 : 7 };
    e.caged = cage;
    pieces.forEach((p) => (p.cage = cage));
    G.audio.play('crystal');
  }
  spikes(center, n = 7, radius = 2.2) {
    for (let k = 0; k < n; k++) {
      const a = rand(0, 6.28), r = rand(0.3, radius);
      this.pillar(center.x + Math.cos(a) * r, center.z + Math.sin(a) * r, { w: rand(0.3, 0.55), h: rand(1, 2.2), life: 1.3, solid: false, hp: 999, tilt: { x: rand(-0.4, 0.4), z: rand(-0.4, 0.4) } });
    }
  }
  // Spire Launch: a giant spike erupting out of the ground at p, a crown of smaller ones round its
  // foot, and a crack racing to it from `from` (not recorded itself: each pillar is, for replay)
  spire(p, from, h = SPIRE.h) {
    const dx = p.x - from.x, dz = p.z - from.z, n = Math.min(14, Math.floor(Math.hypot(dx, dz) / 2));
    for (let k = 1; k < n; k++) {
      const u = k / n, x = from.x + dx * u, z = from.z + dz * u;
      this.pillar(x, z, { w: rand(0.22, 0.38), h: rand(0.6, 1.4), life: 0.9 + u * 0.4, hp: 999, solid: false, delay: u * 0.12,
        y: G.world.groundY(x, z, Math.max(from.y, p.y) + 1), tilt: { x: rand(-0.35, 0.35), z: rand(-0.35, 0.35) } });
    }
    this.pillar(p.x, p.z, { w: 1.5, h, life: 2.6, hp: 999, solid: false, y: p.y, tilt: { x: rand(-0.06, 0.06), z: rand(-0.06, 0.06) } });
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2 + rand(-0.3, 0.3), r = rand(1.4, 2.4);
      this.pillar(p.x + Math.cos(a) * r, p.z + Math.sin(a) * r, { w: rand(0.4, 0.65), h: rand(1.6, 3.2), life: 2.2, hp: 999, solid: false, y: p.y,
        delay: rand(0, 0.08), tilt: { x: Math.sin(a) * 0.45, z: -Math.cos(a) * 0.45 } });
    }
  }
  colliders() { return this.list.filter((c) => c.solid && c.grow > 0.3 && c.hp > 0); }
  // projectile / ring test
  hit(p, rad = 0.2) {
    for (const c of this.list) {
      if (!c.solid || c.hp <= 0 || c.grow < 0.2) continue;
      if (p.y < c.h && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < (c.r + rad) ** 2) return c;
    }
    return null;
  }
  damage(c, amt) {
    if (c.absorb) { c.absorb(amt); return; } // Prism Cathedral spires drink hits instead of cracking
    c.hp -= amt;
    G.fx.emit('add', new V3(c.x, rand(0.5, c.h), c.z), { count: 6, color: 0x7dffb0, spread: 4, life: [0.2, 0.4], size: [0.08, 0.16], intensity: 2 });
    if (c.hp <= 0) this.shatter(c);
  }
  shatter(c) {
    c.hp = 0; c.life = 0;
    G.fx.emit('norm', new V3(c.x, c.h * 0.5, c.z), { add: false, count: 18, color: 0x3fe08a, spread: 6, up: 4, life: [0.5, 1], size: [0.15, 0.3], grav: -20, drag: 0.5 });
    G.audio.play('shatter');
  }
  update(dt) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const c = this.list[i];
      c.grow += dt * 3;
      c.life -= dt;
      if (c.cage && c.cage.enemy.dead) c.life = Math.min(c.life, 0);
      const g = clamp(c.grow, 0, 1);
      const shrink = c.life < 0.4 ? Math.max(c.life / 0.4, 0) : 1;
      const e = 1 - Math.pow(1 - g, 3);
      c.mesh.scale.set(c.w * shrink, (c.h / 2) * e * shrink + 0.001, c.w * shrink);
      c.mesh.position.y = (c.baseY || 0) + (c.h / 2) * e * shrink * 0.85;
      if (c.life <= 0) {
        if (c.hp > 0 && c.solid) G.fx.emit('add', new V3(c.x, 1, c.z), { count: 6, color: 0x39ff7a, spread: 2, life: [0.2, 0.5], size: [0.1, 0.2] });
        this.scene.remove(c.mesh);
        this.list.splice(i, 1);
        if (c.cage && c.cage.enemy.caged === c.cage && c.cage.pieces.every((p) => !this.list.includes(p))) c.cage.enemy.caged = null;
      }
    }
  }
}

// ======================================================================== player
export class Player {
  constructor(scene) {
    this.models = {};
    for (const k in BUILDERS) {
      const m = BUILDERS[k]();
      m.root.visible = k === 'boy';
      m.root.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
      scene.add(m.root);
      this.models[k] = m;
    }
    this.pos = new V3(0, 0, 22);
    this.vel = new V3();
    this.knockV = new V3(); // multiplayer: shoves from other players' blows (versus)
    this.down = false;      // multiplayer: knocked out, waiting to respawn
    this.form = 'boy';
    this.moveYaw = Math.PI; this.facing = Math.PI; this.speed = 0;
    this.hp = 100; this.maxHp = 100; this.boyHp = 100;
    this.cd = {};
    this.onGround = true;
    this.invuln = 0; this.lastHurt = 99;
    this.st = { t: 0, speed: 0, air: false, atk: null, atkT: 0, flare: 0.2, watchPose: 0, dialUp: 0, slam: 0 };
    this.atkTime = 0; this.atkDur = 1;
    this.light = new THREE.PointLight(0xff7a20, 0, 11, 2);
    scene.add(this.light);
    this.trail = new Ribbon(0x2f7dff, 30, 0.55);
    this.trail2 = new Ribbon(0x39ff7a, 22, 0.1);
    this.rayMesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 10, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.4, 0.3), transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.rayMesh.visible = false;
    scene.add(this.rayMesh);
    // Quadbrute's leap preview: the arc he'll fly and a ring where he'll come down (only he sees it)
    this.arc = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(ARC_N * 3), 3)),
      new THREE.LineDashedMaterial({ color: new THREE.Color(1.6, 0.9, 0.5), dashSize: 0.7, gapSize: 0.45, transparent: true, opacity: 0.9, depthTest: false }));
    this.arc.frustumCulled = false; this.arc.renderOrder = 9; this.arc.visible = false;
    this.arcRing = new THREE.Mesh(new THREE.RingGeometry(0.75, 1, 40),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 0.9, 0.4), transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthTest: false, depthWrite: false }));
    this.arcRing.renderOrder = 9; this.arcRing.visible = false;
    this.splash = new THREE.Mesh(new THREE.CircleGeometry(1, 48),
      new THREE.MeshBasicMaterial({ map: splashTexture(), color: new THREE.Color(1.6, 0.55, 0.25), transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4 }));
    this.splash.renderOrder = 8; this.splash.visible = false;
    scene.add(this.arc, this.arcRing, this.splash);
    this.resetFormState();
    this.aim = { point: new V3(), dir: new V3(0, 0, -1), target: null, origin: new V3() };
  }

  formName(k) { return FORMS[k].name; }
  get F() { return FORMS[this.form]; }
  get radius() { return this.F.radius; }
  get height() { return this.F.height; }
  get model() { return this.models[this.form]; }
  center(out = new V3()) { return out.copy(this.pos).setY(this.pos.y + this.height * 0.55); }
  isFast() { return this.form === 'velo' && this.speed > 18; }

  resetFormState() {
    this.soak = 0; this.cracks = 0; this.crestBroken = 0; this.prism = false;
    this.held = null; this.spinout = 0; this.wallRun = null; this.stillT = 0; this.leaping = false;
    this.vortex = null; this.dash = null; this.charging = 0; this.raying = false; this.clapT = -1; this.hammerT = -1;
    this.chainI = 0; this.chainT = -9; this.smashT = -1; this.swingT = -1; this.swingFin = false; this.rayHitT = 0; this.vortexHitT = 0;
    this.flying = false; this.combo = 0; this.throwHand = 0; this.heatTick = 0; this.meltDecal = null; this.stepTick = 0; this.skidT = 0;
    this.cling = null; this.clingCd = 0; this.plunge = false; this.leapAim = false; this.leapCharge = 0;
    this.skyhook = null; this.leapExact = false;
    if (this.spireAim) G.hud?.setHook(null);
    this.spire = null; this.spireAim = false;
    this.sword = false; this.swordHit = null; this.st.sword = 0;
    this.cyclone = null; this.st.cyK = 0; this.wallFlip = null; this.flipCut = null;
    if (this.cgrab) this.cgEnd();
    if (this.arc) this.hideLeap();
    this.st.atk = null; this.st.holding = null; this.st.soak = 0; this.st.cracks = 0; this.st.crestBroken = 0; this.st.prism = false;
    this.st.cling = 0; this.st.plunge = 0;
    this.rayMesh && (this.rayMesh.visible = false);
    this.stopLoops();
  }
  stopLoops() {
    if (this.jet) { this.jet.stop(); this.jet = null; }
    if (this.wind) { this.wind.stop(); this.wind = null; }
    if (this.rayLoop) { this.rayLoop.stop(); this.rayLoop = null; }
  }

  // ------------------------------------------------------------------ transform / revert
  // cinematic: the transformation cutscene shows the form's name itself, so skip the banner
  transform(key, o) { return G.mp ? G.mp.as(null, () => this.doTransform(key, o)) : this.doTransform(key, o); }
  revert(reason) { return G.mp ? G.mp.as(null, () => this.doRevert(reason)) : this.doRevert(reason); }
  doTransform(key, { cinematic = false } = {}) {
    const old = this.models[this.form];
    if (this.form === 'boy') this.boyHp = this.hp;
    old.root.visible = false;
    this.trail.clear(); this.trail2.clear();
    this.resetFormState();
    this.form = key;
    const m = this.models[key];
    m.root.visible = true;
    this.hp = this.maxHp = FORMS[key].maxHp;
    this.invuln = 1.0;
    this.speed = Math.min(this.speed, FORMS[key].speed);
    const c = this.center();
    // the cutscene camera is close, so its burst is smaller and quicker to keep the reveal readable
    if (cinematic) G.fx.burst(c, 0x39ff7a, 0.3, this.height * 0.7, 0.4, 0.6, () => this.center());
    else G.fx.burst(c, 0x39ff7a, 0.3, this.height * 1.3, 0.75, 0.9, () => this.center());
    G.fx.emit('add', c, { count: 70, color: 0x39ff7a, spread: 9, life: [0.4, 0.9], size: [0.1, 0.25], intensity: 2.5, drag: 2 });
    G.fx.ring(new V3(this.pos.x, 0.2, this.pos.z), 0x39ff7a, 0.5, 9, 0.6);
    G.fx.light(c, 0x39ff7a, 60, 25, 0.6);
    G.fx.shake(0.4);
    G.hud.flash('#39ff7a', 0.75, 0.55);
    G.audio.play('transform');
    G.hud.setForm(FORMS[key].name, FORMS[key].color);
    G.hud.setAbilities(ABILITIES[key]);
    if (!cinematic) G.hud.banner(FORMS[key].name.toUpperCase(), '', 1.4, FORMS[key].color);
    // signature entrances
    if (key === 'cinder') {
      this.flare = 1;
      G.fx.ring(new V3(this.pos.x, 0.3, this.pos.z), 0xff7a20, 0.5, 7, 0.7);
      G.fx.decal('scorch', this.pos.x, this.pos.z, 5, 20);
      G.fx.emit('add', c, { count: 50, color: 0xff7a20, spread: 8, up: 6, life: [0.4, 0.8], size: [0.4, 0.9], intensity: 2.5, drag: 2 });
      G.world.heatArea(this.pos, 4, 1);
    } else if (key === 'quad') {
      G.fx.decal('crater', this.pos.x, this.pos.z, 4, 30);
      G.fx.dust(new V3(this.pos.x, 0.2, this.pos.z), 20, 2);
      G.fx.shake(0.6);
    } else if (key === 'velo') {
      G.world.wind(this.pos, new V3(rand(-30, 30), 0, rand(-30, 30)), 9);
    } else if (key === 'shard') {
      G.crystals.spikes(this.pos, 8, 2.8);
      G.audio.play('crystal');
    }
  }

  doRevert(reason) {
    if (this.form === 'boy') return;
    this.dropHeld(true);
    if (this.vortex) this.endVortex();
    const old = this.models[this.form];
    old.root.visible = false;
    this.trail.clear(); this.trail2.clear();
    this.resetFormState();
    this.form = 'boy';
    this.models.boy.root.visible = true;
    this.hp = this.maxHp = FORMS.boy.maxHp;
    this.hp = Math.max(30, this.boyHp);
    this.invuln = 1.2;
    this.speed = Math.min(this.speed, 6);
    if (!this.onGround) this.vel.y = Math.min(this.vel.y, 0);
    const c = this.center();
    G.fx.burst(c, 0xff3030, 0.3, 2.4, 0.6, 0.8, () => this.center());
    G.fx.emit('add', c, { count: 40, color: 0xff3a3a, spread: 6, life: [0.3, 0.7], size: [0.1, 0.2], intensity: 2 });
    G.hud.flash('#ff3030', 0.45, 0.45);
    G.audio.play('revert');
    G.hud.setForm('Kid', FORMS.boy.color);
    G.hud.setAbilities(ABILITIES.boy);
    G.projTimeScale = 1;
    G.watch.ended(reason);
    if (reason === 'ko') G.hud.toast('Knocked out of alien form! Watch is recharging — stay safe.', 2.6);
    else if (reason === 'timeout') G.hud.toast('Time\'s up. The watch needs to recharge.', 2.2);
  }

  // ------------------------------------------------------------------ damage
  hurt(dmg, type, o = {}) {
    // (his own Skyhook's cutscene is a moment of untouchable glory; being on the wrong end of one isn't)
    if (G.over || this.down || this.invuln > 0 || G.ult?.active || (G.skycut?.active && !G.skycut.victim)) return 'immune';
    if (!o.pvp) dmg *= G.diff?.dmg ?? 1; // difficulty scales the robots, not other players
    const f = this.form;
    let mult = 1;
    if (f === 'boy') mult = 0.75;
    else if (f === 'cinder') {
      if (type === 'water') {
        this.soak = Math.min(1, this.soak + 0.16);
        mult = 0.5;
        G.fx.steam(this.center(), 6);
        G.audio.play('hiss', 0.15);
      }
      if (type === 'fire') return 'immune';
      this.flare = 1;
    } else if (f === 'quad') mult = 0.55;
    else if (f === 'velo') {
      if (this.speed > 18 && type !== 'sonic' && type !== 'explosion' && Math.random() < 0.7) return 'dodge';
    } else if (f === 'shard') {
      if (type === 'bullet') { this.hp -= dmg * 0.08; G.audio.play('ricochet'); return 'ricochet'; }
      if (type === 'laser') {
        if (this.prism) return 'reflect';
        mult = 0.35;
      } else if (type === 'melee') {
        mult = 0.15;
        if (o.attacker) G.enemies.damage(o.attacker, 10, { silent: true });
      } else if (type === 'sonic') {
        mult = 2.4;
        this.cracks = Math.min(1, this.cracks + 0.2);
        G.audio.play('crack');
        G.fx.emit('add', this.center(), { count: 14, color: 0xd8ffe8, spread: 5, life: [0.2, 0.5], size: [0.06, 0.14], intensity: 2.5 });
        const broken = this.cracks > 0.3 ? Math.min(6, Math.floor((this.cracks - 0.3) / 0.12) + 1) : 0;
        if (broken > this.crestBroken) {
          this.crestBroken = broken;
          G.fx.emit('norm', this.center().setY(this.pos.y + this.height), { add: false, count: 14, color: 0x3fe08a, spread: 5, up: 3, life: [0.5, 1], size: [0.1, 0.22], grav: -20, drag: 0.4 });
          G.audio.play('shatter');
          G.hud.toast('The vibration is shattering Shardjaw!', 1.6);
        }
      } else mult = 0.45;
    }
    const d = dmg * mult;
    this.hp -= d;
    this.lastHurt = 0;
    G.ult?.gain(d / 2); // taking hits while transformed charges the ultimate too
    G.hud.hurt(d);
    if (d > 4) G.combo?.drop(); // a real hit breaks the chain; chip damage doesn't
    if (d > 2) G.audio.play('hurt', 0.12);
    if (this.hp <= 0) {
      if (f === 'boy') this.die();
      else this.revert('ko');
    }
    return 'hit';
  }

  // versus: another player's blow shoves him (robots' knockback is built into their attacks)
  push(v) {
    // a Quadbrute hanging on a wall only comes off it for a real shove
    if (this.cling) { if (Math.hypot(v.x, v.z) < 10) return; this.letGo(); }
    this.knockV.x += v.x; this.knockV.z += v.z;
    if (v.y > 0) { this.vel.y = Math.max(this.vel.y, v.y); this.onGround = false; }
  }

  die() {
    if (G.mp) { G.mp.onLocalDown(); return; } // multiplayer: down for a few seconds, not game over
    this.hp = 0;
    G.over = true;
    G.fx.burst(this.center(), 0xff3030, 0.3, 3, 0.8);
    G.audio.play('revert');
    setTimeout(() => G.gameOver(false), 900);
  }

  // ------------------------------------------------------------------ helpers
  cool(k, t) { this.cd[k] = t ?? CDMAX[k]; }
  // advance the basic-attack chain (see CHAIN); returns true on the finisher step
  chainStep(kind) {
    const [len, name] = CHAIN[kind];
    const cont = this.st.t - this.chainT < CHAIN_GAP && this.chainKind === kind && this.chainI < len;
    this.chainI = cont ? this.chainI + 1 : 1;
    this.chainT = this.st.t; this.chainKind = kind;
    const fin = this.chainI === len;
    if (fin) G.combo.callout(name);
    return fin;
  }
  ready(k) { return !(this.cd[k] > 0); }
  startAtk(name, dur, extra = {}) {
    this.st.atk = name; this.atkTime = 0; this.atkDur = dur; this.st.atkT = 0;
    Object.assign(this.st, extra);
  }
  faceAim(rate = 30, dt = 1) {
    const y = Math.atan2(this.aim.point.x - this.pos.x, this.aim.point.z - this.pos.z);
    this.facing = turnToward(this.facing, y, rate * dt);
  }
  facingDir(out = new V3()) { return dirFromYaw(this.facing, out); }
  aimFrom(src, out = new V3()) {
    out.subVectors(this.aim.point, src);
    if (out.dot(this.aim.dir) < 0.5 || out.lengthSq() < 4) out.copy(this.aim.point).sub(src);
    return out.normalize();
  }

  updateAim() {
    const cam = G.camera, a = this.aim;
    a.origin.copy(cam.position);
    cam.getWorldDirection(a.dir);
    a.target = G.enemies.aimTarget(a.origin, a.dir, 150, 0.09);
    if (a.target) G.enemies.center(a.target, a.point);
    else {
      const t = G.world.raycast(a.origin, a.dir, 150);
      a.point.copy(a.origin).addScaledVector(a.dir, Math.min(t, 150));
      // don't aim at the ground right in front of the camera
      if (a.point.distanceTo(this.pos) < 4 || _v.subVectors(a.point, this.pos).dot(a.dir) < 0) a.point.copy(a.origin).addScaledVector(a.dir, 70);
    }
  }

  dropHeld(silent) {
    const h = this.held;
    if (!h) return;
    if (h.kind === 'enemy') G.enemies.release(h.ref, 0.5);
    else if (h.kind === 'car') {
      const car = h.ref;
      car.state = 'parked';
      car.group.position.set(this.pos.x + rand(-1, 1), 0, this.pos.z + rand(-1, 1));
      car.group.rotation.set(0, Math.round(car.group.rotation.y / (Math.PI / 2)) * (Math.PI / 2), 0);
      G.world.setCarExtents(car);
      G.world.resolveCircle(car.group.position, 1.6);
    } else if (h.kind === 'tree') {
      G.world.fell(h.ref, this.pos.clone().addScaledVector(this.facingDir(_v), 2), this.facing);
    }
    this.held = null;
    this.st.holding = null;
  }

  // ------------------------------------------------------------------ main update
  update(dt) {
    const F = this.F, st = this.st, m = this.model, W = G.world;
    st.t += dt;
    for (const k in this.cd) this.cd[k] -= dt;
    if (this.invuln > 0) this.invuln -= dt;
    if (this.clingCd > 0) this.clingCd -= dt;
    if (this.grounded > 0) this.grounded -= dt; // (dragged out of the sky by a Quadbrute: no flying)
    if (this.dazed > 0) this.dazed -= dt;       // (...and slammed into the street: seeing stars)
    if (this.thrown) this.thrown.peak = Math.max(this.thrown.peak, this.pos.y); // (thrown: how far he'll fall)
    this.lastHurt += dt;
    this.cycTick(dt);
    this.updateWallFlip(dt);
    if (st.atk) { this.atkTime += dt; st.atkT = this.atkTime / this.atkDur; if (st.atkT >= 1) { st.atk = null; st.atkT = 0; } }

    this.updateAim();
    const watchBusy = G.watch.state === 'selecting' || G.watch.state === 'slamming';
    // (the Skyhook's cutscene, or in one's fists, a funnel, or just slammed by one: hands off;
    // mid-way through Cinderskull's tackle, the move steers him)
    const helpless = !!this.carried || !!this.cycHold || this.dazed > 0 || this.cgrab?.move === 'tackle';
    const canAct = !watchBusy && !G.over && !G.skycut?.active && !helpless;

    // ---- input direction relative to camera
    const fwd = dirFromYaw(G.camYaw, _v2);
    const right = _v3.set(-fwd.z, 0, fwd.x);
    const wish = new V3();
    if (!G.over && !G.skycut?.active && !helpless) {
      if (Input.down('KeyW')) wish.add(fwd);
      if (Input.down('KeyS')) wish.sub(fwd);
      if (Input.down('KeyD')) wish.add(right);
      if (Input.down('KeyA')) wish.sub(right);
    }
    const wishLen = Math.min(wish.length(), 1);
    if (wishLen > 0) wish.normalize();

    const zone = W.zoneAt(this.pos.x, this.pos.z);
    const onWaterSurface = zone.pond && this.onGround && this.pos.y < 0.5;

    // ---- speed modifiers
    let maxSpd = F.speed;
    if (this.form === 'boy' && Input.down('ShiftLeft')) maxSpd = F.sprint;
    if (this.form === 'cinder') { maxSpd *= 1 - this.soak * 0.6; if (!this.onGround) maxSpd = 15 * (1 - this.soak * 0.5); }
    if (onWaterSurface && !(this.form === 'velo' && this.speed > 18)) maxSpd *= this.form === 'quad' ? 0.8 : 0.5;
    if (this.form === 'shard') { if (zone.grass) maxSpd *= 0.82; if (this.prism) maxSpd *= 0.3; }
    if (this.form === 'quad' && this.held?.kind === 'car') maxSpd *= 0.7;
    if (this.form === 'quad' && this.held?.kind === 'tree') maxSpd *= 0.85;
    if (watchBusy) maxSpd *= 0.5;

    // ---- horizontal movement
    if (this.dash) this.updateDash(dt);
    else if (this.cyclone) this.updateCyclone(dt);
    else if (this.vortex) this.updateVortex(dt);
    else if (this.spinout > 0) {
      this.spinout -= dt;
      this.speed = approach(this.speed, 0, 14 * dt);
      m.body.rotation.y += dt * 18; m.body.rotation.z = Math.sin(st.t * 20) * 0.6;
      if (this.spinout <= 0) { m.body.rotation.set(0, 0, 0); this.hurt(12, 'melee'); G.fx.dust(this.pos, 10, 1.2); }
    } else if (this.cling) {
      this.speed = 0; // hands dug into a wall: updateCling moves him
    } else if (this.wallRun) {
      // straight up the wall: steering stays locked onto it (so he can't drift off past a corner)
      this.moveYaw = Math.atan2(-this.wallRun.nx, -this.wallRun.nz);
      this.speed = approach(this.speed, maxSpd, 13 * dt);
    } else if (!(this.leaping && !this.onGround)) {
      const airK = this.onGround || this.form === 'cinder' ? 1 : 0.45;
      if (wishLen > 0) {
        const target = yawFromDir(wish);
        const along = Math.cos(wrapAngle(target - this.moveYaw));
        if (this.form === 'velo' && this.speed > 20 && along < -0.2 && this.onGround) {
          this.skid(dt);
          if (this.speed < 6) this.moveYaw = target;
        } else {
          this.moveYaw = turnToward(this.moveYaw, target, F.turn * dt * airK * (this.form === 'velo' && this.speed > 25 ? 0.7 : 1));
          let acc = F.accel;
          if (this.form === 'velo') acc = this.speed < 14 ? 45 : 13;
          const tgt = maxSpd * wishLen;
          this.speed = approach(this.speed, tgt, (this.speed < tgt ? acc : F.decel) * dt * airK);
        }
      } else {
        if (this.form === 'velo' && this.speed > 20 && this.onGround) this.skid(dt);
        else this.speed = approach(this.speed, 0, F.decel * dt * (this.onGround ? 1 : 0.3));
      }
    }
    if (!this.dash && !this.vortex && !this.cyclone && !this.wallFlip?.go) {
      const md = dirFromYaw(this.moveYaw, _v);
      this.vel.x = md.x * this.speed; this.vel.z = md.z * this.speed;
    }

    // ---- form abilities
    // R aims the ultimate (a preview of where it lands and who it hits), R or LMB unleashes it; the
    // clicks that confirm or call it off are used up there, not passed on to his moves
    if (canAct) G.ult.input();
    else G.ult.cancelAim();
    if (G.ult.active) return; // the ultimate's cutscene takes over from here
    if (canAct) this.abilities(dt);
    else { this.raying = false; this.rayMesh.visible = false; this.prism = false; }
    this.spireTick(dt, canAct); // (Spire Launch, either end of it: before gravity, for the hang)

    // ---- jump / flight / walls (boy's jump is handled here too)
    const wasCling = !!this.cling;
    if (this.cling) this.updateCling(dt, canAct);
    else if (canAct && this.wallRun && Input.hit('Space')) this.wallKick();
    else if (canAct && this.form !== 'cinder' && this.form !== 'quad' && Input.hit('Space') && this.onGround && !this.vortex && this.spinout <= 0) {
      this.vel.y = F.jump;
      this.onGround = false;
    }
    // Quadbrute: hold Space to aim a leap (from the ground, a roof or a wall), release to go
    if (this.form === 'quad') this.updateLeapAim(dt, canAct);
    // Quadbrute in the air: SHIFT drives him down into a plunge (the faster he lands, the harder it hits)
    if (canAct && this.form === 'quad' && !wasCling && !this.cling && !this.onGround && !this.plunge && (Input.hit('ShiftLeft') || Input.hit('ShiftRight'))) this.startPlunge();

    // ---- shoved by another player (versus)
    if (this.cling) this.knockV.set(0, 0, 0);
    if (this.knockV.lengthSq() > 0.01) {
      this.pos.x += this.knockV.x * dt; this.pos.z += this.knockV.z * dt;
      this.knockV.multiplyScalar(Math.exp(-5 * dt));
    }

    // ---- vertical & collisions (on a wall, updateCling has already put him where he hangs; in a
    // Quadbrute's fists, updateCarried puts him there; Cinderskull's tackle: updateTackle moves him;
    // in another Cinderskull's grip, updateGrip puts him where that machine says)
    this.deck = null; // (collide says if he's standing on the Overcast: it carries him, Enemies.ocFrame)
    if (this.cgrab && (this.carried || this.thrown || this.cycHold)) this.cgEnd(); // (caught himself: his own move is off)
    if (this.cgrab?.move === 'tackle') this.updateTackle(dt);
    else if (this.carried?.grip) this.updateGrip(dt);
    else if (this.carried) this.updateCarried(dt);
    else if (this.cycHold) this.updateCycHold(dt);
    else if (this.wallFlip?.go) { /* (updateWallFlip puts him where he is) */ }
    else if (!this.cling) {
      let grav = GRAV;
      if (this.wallRun) {
        grav = 0;
        this.vel.y = clamp(this.speed, 15, 45); // up the wall as fast as he was running at it
        // ends when he lets go of W, slows down, or there's no wall left under his feet
        if (!Input.down('KeyW') || this.speed < 14 || rectGap(this.wallRun.b, this.pos) > this.radius + 0.4) { this.wallRun = null; this.vel.y = 2; }
        if (this.wallRun && Math.random() < 0.6) G.fx.emit('add', this.pos, { count: 2, color: 0x3a8cff, spread: 1, life: [0.2, 0.4], size: [0.2, 0.4], intensity: 2 });
      }
      if (this.form === 'cinder' && !this.onGround) grav = 16;
      if (this.plunge) {
        grav = GRAV * 2.2;
        // (per game second, not per frame: in slow motion it would pile up into a glare)
        if (Math.random() < 0.7 * dt * 60) G.fx.emit('add', this.center(), { count: 2, color: 0xffe0c0, spread: 1.2, vel: { x: 0, y: 8, z: 0 }, life: [0.15, 0.3], size: [0.3, 0.6], intensity: 1.2 });
      }
      this.vel.y -= grav * dt;
      const prevY = this.pos.y;
      this.pos.addScaledVector(this.vel, dt);
      this.collide(prevY);
      if (this.form === 'quad') this.trySkyhook();
    }
    if (this.pos.y > 80) { this.pos.y = 80; this.vel.y = Math.min(this.vel.y, 0); }
    if (this.cgrab?.move === 'carry') this.updateCarry(dt); // (Sky Carry: what he carries, after he's moved)

    // ---- environment
    this.environment(dt, zone, onWaterSurface);

    // ---- facing
    const attacking = st.atk || this.raying || this.prism || Input.mouse[0] && canAct && this.form !== 'quad';
    if (this.vortex || this.dash || this.cyclone || this.wallFlip?.go) { /* set in their updaters */ }
    else if (attacking && this.form !== 'boy') this.faceAim(this.form === 'quad' ? 4 : 30, dt);
    else if (this.speed > 0.5 && this.spinout <= 0) this.facing = turnToward(this.facing, this.moveYaw, (this.form === 'quad' ? 3 : 14) * dt);

    // ---- regen
    if (this.form === 'boy' && this.lastHurt > 4) this.hp = Math.min(this.maxHp, this.hp + 6 * dt);
    if (this.form === 'shard' && this.lastHurt > 3) {
      this.hp = Math.min(this.maxHp, this.hp + 4 * dt);
      this.cracks = Math.max(0, this.cracks - 0.05 * dt);
      const broken = this.cracks > 0.3 ? Math.min(6, Math.floor((this.cracks - 0.3) / 0.12) + 1) : 0;
      if (broken < this.crestBroken) { this.crestBroken = broken; G.audio.play('crystal'); G.hud.toast('Shardjaw regrows a broken crystal.', 1.2); }
    }

    // ---- watch posing (kid)
    const wst = G.watch.state;
    st.watchPose = damp(st.watchPose, wst === 'selecting' || wst === 'slamming' ? 1 : 0, 14, Math.max(dt, 0.004));
    st.dialUp = G.watch.dialUp;
    st.sel = G.watch.sel;
    st.slam = wst === 'slamming' ? Math.min(1, G.watch.slamT / 0.12) : 0;

    // ---- animate model
    st.speed = this.vortex || this.cyclone ? 30 : Math.hypot(this.vel.x, this.vel.z) * (this.spinout > 0 ? 0 : 1);
    st.air = !this.onGround && !this.wallRun && !this.cling;
    st.cling = this.cling ? 1 : 0; st.plunge = this.plunge ? 1 : 0;
    st.flying = this.flying;
    st.soak = this.soak; st.cracks = this.cracks; st.crestBroken = this.crestBroken; st.prism = this.prism;
    st.sword = this.form === 'shard' && this.sword ? 1 : 0;
    st.flare = this.flare ?? 0.2;
    st.sink = this.form === 'shard' && zone.grass && this.onGround ? 0.1 : 0;
    m.anim(st, dt);
    m.root.position.copy(this.pos);
    if (onWaterSurface && !(this.form === 'velo' && this.speed > 18)) m.root.position.y -= this.form === 'quad' ? 0.25 : 0.4;
    m.root.rotation.y = this.facing;
    if (this.skyhook) { this.skyhook.tg += dt; this.skyhookPose(m); }
    else if (this.cgrab?.move === 'tackle') this.cgPose(m);
    else if (this.carried) { m.root.position.copy(CARRY.root); m.root.quaternion.copy(CARRY.q); }
    else if (this.wallFlip?.go) { st.hkY = 0; st.hkR = 0; skyPose(m, this.pos, this.height, st.hkP, this.facing, 0); }
    else if (this.cyclone || this.cycHold || (this.cycSpin && !this.onGround)) this.cyclonePose(m, dt);
    else if (this.dazed > 0) {
      // knocked flat almost at once, then picking himself up over the last moment
      st.lay = Math.min(ss01(0, 0.08, DAZE - this.dazed), ss01(0, 0.4, this.dazed));
      layPose(m, this.pos, this.facing, st.lay);
    } else if (this.lofted) this.loftPose(m);
    else {
      if (m.root.rotation.x || m.root.rotation.z) { m.root.rotation.x = 0; m.root.rotation.z = 0; }
      if (st.hkP || st.hkY || st.hkR || st.lay) st.hkP = st.hkY = st.hkR = st.lay = 0;
    }
    if (this.wallRun) { m.body.rotation.x = -1.2; m.body.position.z = -0.3; }
    else if (this.spinout <= 0) { m.body.rotation.x = this.form === 'velo' ? 0 : 0; m.body.position.z = 0; }
    const flick = this.invuln > 0 && this.invuln < 0.6 && Math.sin(st.t * 40) > 0.3;
    m.root.visible = !flick;
    if (this.held?.kind === 'tree') gripTree(m, this.pos, this.held.ref);

    // ---- per-form light (glow onto surroundings)
    const [lc, li] = F.light;
    this.light.color.setHex(lc);
    let inten = li;
    if (this.form === 'cinder') inten = li * (0.7 + this.flare * 0.8) * (1 - this.soak * 0.8) * (0.9 + Math.sin(st.t * 23) * 0.1);
    if (this.form === 'velo') inten = li * clamp(this.speed / 30, 0, 1);
    if (this.form === 'shard' && this.prism) inten = li * 2.5;
    this.light.intensity = inten;
    this.center(this.light.position);

    // ---- HUD
    G.hud.setHp(this.hp / this.maxHp);
    const cdf = {}, act = {};
    for (const k in CDMAX) cdf[k] = this.cd[k] > 0 ? this.cd[k] / CDMAX[k] : 0;
    act.ray = this.raying; act.fly = this.flying; act.vortex = !!this.vortex; act.prism = this.prism; act.grab = !!this.held; act.sprint = this.form === 'boy' && Input.down('ShiftLeft');
    act.leap = !!this.cling; act.plunge = this.plunge; act.mode = this.form === 'shard' && this.sword; act.cyclone = !!this.cyclone;
    G.hud.updateAbilities(cdf, act);
    G.hud.setStatus(this.statusText());
  }

  statusText() {
    switch (this.form) {
      case 'cinder': return this.soak > 0.05 ? `<span style="color:#7fc4ff">SOAKED ${Math.round(this.soak * 100)}%</span> — glow dimming, moving stiffly` : (this.flare > 0.7 ? 'Flaring up!' : '');
      case 'velo': return `SPEED ${Math.round(this.speed * 3.6)} km/h${this.spinout > 0 ? ' — <span style="color:#ff6a6a">SPINNING OUT</span>' : ''}${G.projTimeScale < 0.6 ? ' — bullets hang in the air' : ''}`;
      case 'shard': if (this.spireAim) return this._spireT ? 'SPIRE LAUNCH — release C to throw it to the sky' : 'SPIRE LAUNCH — look at a robot or rival on the ground in front of him';
        return `<span style="color:#7affb0">${this.sword ? 'SWORD MODE' : 'SHOOTING MODE'}</span> (V / wheel)` +
          (this.cracks > 0.05 ? ` — <span style="color:#d8fff0">CRACKS ${Math.round(this.cracks * 100)}%</span>${this.prism ? ' — PRISM STANCE' : ''}` : (this.prism ? ' — PRISM STANCE, lasers will be redirected' : ''));
      case 'quad': {
        if (this.leapAim) return this._leapInfo || '';
        if (this.cling) return 'On the wall — W/S climb · A/D shimmy · hold SPACE to charge a leap anywhere you look, release to jump · SHIFT let go';
        if (this.plunge) return 'PLUNGING — the farther he falls, the harder he hits';
        const h = this.held;
        if (!h) return '';
        if (h.kind === 'tree') return `Wielding a ${h.ref.fire ? 'burning ' : h.ref.burnt ? 'charred ' : ''}${G.world.propName(h.ref)} (${'|'.repeat(Math.max(h.ref.hp, 0))}) — LMB to swing, E to throw`;
        return h.kind === 'car' ? 'Holding a car — E to throw' : 'Holding a robot — LMB to pound it, E to throw';
      }
      default: return this.hp < 40 ? '<span style="color:#ff7a7a">Hurt — find cover!</span>' : '';
    }
  }

  // ------------------------------------------------------------------ walls & landing
  // Puts him onto whatever he's standing on and out of whatever he ran into. Roofs come first,
  // checked from where he was before this step: coming down onto a roof lands on it, instead of
  // reading as a run into the building's wall (which used to shove him off the edge).
  collide(prevY) {
    const W = G.world, p = this.pos, from = Math.max(prevY, p.y), foot = this.radius * 0.6;
    // (within the same 1.2 m step-up that groundY allows, or it would land him first at full tilt)
    if (this.wallRun && p.y >= this.wallRun.b.h - 1.2) this.vault(this.wallRun.b, this.wallRun.nx, this.wallRun.nz);
    let gy = this.floorY(p.x, p.z, from, foot);
    if (p.y <= gy) this.land(gy);
    // the big bosses' bodies are solid too (the Undertow's coils, the Overcast's hull): before the
    // buildings, so a shove off one can't put him through a wall
    G.enemies.solidPush(p, this.radius, this.height, prevY, this.vel);
    const hit = W.resolveCircle(p, this.radius, G.crystals.colliders());
    if (hit && !this.dash) this.onWall(hit);
    if (this.cling) return;
    gy = this.floorY(p.x, p.z, Math.max(from, p.y), foot); // (a push off a wall may have moved him)
    if (p.y <= gy) this.land(gy);
    else if (p.y > gy + 0.05) this.onGround = false;
    this.deck = this.onGround ? this.floorDeck : null;
  }
  // what he stands on under (x, z): the street, a roof, or the top of the Overcast (this.floorDeck:
  // that ship, or null)
  floorY(x, z, y, m) {
    const g = G.world.groundY(x, z, y, m), d = G.enemies.deckY(x, z, y);
    this.floorDeck = d && d.y > g ? d.ship : null;
    return this.floorDeck ? d.y : g;
  }
  land(gy) {
    // (a leap of his slams with all the speed he comes in at, down or along: a flat pounce hits as
    // hard as a fall; a little hop just hits softer)
    if (!this.onGround) {
      const imp = this.leaping ? Math.max(-this.vel.y, Math.hypot(this.vel.y, this.speed)) : -this.vel.y;
      if (imp > 12 || this.leaping && imp > LEAP.slam) this.onLand(imp);
    }
    if (this.skyhook) this.skyhookLand();
    if (this.thrown && !this.carried) this.thrownLand(gy);
    this.pos.y = gy;
    this.vel.y = 0;
    this.onGround = true;
    this.leaping = false; this.plunge = false;
  }

  onWall(hit) {
    const md = dirFromYaw(this.moveYaw, _v);
    const into = -(md.x * hit.nx + md.z * hit.nz);
    // a building's face (not its corner, and not a dumpster)
    const wall = hit.kind === 'building' && !hit.ref.small && (Math.abs(hit.nx) > 0.9 || Math.abs(hit.nz) > 0.9);
    if (this.form === 'velo' && wall && !this.thrown && !this.cyclone && this.speed > 22 && into > 0.55 && hit.ref.h > 3 && this.pos.y < hit.ref.h - 1 && !this.wallRun && Input.down('KeyW')) {
      this.wallRun = { b: hit.ref, nx: Math.round(hit.nx), nz: Math.round(hit.nz), y0: this.pos.y };
      this.moveYaw = Math.atan2(-this.wallRun.nx, -this.wallRun.nz);
      G.audio.play('whoosh');
      G.hud.toast(this._toldKick ? 'Wall-run!' : 'Wall-run! SPACE kicks off the wall.', this._toldKick ? 0.8 : 1.6);
      this._toldKick = true;
      return;
    }
    if (this.wallRun) return;
    if (this.form === 'quad' && wall && !this.onGround && hit.ref.h >= 6 && !this.skyhook && !this.thrown) {
      const b = hit.ref, nx = Math.round(hit.nx), nz = Math.round(hit.nz);
      // hands can reach the roof: haul himself up onto it
      if (this.pos.y >= b.h - this.height * HANG) { this.mantle(b, nx, nz); return; }
      // an aimed leap grabs on where it meets the wall; an unaimed one still rising rides up the
      // face and grabs on near the top of the arc
      if (this.clingCd <= 0 && (this.vel.y < 6 || this.leaping && this.leapExact) && into > -0.3) { this.grabWall(b, nx, nz); return; }
      if (into > 0) this.speed = Math.min(this.speed, 3); // (a leap away from it just grazes it)
      return;
    }
    if (into > 0.3) {
      if (this.cyclone) { /* (running rings round a funnel by a wall: updateCyclone keeps him on them) */ }
      else if (this.form === 'velo' && this.speed > 15) {
        this.speed *= 0.35;
        G.fx.shake(0.2);
        G.fx.dust(this.pos, 5, 0.8);
        if (Math.random() < 0.3) G.hud.toast('Too cramped to build up speed!', 1.2);
      } else this.speed *= 1 - into * 0.6;
    }
  }

  onLand(v) {
    if (this.form === 'quad') {
      const big = this.leaping || v > 18;
      // the harder he comes down, the harder it hits (see quadSlam)
      const { k, s } = quadSlam(v, big);
      const p = new V3(this.pos.x, this.pos.y + 0.3, this.pos.z);
      G.fx.decal('crater', p.x, p.z, (big ? 6 : 3) * s, 40, undefined, 1, { y: this.pos.y });
      // (a Skyhook's slam is filmed up close in slow motion: less dust, or it's all the shot shows)
      G.fx.dust(p, Math.round((big ? 26 : 10) * s * (this.skyhook ? 0.2 : 1)), (big ? 2.5 : 1.2) * s);
      G.fx.ring(p, 0xffe0c0, 1, (big ? 11 : 5) * s, 0.5, { intensity: 1.2 });
      G.fx.shake(Math.min(1.8, (big ? 1.0 : 0.4) * s));
      G.audio.play('land');
      // (whatever he Skyhooked, coming down in his fists, takes its own blow: skyhookLand)
      const caught = this.skyhook?.e;
      G.enemies.aoe(p, (big ? 7 : 4) * s, (big ? 45 : 15) * k, { knock: 14 * s, up: 9 * s, stun: 0.8 * s, exclude: caught });
      G.world.smash(p, (big ? 4 : 2) * s);
      if (k >= 1.6 && !this.skyhook) { // (a Skyhook's slam has its own finish: skyhookLand)
        G.hud.toast(`${k >= 2.6 ? 'METEOR DROP' : 'SKYFALL'}! ×${k.toFixed(1)} impact`, 1.4);
        G.fx.ring(p, 0xffb080, 1, 15 * s, 0.7, { intensity: 1.6 });
        G.world.glassShatter(p, 10 * s);
        G.audio.play('explode');
        G.hud.flash('#ffe0c0', 0.2, 0.25);
      } else if (this.pos.y > 1 && big) G.hud.toast('The roof groans under the impact!', 1.2);
      this.speed *= 0.3;
    } else if (this.form === 'shard' && v > 16) {
      G.fx.decal('crater', this.pos.x, this.pos.z, 3, 25, undefined, 1, { y: this.pos.y });
      G.fx.shake(0.4); G.audio.play('land');
      G.enemies.aoe(this.pos, 3, 20, { knock: 8, up: 5 });
    } else {
      G.fx.dust(this.pos, 6, 0.8);
      if (this.form === 'cinder') G.fx.decal('scorch', this.pos.x, this.pos.z, 2, 15, undefined, 1, { y: this.pos.y });
    }
  }

  // over the top of a wall (from a wall-run, a climb or a leap) and onto the roof, just past the edge
  mantle(b, nx, nz) {
    const p = mantleSpot(b, nx, nz, this.pos);
    this.vel.y = 0;
    this.onGround = true; this.leaping = false; this.plunge = false;
    this.wallRun = null; this.cling = null;
    this.moveYaw = this.facing = Math.atan2(-nx, -nz);
    this.speed = 0;
    G.fx.dust(new V3(p.x + nx * 0.6, b.h + 0.2, p.z + nz * 0.6), 8, 1.2);
    G.fx.shake(0.35); G.audio.play('land');
    G.hud.toast('Up and over!', 0.9);
  }

  // Velocirazor off the top of a wall-run: over the parapet with all his speed, and the upward
  // run carries him on into the air over the roof (and maybe off the far side)
  vault(b, nx, nz) {
    const p = this.pos;
    if (nx) p.x = (nx > 0 ? b.maxX : b.minX) - nx * 0.6;
    else p.z = (nz > 0 ? b.maxZ : b.minZ) - nz * 0.6;
    p.y = b.h + 0.1;
    this.wallRun = null; this.onGround = false;
    this.vel.y = clamp(this.speed * 0.4, 8, 16);
    this.moveYaw = this.facing = Math.atan2(-nx, -nz);
    G.audio.play('whoosh');
    G.fx.emit('add', this.center(), { count: 18, color: 0x3a8cff, spread: 4, life: [0.2, 0.45], size: [0.25, 0.5], intensity: 2.2 });
    G.hud.toast('Up and over!', 0.9);
  }

  // Quadbrute digs all four hands into a building's face
  grabWall(b, nx, nz) {
    const impact = -this.vel.y;
    this.cling = { b, nx, nz };
    this.leaping = false; this.plunge = false;
    this.speed = 0; this.vel.set(0, 0, 0);
    this.moveYaw = this.facing = Math.atan2(-nx, -nz);
    const hands = this.handsOnWall(_v);
    G.fx.emit('norm', hands, { add: false, count: 16, color: 0x8a8478, spread: 3, up: 1, life: [0.5, 1.1], size: [0.1, 0.28], grav: -20, drag: 0.3 });
    G.fx.dust(hands, 8, 1.2);
    G.fx.shake(0.3 + clamp(impact / 60, 0, 0.4));
    G.audio.play('land'); G.audio.play('crack');
    if (!this._toldCling) { this._toldCling = true; G.hud.toast('Hanging on! W/S climb · A/D shimmy · hold SPACE to aim a leap anywhere you look · SHIFT lets go', 3.5); }
  }
  handsOnWall(out) {
    const c = this.cling;
    return out.set(this.pos.x - c.nx * this.radius, this.pos.y + this.height * 0.85, this.pos.z - c.nz * this.radius);
  }

  // On the wall: climb (W/S), shimmy (A/D), leap anywhere he looks (hold Space: updateLeapAim) or
  // let go (Shift). (No crawling while he's winding up a leap: WASD is left alone then.)
  updateCling(dt, canAct) {
    const c = this.cling, b = c.b, p = this.pos, st = this.st;
    let up = 0, side = 0;
    if (canAct && !this.leapAim) {
      up = (Input.down('KeyW') ? 1 : 0) - (Input.down('KeyS') ? 1 : 0);
      const lr = (Input.down('KeyD') ? 1 : 0) - (Input.down('KeyA') ? 1 : 0);
      // along the wall, toward the camera's right or left
      if (lr) side = lr * (-Math.cos(G.camYaw) * -c.nz + Math.sin(G.camYaw) * c.nx >= 0 ? 1 : -1);
    }
    const k = this.held ? 0.7 : 1;
    p.y += up * (up > 0 ? CLIMB.up : CLIMB.down) * k * dt;
    p.x += -c.nz * side * CLIMB.side * k * dt;
    p.z += c.nx * side * CLIMB.side * k * dt;
    // feet stay against the face, within its width
    const r = this.radius, m = r * 0.5;
    if (c.nx) { p.x = (c.nx > 0 ? b.maxX : b.minX) + c.nx * r; p.z = clamp(p.z, b.minZ + m, b.maxZ - m); }
    else { p.z = (c.nz > 0 ? b.maxZ : b.minZ) + c.nz * r; p.x = clamp(p.x, b.minX + m, b.maxX - m); }
    this.vel.set(0, 0, 0); this.speed = 0; this.onGround = false;
    this.moveYaw = this.facing = Math.atan2(-c.nx, -c.nz);
    const moving = Math.abs(up) + Math.abs(side);
    st.climb = (st.climb || 0) + moving * dt * 5;
    if (moving && Math.random() < dt * 5) G.fx.emit('norm', this.handsOnWall(_v), { add: false, count: 3, color: 0x8a8478, spread: 1.5, life: [0.4, 0.8], size: [0.08, 0.18], grav: -20, drag: 0.3 });
    // hands on the roof edge: W hauls him over. Feet on the street: he's off the wall.
    const top = b.h - this.height * HANG;
    if (p.y >= top) { p.y = top; if (up > 0) { this.mantle(b, c.nx, c.nz); return; } }
    const floor = G.world.groundY(p.x, p.z, p.y);
    if (p.y <= floor) { p.y = floor; this.cling = null; this.clingCd = 0.3; this.onGround = true; return; }
    if (canAct && (Input.hit('ShiftLeft') || Input.hit('ShiftRight'))) this.letGo();
  }

  // drop off the wall (pushing away from it a little); landing still slams
  letGo() {
    const c = this.cling;
    if (!c) return;
    this.cling = null; this.clingCd = 0.5;
    this.moveYaw = Math.atan2(c.nx, c.nz); this.speed = 2;
    this.vel.y = 0;
    this.leaping = true; this.onGround = false;
  }

  // ------------------------------------------------------------------ Quadbrute's aimed leap
  // Hold Space (standing, or hanging on a wall) to aim: an arc and a ring show where he'll come
  // down. Release to leap there.
  updateLeapAim(dt, canAct) {
    const can = canAct && (this.onGround || this.cling) && !this.vortex && this.spinout <= 0;
    if (can && Input.hit('Space')) { this.leapAim = true; this.leapCharge = 0; }
    // Esc calls it off (Space has to come up and go down again to aim another). With the mouse
    // locked the browser keeps Esc for itself: main.js calls cancelLeap when the lock goes.
    if (this.leapAim && Input.hit('Escape')) this.cancelLeap();
    if (!can || !this.leapAim) {
      if (this.leapAim || this.arc.visible) { this.leapAim = false; this.hideLeap(); }
      return;
    }
    // holding Space winds him up: the longer, the harder he launches (up to a full charge). (Not
    // on the frame it comes up: he leaps with exactly the charge the preview last showed.)
    if (Input.down('Space')) this.leapCharge = Math.min(1, this.leapCharge + dt / LEAP.charge);
    this.st.squash = this.onGround ? 0.22 * this.leapCharge : 0;
    const L = this.planLeap();
    if (!this.cling) this.facing = turnToward(this.facing, L.yaw, 6 * dt);
    if (Input.down('Space')) { this.showLeap(L, this.canSkyhook() ? this.trackHookTargets(dt) : null); return; }
    this.leapAim = false;
    this.hideLeap();
    this.leapTo(L);
  }
  // drop the leap he's aiming without jumping; false if he wasn't aiming one
  cancelLeap(msg = 'Leap called off') {
    if (!this.leapAim) return false;
    this._cancelAt = performance.now();
    this.leapAim = false; this.leapCharge = 0;
    this.hideLeap();
    G.audio.play('whoosh', 0.15);
    G.hud.toast(msg, 1.2);
    return true;
  }
  hideLeap() {
    this.arc.visible = this.arcRing.visible = this.splash.visible = false;
    this.st.squash = 0;
    this._leapInfo = '';
    G.hud?.setLeap(null);
    G.hud?.setHook(null);
  }

  // The launch for the leap he's winding up. The target is the spot under the crosshair (no aim
  // assist: robots and rivals aren't locked onto, the player leads them): a roof, the street, or
  // the face of another building (he'll grab on, chest at the crosshair). Once the charge is
  // enough to reach it he lands right on it: onto a wall straight and fast, with all the charge's
  // speed; onto the street or a roof over an arc that goes higher the more he charges. Until then (or with nothing under the crosshair: the sky, the wall he's
  // hanging on) he launches as hard as the charge allows, toward it, rising at least a little,
  // and comes down wherever that takes him. Off a wall he leaps anywhere he looks: across to a
  // building ahead or off to the side, up onto his own roof, or (looking at the wall) up its face.
  // Returns { vy, speed, yaw, exact, T (the crosshair's spot, or null) }.
  planLeap() {
    const p = this.pos, a = this.aim, W = G.world, c = this.cling, R = this.radius, H = this.height;
    const vmax = lerp(LEAP.vMin, LEAP.vMax, this.leapCharge);
    const T = this._leapT || (this._leapT = new V3()), u = this._leapU || (this._leapU = new V3());
    const L = this._leap || (this._leap = {});
    const wallN = L.wallN || (L.wallN = new V3());
    // always exactly the spot under the crosshair, never a lock onto a robot or rival: the player
    // leads a moving target himself
    let target = false, onWall = false;
    const t = W.raycast(a.origin, a.dir, 200);
    if (t < 200) {
      T.copy(a.origin).addScaledVector(a.dir, t);
      const s = W.surfaceNormal(T, wallN);
      onWall = s.n.y < 0.5;
      target = !(onWall && c && s.b === c.b);
      if (target && onWall) {
        T.x += s.n.x * (R + 0.05); T.z += s.n.z * (R + 0.05); T.y = Math.max(0, T.y - H * 0.45);
      }
    }
    const hx = T.x - p.x, hz = T.z - p.z, d = Math.hypot(hx, hz);
    L.T = target ? T : null; L.reach = null;
    if (target) {
      const dy = T.y - p.y;
      // the gentlest launch that gets there at all (a lob): the charge it takes is the bar's tick
      const need = Math.sqrt(GRAV * (dy + Math.hypot(dy, d)));
      L.reach = (need - LEAP.vMin) / (LEAP.vMax - LEAP.vMin);
      if (need <= vmax) {
        L.yaw = d > 0.01 ? Math.atan2(hx, hz) : this.facing; L.exact = true;
        if (onWall) {
          // A wall: straight at it, with all of the charge's speed on the flattest arc that gets
          // there (a quick pounce across an alley or up the face).
          if (d < 0.3) { L.vy = dy > 0 ? vmax : 0; L.speed = 0; }
          else {
            const v2 = vmax * vmax, disc = Math.max(0, v2 * v2 - GRAV * (GRAV * d * d + 2 * dy * v2));
            const th = Math.atan((v2 - Math.sqrt(disc)) / (GRAV * d));
            L.vy = vmax * Math.sin(th); L.speed = vmax * Math.cos(th);
          }
          return L;
        }
        // The street or a roof: the charge sets how high the arc goes over the same spot. A tap
        // barely hops (off a wall, he all but lets himself drop onto it); a full charge goes as
        // high as he can and comes down from there (time to line up a plunge, and a harder slam).
        const arcTo = (apex) => {
          const vy = Math.sqrt(2 * GRAV * Math.max(0, apex - p.y)), time = vy / GRAV + Math.sqrt(2 * Math.max(0, apex - T.y) / GRAV);
          L.vy = vy; L.speed = d / Math.max(time, 1e-3);
          return Math.hypot(L.vy, L.speed);
        };
        const floor = Math.max(p.y, T.y) + 0.3, top = p.y + vmax * vmax / (2 * GRAV);
        // (the apex of the gentlest launch: the reachable peaks lie on either side of it)
        let a0 = floor, a1 = Math.max(floor, top);
        for (let i = 0; i < 40; i++) { const m1 = a0 + (a1 - a0) / 3, m2 = a1 - (a1 - a0) / 3; if (arcTo(m1) < arcTo(m2)) a1 = m2; else a0 = m1; }
        const mid = (a0 + a1) / 2;
        let lo = floor;
        if (arcTo(floor) > vmax) { let x = floor, y = mid; for (let i = 0; i < 24; i++) { const m = (x + y) / 2; if (arcTo(m) <= vmax) y = m; else x = m; } lo = y; }
        let hi = mid;
        { let x = mid, y = Math.max(mid, top); for (let i = 0; i < 24; i++) { const m = (x + y) / 2; if (arcTo(m) <= vmax) x = m; else y = m; } hi = x; }
        arcTo(lerp(lo, hi, this.leapCharge));
        return L;
      }
      u.set(hx, T.y - (p.y + H * 0.5), hz).normalize();
    } else u.copy(a.dir);
    // the charge isn't enough (or there's nothing to land on): full power that way
    const h = Math.hypot(u.x, u.z);
    let yaw = h > 1e-3 ? Math.atan2(u.x, u.z) : this.facing;
    let el = Math.atan2(u.y, h);
    // looking into the wall he's on: a bound straight up its face, at full power (he
    // grabs on again near the top of it, or hauls himself over the roof's edge)
    if (c && (h < 1e-3 || Math.sin(yaw) * c.nx + Math.cos(yaw) * c.nz < LEAP.out)) {
      L.vy = vmax; L.speed = 1; L.yaw = Math.atan2(-c.nx, -c.nz); L.exact = false;
      return L;
    }
    el = clamp(el, c ? 0.2 : 0.55, 1.4);
    L.vy = Math.sin(el) * vmax; L.speed = Math.cos(el) * vmax; L.yaw = yaw; L.exact = false;
    return L;
  }

  // Fly the leap ahead of time with the same physics update() and collide() will use (his body's
  // width, the step-up onto roofs, riding up a wall he brushes, the grab, the haul over the top),
  // so the preview ends exactly where he will. Fills the arc's points (feet, every 3rd step) and
  // returns { kind: 'land' | 'grab' | 'mantle' | 'hook' | 'none', at, n (the surface's normal),
  // impact, hook (what Skyhook catches) }. hooks: what's in the air to catch ({ e, v }, see
  // trackHookTargets), or null.
  simLeap(L, hooks = null) {
    const W = G.world, E = G.enemies, R = this.radius, H = this.height, foot = R * 0.6, extra = G.crystals.colliders();
    const S = this._sim || (this._sim = { at: new V3(), n: new V3(), p: new V3(), hc: new V3() });
    S.hook = null;
    const p = S.p.copy(this.pos), arr = this.arc.geometry.attributes.position.array;
    const mx = Math.sin(L.yaw), mz = Math.cos(L.yaw), dt = 1 / 60;
    let speed = L.speed, vy = L.vy, cd = 0.35, n = 0;
    const put = () => { arr[n * 3] = p.x; arr[n * 3 + 1] = p.y + 0.1; arr[n * 3 + 2] = p.z; n++; };
    const finish = (kind) => { S.kind = kind; S.count = n; return S; };
    put();
    for (let i = 1; n < ARC_N - 1; i++) {
      cd -= dt;
      vy -= GRAV * dt;
      const prevY = p.y;
      p.x += mx * speed * dt; p.y += vy * dt; p.z += mz * speed * dt;
      if (p.y > 80) { p.y = 80; vy = Math.min(vy, 0); }
      // Skyhook: does he meet something in the air, where it will be by then?
      if (hooks) {
        const t = i * dt, cy = p.y + H * 0.55;
        for (const h of hooks) {
          const c = E.center(h.e, S.hc).addScaledVector(h.v, t);
          if (Math.hypot(c.x - p.x, c.y - cy, c.z - p.z) - h.e.radius < R + SKYHOOK_REACH) {
            put(); S.at.copy(c); S.hook = h.e; S.impact = 0;
            return finish('hook');
          }
        }
      }
      const from = Math.max(prevY, p.y);
      let gy = W.groundY(p.x, p.z, from, foot);
      const landed = () => { p.y = gy; put(); S.at.copy(p); S.n.set(0, 1, 0); S.impact = Math.max(-vy, Math.hypot(vy, speed)); return finish('land'); };
      if (p.y <= gy) return landed();
      const hit = W.resolveCircle(p, R, extra);
      if (hit) {
        const into = -(mx * hit.nx + mz * hit.nz), b = hit.ref;
        if (hit.kind === 'building' && !b.small && (Math.abs(hit.nx) > 0.9 || Math.abs(hit.nz) > 0.9) && b.h >= 6) {
          const nx = Math.round(hit.nx), nz = Math.round(hit.nz);
          if (p.y >= b.h - H * HANG) {
            put(); mantleSpot(b, nx, nz, p); put();
            S.at.copy(p); S.n.set(0, 1, 0); S.impact = 0;
            return finish('mantle');
          }
          if (cd <= 0 && (vy < 6 || L.exact) && into > -0.3) {
            put(); S.n.set(nx, 0, nz);
            S.at.set(p.x - nx * R, p.y + H * 0.6, p.z - nz * R); // (on the face, about at his chest)
            S.impact = 0;
            return finish('grab');
          }
          if (into > 0) speed = Math.min(speed, 3);
        } else if (into > 0.3) speed *= 1 - into * 0.6;
      }
      gy = W.groundY(p.x, p.z, Math.max(from, p.y), foot);
      if (p.y <= gy) return landed();
      if (i % 3 === 0) put();
      if (i > 600) break;
    }
    S.at.copy(p);
    return finish('none');
  }

  // Draw the arc he'd fly and a ring where it ends: on the street or a roof, on a wall (he'll grab
  // on there) or just over a roof's edge (he'll haul himself up). Coming down on a roof or the
  // street, the splash disc shows what his slam will cover at that impact speed (brightest in the
  // middle, where it hits hardest).
  showLeap(L, hooks = null) {
    const S = this.simLeap(L, hooks), g = this.arc.geometry;
    g.attributes.position.needsUpdate = true;
    g.setDrawRange(0, S.count);
    g.computeBoundingSphere();
    this.arc.computeLineDistances();
    this.arc.visible = true;
    const r = this.arcRing, sp = this.splash, end = S.at, nrm = S.n, hook = S.kind === 'hook';
    // (gold while the leap is on course to Skyhook something)
    if (!this._arcCol) this._arcCol = [this.arc.material.color.clone(), this.arcRing.material.color.clone()];
    this.arc.material.color.copy(hook ? HOOK_COL : this._arcCol[0]);
    r.material.color.copy(hook ? HOOK_COL : this._arcCol[1]);
    r.visible = S.kind !== 'none';
    sp.visible = false;
    const charging = this.leapCharge < 1;
    let info = `Leap ${Math.round(this.leapCharge * 100)}%${charging ? ' (hold to charge)' : ''}`;
    if (hook) {
      // the ring hangs around the target in the air, facing the camera
      r.position.copy(end);
      r.lookAt(G.camera.position);
      r.scale.setScalar((S.hook.radius + 0.8) * (1 + Math.sin(this.st.t * 14) * 0.12));
    } else if (r.visible) {
      r.position.copy(end).addScaledVector(nrm, 0.08);
      r.lookAt(end.x + nrm.x, end.y + nrm.y, end.z + nrm.z);
      r.scale.setScalar(this.radius * (1 + Math.sin(this.st.t * (6 + 10 * this.leapCharge)) * 0.07));
    }
    // the HUD reticle: gold on what this leap will catch, dim on anything else in the air nearby
    let mark = null, markMode = null;
    if (hook) { mark = G.enemies.center(S.hook, _v2); markMode = 'lock'; }
    else if (hooks?.length) {
      let bd = Infinity;
      for (const h of hooks) { const c = G.enemies.center(h.e, _v3), d = c.distanceTo(this.pos); if (d < bd) { bd = d; mark = _v2.copy(c); } }
      markMode = 'near';
    }
    G.hud.setHook(mark && this.screenOf(mark), markMode);
    if (hook) info += ` · SKYHOOK! He'll catch ${S.hook.rival != null ? 'him' : 'it'} in the air and drag ${S.hook.rival != null ? 'him' : 'it'} down`;
    else if (S.kind === 'land') {
      if (S.impact > LEAP.slam) {
        const Q = quadSlam(S.impact);
        sp.visible = true;
        sp.position.copy(end).setY(end.y + 0.05);
        sp.rotation.set(-Math.PI / 2, 0, 0);
        sp.scale.setScalar(Q.r);
        info += ` · slam ×${Q.k.toFixed(1)}: ${Math.round(Q.dmg)} damage in the middle, half at the edge, ${Q.r.toFixed(0)} m radius`;
      } else info += ' · soft landing';
    } else if (S.kind === 'grab') info += ' · grabs the wall';
    else if (S.kind === 'mantle') info += ' · hauls himself onto the roof';
    // did the crosshair's spot come within reach? (a wall target is where his chest will be)
    const T = L.T;
    // (hauled over the edge: on target if it was the roof or the top of that wall)
    const H = this.height, mant = S.kind === 'mantle';
    const hit = T && S.kind !== 'none' && Math.hypot(end.x - T.x, end.z - T.z) < (mant ? 3.5 : 2.5) &&
      (mant ? T.y > end.y - 1.5 * H && T.y < end.y + 1 : Math.abs((S.kind === 'grab' ? end.y - H * 0.6 : end.y) - T.y) < 2.5);
    if (hook) { /* (the crosshair's spot doesn't matter: he never gets there) */ }
    else if (hit) info += ' · on target';
    else if (T && L.exact) info += ' · something is in the way';
    else if (T && charging) info += ' · keep charging to reach the crosshair';
    else if (hooks?.length) info += ' · lead a target in the air to SKYHOOK it';
    this._leapInfo = info;
    G.hud.setLeap(this.leapCharge, L.reach, hook);
  }
  // where a point in the world is on screen (px), or null behind the camera
  screenOf(p) {
    const v = _v3.copy(p).project(G.camera);
    if (v.z > 1) return null;
    return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight };
  }

  leapTo(L) {
    const c = this.cling;
    if (c) {
      const hands = this.handsOnWall(new V3());
      G.fx.emit('norm', hands, { add: false, count: 22, color: 0x8a8478, spread: 5, up: 2, life: [0.6, 1.2], size: [0.14, 0.32], grav: -20, drag: 0.3 });
      G.fx.dust(hands, 12, 1.6);
      G.audio.play('land');
    } else {
      G.fx.dust(new V3(this.pos.x, this.pos.y + 0.2, this.pos.z), 14, 2);
      G.fx.decal('crater', this.pos.x, this.pos.z, 2.5, 20, undefined, 1, { y: this.pos.y });
    }
    this.cling = null; this.clingCd = 0.35;
    this.leaping = true; this.onGround = false; this.plunge = false; this.leapExact = L.exact;
    this.vel.y = L.vy; this.speed = L.speed;
    this.moveYaw = this.facing = L.yaw;
    this.vel.x = Math.sin(L.yaw) * L.speed; this.vel.z = Math.cos(L.yaw) * L.speed;
    G.audio.play('whoosh');
    G.fx.shake(0.25 + 0.3 * this.leapCharge);
  }

  // ------------------------------------------------------------------ Quadbrute's Skyhook
  // Mid-leap, anything in the air within arm's reach gets caught: a flying robot, or a rival off
  // the ground (Cinderskull on his jets, Velocirazor up a wall, another Quadbrute mid-leap). He
  // wraps it up and they both come down hard. A robot rides down in his fists and is piledriven
  // into the street; a rival's own machine is told to drop him out of the sky ('yank': no jets
  // for a moment), and he takes the crash when Quadbrute lands.
  // can Skyhook catch it? (in the air: a flying robot, or a rival off the ground; no bosses)
  hookable(e) {
    if (e.dead || e.grabbed || (e.boss && e.rival == null)) return false;
    if (e.rival != null) return e.pos.y > G.world.groundY(e.pos.x, e.pos.z, e.pos.y + 0.5) + 1.2;
    // (e.launched: a ground robot thrown into the air by another alien's move, till it lands)
    return !!e.flying || !!e.launched;
  }
  canSkyhook() { return this.form === 'quad' && !this.held && !this.skyhook && this.ready('skyhook'); }
  trySkyhook() {
    if (!this.leaping || this.onGround || this.cling || !this.canSkyhook()) return;
    const E = G.enemies, c = this.center(_v3);
    let best = null, bd = Infinity;
    for (const e of E.list) {
      if (!this.hookable(e)) continue;
      const d = E.center(e, _v2).distanceTo(c) - e.radius;
      // (a little more reach than the preview counts on, so a gold preview always catches)
      if (d < this.radius + SKYHOOK_REACH + 0.5 && d < bd) { bd = d; best = e; }
    }
    if (best) this.skyhookGrab(best);
  }
  // The airborne foes in range while he aims, with how fast each is moving (frame to frame), so
  // the preview can tell whether the leap will meet one where it's going to be.
  trackHookTargets(dt) {
    const E = G.enemies, list = this._hookList || (this._hookList = []), vel = this._hookVel || (this._hookVel = new Map());
    list.length = 0;
    for (const e of E.list) {
      if (!this.hookable(e) || e.pos.distanceTo(this.pos) > 70) { vel.delete(e); continue; }
      let v = vel.get(e);
      if (!v) vel.set(e, (v = { p: e.pos.clone(), v: new V3() }));
      else if (dt > 0) { _v.subVectors(e.pos, v.p).divideScalar(dt); if (_v.lengthSq() < 60 * 60) v.v.lerp(_v, 0.35); v.p.copy(e.pos); }
      list.push({ e, v: v.v });
    }
    return list;
  }
  skyhookGrab(e) {
    const E = G.enemies, rival = e.rival != null;
    this.cool('skyhook');
    E.damage(e, 20, { stun: 1 });
    if (!rival && !e.dead) { E.grab(e); this.held = { kind: 'enemy', ref: e }; this.st.holding = 'enemy'; }
    else if (rival) G.mp?.yank(e.rival, this.pos);
    // he hoists it up (a moment's hang at the top), then both of them come down hard
    this.plunge = true; this.leaping = true;
    this.vel.y = 3;
    this.speed *= 0.5;
    // ...with some flair on the way (SKY_MOVES; none if it's too short a drop to fit one in)
    const g = GRAV * 2.2, h = Math.max(0.1, this.pos.y - G.world.groundY(this.pos.x, this.pos.z, this.pos.y));
    const tf = (this.vel.y + Math.sqrt(this.vel.y * this.vel.y + 2 * g * h)) / g;
    const opts = this.speed > 5 ? ['flip', 'corkscrew'] : ['spin', 'barrel'];
    const move = h < 2.5 ? null : SKY_MOVES[G.skyMove] ? G.skyMove : opts[Math.random() * 2 | 0];
    this.skyhook = { e, rival, tg: 0, tf, move };
    // the main event, as a cutscene: letterbox, time all but stops, the shot side-on
    G.skycut.start(this, e, rival);
    // (effects play out in slow motion with the camera in close: kept small, or they white out
    // the very moment they're there to show)
    const at = E.center(e, new V3());
    G.fx.ring(at, 0xffd27a, 0.6, 4, 0.3, { vertical: true, lookAt: G.camera.position, intensity: 0.8 });
    G.fx.sparks(at, 0xffd080, 16, 10);
    G.fx.emit('add', at, { count: 12, color: 0xffe0a0, spread: 6, life: [0.2, 0.45], size: [0.08, 0.18], intensity: 1.2, drag: 1.5 });
    G.fx.shake(0.7);
    G.audio.play('punch'); G.audio.play('grab'); G.audio.play('clap', 0.5);
    G.hud.flash('#fff1c4', 0.3, 0.2);
  }
  skyhookLand() {
    const s = this.skyhook, E = G.enemies, e = s.e;
    this.skyhook = null;
    const fd = this.facingDir(new V3());
    let after = null;
    if (!s.rival) {
      if (this.held?.ref === e) { this.held = null; this.st.holding = null; }
      if (!e.dead) {
        const g = this.pos.clone().addScaledVector(fd, 2);
        E.pile(e, g.setY(G.world.groundY(g.x, g.z, this.pos.y + 1)));
        G.fx.decal('crater', g.x, g.z, 3, 30, undefined, 1, { y: g.y });
        // it stays jammed head-first in the street for the slam's shot, and takes the blow as the
        // cutscene hands back (its blast, slowed down right in front of the camera, whited it out)
        after = () => { if (!e.dead) E.damage(e, 45, {}); };
      }
    } else {
      // the rival is driven into the street in front of him: put down there on this screen (held
      // there a moment, until his own machine's updates catch up) and his machine told to do the same
      const g = this.pos.clone().addScaledVector(fd, 2.2);
      g.y = G.world.groundY(g.x, g.z, this.pos.y + 1);
      const r = G.mp?.remotes.get(e.rival);
      if (r && !r.down) { r.carried = false; r.pos.copy(g); r.pinT = 0.5; }
      G.mp?.hookSlam(e.rival, g);
      G.fx.decal('crater', g.x, g.z, 3, 30, undefined, 1, { y: g.y });
      if (!e.dead) E.damage(e, 30, { knock: fd.clone().multiplyScalar(3) });
    }
    // and the finish: a hit-stop on impact (the cutscene's), the street caves in, the title card
    G.skycut.slam(s.rival, after);
    this.startAtk('smash', 0.5); this.atkTime = 0.22; // (all four fists already driven into the street)
    const p = new V3(this.pos.x, this.pos.y + 0.3, this.pos.z), at = p.clone().addScaledVector(fd, 2);
    G.fx.decal('crater', at.x, at.z, 8, 40, undefined, 1, { y: this.pos.y });
    G.fx.ring(p, 0xffd27a, 1, 18, 0.7, { intensity: 1.1 });
    G.fx.ring(p, 0xffffff, 0.5, 11, 0.45, { intensity: 0.8 });
    G.fx.dust(p, 5, 2.4);
    G.fx.emit('norm', p, { add: false, count: 30, color: 0x6e6a62, spread: 12, up: 9, life: [0.6, 1.2], size: [0.12, 0.3], grav: -26, drag: 0.2 });
    G.world.glassShatter(p, 16);
    G.fx.shake(1.8);
    G.hud.flash('#ffffff', 0.35, 0.25);
    G.audio.play('explode'); G.audio.play('punch'); G.audio.play('land');
  }

  // Mid-Skyhook: the flip or spin (about his middle, not his feet), and what he caught held up
  // over his head through it. After the model's pose is set.
  skyhookPose(m) {
    const s = this.skyhook, H = this.height, hc = H * 0.5;
    const mv = SKY_MOVES[s.move], f = mv ? ss01(0.12, 0.92, s.tg / s.tf) * TAU : 0;
    const pitch = mv ? f * mv[0] : 0, spin = mv ? f * mv[1] : 0, roll = mv ? f * mv[2] : 0;
    const yaw = this.facing + spin;
    this.st.hkP = pitch; this.st.hkY = spin; this.st.hkR = roll; // (sent on: everyone else sees it too)
    skyPose(m, this.pos, H, pitch, yaw, roll);
    const piv = _v.set(this.pos.x, this.pos.y + hc, this.pos.z);
    const e = s.e;
    if (s.rival) {
      // a rival rides down in his fists too (on this screen: his own machine pins him to this
      // Quadbrute as it sees him, Player.updateCarried, until the slam lets him go)
      const r = G.mp?.remotes.get(e.rival);
      if (r && !r.down) {
        carryPose(this.pos, H, pitch, yaw, r.height, r.carry || (r.carry = carrySlot()), roll);
        r.carried = true;
        r.pos.copy(r.carry.p);
      }
    } else if (this.held?.ref === e && !e.dead) {
      const eh = (e.height || 1.6) * 0.5;
      e.pos.copy(piv).add(_v2.set(0, H + 0.5 + eh - hc, 0.4).applyEuler(m.root.rotation));
      e.pos.y -= eh;
      e.yaw = yaw + Math.PI;
    }
  }

  // A rival Quadbrute's Skyhook caught this player in the air (by: that player's id). He's
  // helpless in its fists until it lands: pinned to it as this machine sees it (updateCarried),
  // flipped or spun with it, then slammed into the street when its machine says so (slammed).
  // Watched as a cutscene of his own (at full speed: the Quadbrute's slow motion already shows in
  // how it moves).
  yanked(by) {
    const r = G.mp?.remotes.get(by);
    if (this.down || G.ult?.active || !r || r.down) return;
    if (this.cling) this.letGo();
    this.dropHeld(true);
    if (this.vortex) this.endVortex();
    this.wallRun = null; this.flying = false; this.dash = null; this.plunge = false; this.leaping = false;
    if (this.leapAim) { this.leapAim = false; this.hideLeap(); }
    if (this.skyhook) this.skyhook = null; // (two Quadbrutes: the one that caught the other wins)
    this.raying = false; this.rayMesh.visible = false; this.prism = false;
    this.stopLoops();
    this.vel.set(0, 0, 0); this.speed = 0; this.knockV.set(0, 0, 0); this.onGround = false;
    this.grounded = 2;
    this.carried = { by, t: 0, low: 0 };
    this.updateCarried(0);
    G.skycut.finish();
    G.skycut.start(this, null, true, { victim: r });
    G.fx.shake(0.8);
    G.audio.play('punch'); G.audio.play('grab');
    G.hud.flash('#ffd27a', 0.5, 0.35);
  }
  // Thrown into the air by a rival's flair move (on this player's own machine: G.mp 'throw', or
  // called directly): launched at vy up (0: just let go where he is), no flying or wall-grabbing
  // until he lands, and the fall hurts — perM damage for each metre of drop past 3 m (from the
  // highest he got), up to max — and leaves him flat on his back for a moment. by: who threw him
  // (another player's id: credited with the knockout), name: what did it (for the toast).
  throwUp(vy, o = {}) {
    if (this.down || G.ult?.active) return;
    if (this.cling) this.letGo();
    this.wallRun = null; this.flying = false; this.dash = null; this.plunge = false; this.leaping = false;
    if (this.leapAim) { this.leapAim = false; this.hideLeap(); }
    if (this.vortex) this.endVortex();
    this.vel.y = vy; this.onGround = false;
    const t = this.thrown;
    this.thrown = { by: o.by ?? null, peak: Math.max(this.pos.y, t?.peak ?? -Infinity), perM: o.perM ?? 4, max: o.max ?? 90, name: o.name || '' };
    this.grounded = Math.max(this.grounded || 0, 30); // (until he lands: thrownLand)
  }
  thrownLand(gy) {
    const t = this.thrown;
    this.thrown = null;
    this.grounded = 0.6;
    const h = t.peak - gy, dmg = clamp((h - 3) * t.perM, 0, t.max);
    if (dmg < 1) return;
    if (t.by != null && G.mp) { G.mp.lastHitBy = t.by; G.mp.lastHitT = G.time; }
    this.hurt(dmg, 'fall', { pvp: t.by != null });
    this.dazed = DAZE * clamp(h / 15, 0.5, 1); this.grounded = Math.max(this.grounded, this.dazed);
    G.fx.decal('crater', this.pos.x, this.pos.z, 2.5, 25, undefined, 1, { y: gy });
    G.fx.dust(new V3(this.pos.x, gy + 0.2, this.pos.z), 10, 1.4);
    G.fx.shake(Math.min(1.4, 0.4 + h / 25));
    G.audio.play('land'); G.audio.play('punch');
    G.hud.flash('#ffffff', 0.3, 0.25);
    G.hud.toast(`${t.name ? t.name + ': ' : ''}a ${Math.round(h)} m fall · ${Math.round(dmg)} damage`, 1.6);
  }
  updateCarried(dt) {
    const c = this.carried, r = G.mp?.remotes.get(c.by);
    c.t += dt;
    // it's back on the ground but no slam came (its Skyhook was cut short), or it's gone: let go
    if (r && r.seen && !r.st.air) c.low += dt; else c.low = 0;
    if (!r || r.down || c.t > 6 || c.low > 0.5) { this.dropCarried(); return; }
    carryPose(r.pos, r.height, r.st.hkP || 0, r.facing + (r.st.hkY || 0), this.height, CARRY, r.st.hkR || 0);
    this.pos.copy(CARRY.p);
    this.vel.set(0, 0, 0); this.speed = 0; this.onGround = false;
  }
  dropCarried() {
    this.carried = null;
    this.vel.y = -8; this.onGround = false;
    G.skycut.finish();
  }
  // ...and its machine says it landed: driven into the street at p
  slammed(p) {
    if (!this.carried) return;
    const tackled = !!this.carried.grip;
    this.carried = null;
    G.skycut.slam(true);
    if (tackled) {
      // Cinderskull's Hellfire Tackle: slammed into the wall in a ball of fire, in slow motion
      G.fx.explosion(_v.set(p[0], p[1] + 1, p[2]), 1.6);
      G.fx.sparks(_v, 0xffc060, 16, 10);
      G.slowmo = { k: 0.12, hold: 0.45, ease: 0.7 };
      G.hud.banner('HELLFIRE TACKLE!', 'Slammed into the wall', 1.6, '#ff8a2a');
      G.audio.play('explode');
    }
    this.pos.set(p[0], G.world.groundY(p[0], p[2], p[1] + 1), p[2]);
    G.world.resolveCircle(this.pos, this.radius, G.crystals.colliders());
    this.pos.y = G.world.groundY(this.pos.x, this.pos.z, this.pos.y + 1);
    this.vel.set(0, 0, 0); this.speed = 0; this.onGround = true;
    this.dazed = DAZE; this.grounded = Math.max(this.grounded || 0, DAZE);
    G.fx.shake(1.6);
    G.audio.play('land'); G.audio.play('punch');
    G.hud.flash('#ffffff', 0.4, 0.3);
  }

  // ------------------------------------------------------------------ Shardjaw's Spire Launch
  // A crystal spike erupts under a robot or rival in front of him and throws it high into the air
  // (spireLaunch). At the top, the main event as a cutscene (the Skyhook's, framed on what he threw
  // up): time all but stops while a ring of shards fires in on it (spireCut), then the fall and a
  // burst of crystal where it lands (spireSlam). A robot is thrown here (Enemies.launch; in co-op
  // by the host); a rival by his own machine ('throw', then 'spire': Player.throwUp, spireLofted),
  // which hangs him at the top, plays his own cutscene and deals his fall damage. Either can be
  // Skyhooked out of the air on the way.

  // the one he'd throw: under the crosshair, else the nearest to it in front of him
  spireTarget() {
    const E = G.enemies, W = G.world, a = this.aim, fd = this.aimFlat();
    const ok = (e) => !e.dead && !e.grabbed && !e.launched && (e.rival != null || (!e.boss && !e.flying)) &&
      e.pos.distanceTo(this.pos) < SPIRE.range && (e.pos.x - this.pos.x) * fd.x + (e.pos.z - this.pos.z) * fd.z > 0 &&
      e.pos.y - W.groundY(e.pos.x, e.pos.z, e.pos.y + 0.5) < 3; // (on the ground, or near it)
    if (a.target && ok(a.target)) return a.target;
    let best = null, ba = 0.3;
    const c = new V3(), c2 = new V3();
    for (const e of E.list) {
      if (!ok(e)) continue;
      E.center(e, c).sub(a.origin);
      const d = c.length();
      if (d < 1) continue;
      const ang = Math.acos(clamp(c.dot(a.dir) / d, -1, 1));
      if (ang < ba && !W.lineBlocked(a.origin, E.center(e, c2))) { ba = ang; best = e; }
    }
    return best;
  }

  spireLaunch(e) {
    const E = G.enemies, W = G.world, rival = e.rival != null;
    this.cool('spire');
    this.startAtk('spire', 0.7);
    const yaw = Math.atan2(e.pos.x - this.pos.x, e.pos.z - this.pos.z);
    this.facing = yaw;
    const base = new V3(e.pos.x, W.groundY(e.pos.x, e.pos.z, e.pos.y + 0.5), e.pos.z);
    G.crystals.spire(base, this.pos);
    G.fx.decal('crater', base.x, base.z, 3.5, 30, undefined, 1, { y: base.y });
    G.fx.dust(base.clone().setY(base.y + 0.2), 16, 2.2, 0x6d8a70);
    G.fx.ring(base.clone().setY(base.y + 0.2), 0x7affb0, 0.5, 6, 0.45, { intensity: 1.4 });
    G.fx.emit('add', base.clone().setY(base.y + 2), { count: 40, color: 0x5affa0, spread: 7, up: 10, life: [0.3, 0.7], size: [0.1, 0.22], intensity: 2.5, drag: 1 });
    G.fx.light(base.clone().setY(base.y + 3), 0x39ff7a, 50, 22, 0.5);
    W.smash(base, 2);
    G.fx.shake(0.6);
    G.hud.flash('#7affb0', 0.25, 0.2);
    G.audio.play('spireRise'); G.audio.play('crystal');
    E.aoe(base.clone().setY(base.y + 1), 2.8, 10, { exclude: e, knock: 9, up: 6 }); // (anyone else at its foot)
    E.damage(e, SPIRE.spike, { stun: 1 });
    if (e.dead) return; // (the spike alone finished it)
    if (rival) {
      G.mp?.throwRival(e.rival, SPIRE.vy, { perM: SPIRE.perM, max: SPIRE.max, name: 'Spire Launch' });
      G.mp?.spire(e.rival, SPIRE.hangRival);
    } else E.launch(e, SPIRE.vy, G.mp?.coop ? SPIRE.hangCoop : SPIRE.hangSolo);
    this.spire = { e, rival, yaw, g0: base.y, phase: 'rise', t: 0, ct: 0, cards: null, stolen: false };
  }

  // every frame (before gravity): the aim, the cutscene's colours, and the move from either end
  spireTick(dt, canAct) {
    if (this.spireAim && (!canAct || this.form !== 'shard')) { this.spireAim = false; G.hud.setHook(null); }
    // (the cutscene's title card goes crystal green for this move)
    const green = G.skycut.active && !!G.skycut.cards?.spire;
    if (green !== !!this._spireCss) { this._spireCss = green; G.skycut.el.root.classList.toggle('spire', green); }
    if (this.lofted) this.loftTick(dt);
    const S = this.spire;
    if (!S) return;
    S.t += dt;
    const e = S.e, r = S.rival ? G.mp?.remotes.get(e.rival) : null;
    const gone = e.dead || (S.rival && (!r || r.down));
    if (S.phase === 'rise') {
      // up to the top, as this machine sees it (a rival's own machine throws him: a little later)
      const vy = S.rival ? (r?.nv.y ?? 0) : e.net ? e.net.v.y : e.kv.y;
      const up = e.pos.y - S.g0, late = S.t > SPIRE.vy / GRAV + 0.8;
      if (gone || (late && up < 2)) { this.spire = null; return; } // (it never left the ground)
      if ((S.t > 0.2 && vy <= 1.5 && up > 3) || late) this.spireCut(S);
      return;
    }
    S.ct += dt;
    if (!G.skycut.active || G.skycut.cards !== S.cards) { this.spire = null; return; } // (the shot was cut short)
    if (gone) { this.spireSlam(S, true); return; }
    if (e.grabbed) S.stolen = true; // (a teammate's Skyhook caught it)
    const p = r ? r.np : e.pos;
    if (S.ct > 0.1 && p.y - G.world.groundY(p.x, p.z, p.y + 0.5) < 0.4) this.spireSlam(S, false);
  }

  // At the top: the cutscene, and the ring of shards round it firing in all at once (in its slow
  // motion they creep in over the hang)
  spireCut(S) {
    const e = S.e, E = G.enemies, rival = S.rival;
    S.phase = 'cut'; S.ct = 0;
    S.cards = { spire: true, catch: ['SPIRE LAUNCH!', rival ? 'Skewered into the sky' : 'Run through and thrown to the sky'],
      slam: ['SHATTERFALL!', rival ? 'Down off the top of the spire' : 'Back to earth in pieces'] };
    G.skycut.start(this, e, rival, { subject: spireSubject(e, S.yaw), cards: S.cards, sound: ['spireRing', 'spireSlam'], live: () => this.spire === S });
    this.startAtk('spireUp', 0.9);
    // (on edge to the shot: in the plane of his heading and straight up, wobbling across it)
    const c = E.center(e, new V3()), f = dirFromYaw(S.yaw, new V3()), side = G.skycut.side;
    for (let k = 0; k < SPIRE.ring; k++) {
      const a = (k / SPIRE.ring) * TAU + 0.2;
      const d = new V3().copy(f).multiplyScalar(Math.cos(a)).addScaledVector(UP, Math.sin(a)).addScaledVector(side, 0.35 * Math.sin(2 * a)).normalize();
      const src = c.clone().addScaledVector(d, SPIRE.ringR);
      G.proj.spawn('shard', src, d.multiplyScalar(-SPIRE.ringV), { owner: 'player', dmg: SPIRE.shard, life: 1.2, scale: 2.2 });
      G.fx.emit('add', src, { count: 6, color: 0x7affb0, spread: 2, life: [0.2, 0.45], size: [0.08, 0.18], intensity: 2.5, drag: 2 });
    }
    G.fx.ring(c, 0x7affb0, 0.6, SPIRE.ringR, 0.5, { vertical: true, lookAt: c.clone().addScaledVector(side, 10), intensity: 1 });
    G.fx.light(c, 0x39ff7a, 40, 20, 0.6);
    G.fx.shake(0.5);
    G.hud.flash('#d8ffe8', 0.3, 0.2);
    G.audio.play('crystal');
  }

  // it came down (or was blown apart at the top: midair)
  spireSlam(S, midair) {
    const e = S.e, E = G.enemies, W = G.world, r = S.rival ? G.mp?.remotes.get(e.rival) : null;
    this.spire = null;
    if (midair) {
      S.cards.slam = ['SHATTERED!', S.rival ? 'Knocked out at the top of the spire' : 'Blown apart at the top of the spire'];
      G.skycut.slam(S.rival);
      return;
    }
    if (S.stolen) S.cards.slam = ['SPIRE + SKYHOOK!', 'A tag-team off the top of the spire'];
    // where it came down (a rival: where his own machine put him, held there on this screen a
    // moment, as the Skyhook does, so the slow motion doesn't leave him hanging over the crater)
    const p = (r ? r.np : e.pos).clone();
    p.y = W.groundY(p.x, p.z, p.y + 0.5);
    if (r) { r.pos.copy(p); r.pinT = 0.5; }
    let after = null;
    if (!S.stolen) {
      G.crystals.spikes(p, 10, 3);
      E.aoe(p.clone().setY(p.y + 1), 3.5, 20, { exclude: e, knock: 8, up: 5, stun: 0.5 });
      // (a robot takes the blow as the shot hands back, like the Skyhook's)
      if (!S.rival) after = () => { if (!e.dead) E.damage(e, SPIRE.slam, { stun: 1 }); };
    }
    G.skycut.slam(S.rival, after);
    G.fx.decal('crater', p.x, p.z, 4, 35, undefined, 1, { y: p.y });
    G.fx.ring(p.clone().setY(p.y + 0.3), 0x7affb0, 1, 10, 0.6, { intensity: 1.2 });
    G.fx.ring(p.clone().setY(p.y + 0.3), 0xffffff, 0.5, 6, 0.4, { intensity: 0.8 });
    G.fx.emit('norm', p.clone().setY(p.y + 0.5), { add: false, count: 26, color: 0x3fe08a, spread: 9, up: 8, life: [0.5, 1.1], size: [0.12, 0.28], grav: -24, drag: 0.3 });
    G.fx.dust(p, 6, 2);
    W.glassShatter(p, 10);
    G.fx.shake(1.4);
    G.hud.flash('#ffffff', 0.3, 0.22);
    G.audio.play('shatter'); G.audio.play('land');
  }

  // The victim's end: a rival Shardjaw's Spire Launch threw this player up (by: its player's id;
  // Player.throwUp, just before, launched him). At the top he hangs a moment, in a cutscene of his
  // own (at full speed: its slow motion is the Shardjaw's), tumbling while the shards hit him.
  spireLofted(by, hang) {
    const r = G.mp?.remotes.get(by);
    if (!this.thrown || this.down || this.carried || !r) return;
    this.dropHeld(true);
    this.raying = false; this.rayMesh.visible = false; this.prism = false;
    this.stopLoops();
    this.speed = 0; this.knockV.set(0, 0, 0);
    this.lofted = { by, t: 0, hang, hang0: hang, top: false, cards: null, dir: Math.random() < 0.5 ? 1 : -1 };
    G.fx.shake(0.6);
    G.hud.flash('#7affb0', 0.4, 0.3);
  }
  loftTick(dt) {
    const L = this.lofted;
    L.t += dt;
    // Skyhooked out of the air on the way: the Quadbrute's move now (its slam, not the fall)
    if (this.carried) { this.lofted = null; this.thrown = null; return; }
    if (!this.thrown || this.down) { // down (Player.thrownLand)
      this.lofted = null;
      if (L.cards && G.skycut.cards === L.cards) G.skycut.slam(true);
      return;
    }
    if (!L.top && this.vel.y <= 0.5) {
      L.top = true;
      const r = G.mp?.remotes.get(L.by);
      if (r && !(G.skycut.active && !G.skycut.victim)) {
        L.cards = { spire: true, catch: ['SPIRE LAUNCHED!', `${r.name} threw you to the sky`], slam: ['SHATTERFALL!', 'Down off the top of the spire'] };
        const facing = Math.atan2(this.pos.x - r.pos.x, this.pos.z - r.pos.z);
        const subject = { pos: this.pos, facing, radius: this.radius, height: this.height, center: (out) => this.center(out) };
        G.skycut.finish();
        G.skycut.start(this, null, true, { victim: r, subject, cards: L.cards, sound: ['spireRing', 'spireSlam'], live: () => this.lofted === L });
      }
    }
    // (hanging at the top: all but weightless)
    if (L.top && L.hang > 0) { L.hang -= dt; this.vel.y += GRAV * 0.95 * dt; }
  }
  // one slow backflip with a full twist, over by the end of the hang (sent on: hkP, hkY)
  loftPose(m) {
    const L = this.lofted, f = ss01(0, SPIRE.vy / GRAV + L.hang0, L.t);
    const pitch = -TAU * f, spin = L.dir * TAU * f;
    this.st.hkP = pitch; this.st.hkY = spin; this.st.hkR = 0;
    skyPose(m, this.pos, this.height, pitch, this.facing + spin, 0);
  }

  // ------------------------------------------------------------------ Shardjaw's gem sword
  // Sword mode (V / mouse wheel): LMB swings a three-hit combo (sweep, backhand, overhead
  // CLEAVER with knock-back). Blows go through Enemies.damage, so rivals in versus take them over
  // the network (Multiplayer.hitRival); st.sword and the swing's st.atk ('sw1'..'sw3') are synced
  // in the player state, so other players see the blade and the swings.
  setSword(on) {
    if (this.form !== 'shard' || on === this.sword) return;
    this.sword = on;
    this.swordHit = null;
    G.hud.setAbilities(on ? SWORD_ABILITIES : ABILITIES.shard);
    G.hud.toast(on ? 'SWORD MODE: LMB swings the gem sword.' : 'SHOOTING MODE: LMB fires shards.', 1);
    G.audio.play('crystal');
    G.fx.emit('add', this.center(), { count: 14, color: 0x7affb0, spread: 3, life: [0.2, 0.4], size: [0.06, 0.14], intensity: 2.5 });
  }
  swordSwing() {
    const fin = this.chainStep('sword'), step = this.chainI;
    this.cool('sword', fin ? 0.8 : 0.42);
    this.startAtk('sw' + step, fin ? 0.65 : 0.42);
    this.faceAim(99, 1);
    this.swordHit = { t: fin ? 0.27 : 0.11, step };
    // a step into the blow
    const fd = this.facingDir(_v);
    this.knockV.x += fd.x * (fin ? 7 : 4); this.knockV.z += fd.z * (fin ? 7 : 4);
    G.audio.play('whoosh');
  }
  swordStrike(step) {
    const E = G.enemies, fin = step === 3, fd = this.facingDir(new V3());
    const reach = fin ? 4.3 : 3.5, dmg = [26, 30, 55][step - 1] || 26;
    const mid = this.center(new V3());
    // the crescent the blade cut: horizontal sweeps, a vertical chop for the finisher
    const side = new V3(-fd.z, 0, fd.x);
    let prev = null;
    for (let i = 0; i <= 8; i++) {
      const a = (i / 8 - 0.5) * 2 * (fin ? 1.1 : 1.35), p = mid.clone();
      if (fin) p.addScaledVector(fd, Math.cos(a) * 2.6).y += Math.sin(a) * 2.6 + 0.4;
      else { const s = (step === 2 ? -1 : 1) * Math.sin(a) * 2.8; p.addScaledVector(fd, Math.cos(a) * 2.8).addScaledVector(side, s).y -= 0.2; }
      if (prev) G.fx.beam(prev, p, fin ? 0xd8fff0 : 0x7affb0, fin ? 0.24 : 0.16, 0.18);
      prev = p;
    }
    let n = 0;
    for (const e of E.list.slice()) {
      if (e.dead) continue;
      const dx = e.pos.x - this.pos.x, dz = e.pos.z - this.pos.z, d = Math.hypot(dx, dz);
      if (d > reach + e.radius) continue;
      if (d > e.radius + 0.8 && (dx * fd.x + dz * fd.z) / d < (fin ? 0.15 : 0.4)) continue; // (in front of him)
      const c = E.center(e, new V3());
      if (Math.abs(c.y - mid.y) > 3 + (e.height || 2) * 0.5) continue;
      const k = new V3(dx, 0, dz); if (k.lengthSq() < 1e-4) k.copy(fd); k.normalize();
      const o = fin ? { knock: k.multiplyScalar(26).setY(9), stun: 1.1 } : { knock: k.multiplyScalar(4).setY(1.5), stun: 0.3 };
      E.damage(e, dmg, o);
      G.fx.sparks(c, 0x7affb0, fin ? 22 : 10, fin ? 10 : 7);
      G.fx.emit('add', c, { count: fin ? 16 : 6, color: 0xd8ffe8, spread: 5, life: [0.2, 0.5], size: [0.06, 0.14], intensity: 2.5 });
      n++;
    }
    G.world.hitHydrants?.(mid.clone().addScaledVector(fd, 2), 1);
    G.audio.play(n ? 'punch' : 'whoosh');
    if (n) G.audio.play(fin ? 'shatter' : 'crystal');
    if (fin) {
      const c = this.pos.clone().addScaledVector(fd, 2.6);
      G.fx.ring(c.clone().setY(this.pos.y + 0.3), 0x7affb0, 0.5, 5, 0.4, { intensity: 1.2 });
      G.fx.dust(c, 8, 1.4, 0x6d8a70);
      G.fx.shake(n ? 0.5 : 0.3);
    } else if (n) G.fx.shake(0.15);
  }

  // ------------------------------------------------------------------ Velocirazor's Cyclone Lift
  // Hold RMB: he runs rings round a spot ahead of him, faster and faster (the bar under the
  // crosshair fills), a tornado building as he goes. Fully charged (CYC.charge s) it catches every
  // robot and rival within CYC.radius of its foot, lifts them up it and flings them sky-high (long
  // enough in the air for a Quadbrute to Skyhook them), to come down hard. Let go early and it just
  // blows out. Who holds what:
  //   * a robot: whichever machine owns it (this one, or the co-op host: Multiplayer.op 'cyclone'
  //     and 'cyfling') holds it in the funnel and watches it fall (cycTick), as far up as the lift
  //     has got (st.cyK of whoever does it); it's e.launched while in the air;
  //   * a rival (versus): his own machine holds him in the funnel the same way (cycloned, from
  //     G.mp.cyclone), and the fling is his Player.throwUp (G.mp.throwRival). On this screen he's
  //     pinned in the funnel (Remote.carried) till then.
  // The funnel is drawn on every screen from st: cyX/cyY/cyZ its foot, cyF built up, cyU blown away.
  liftable(e) {
    if (e.dead || e.grabbed || e.flying || e.lifted > 0 || LIFTS.has(e)) return false;
    const gy = G.world.groundY(e.pos.x, e.pos.z, e.pos.y + 0.5);
    if (e.rival != null) { const r = G.mp?.remotes.get(e.rival); return !!r && r.seen && !r.down && e.pos.y - gy < 3; }
    return !e.boss && e.pos.y - gy < 1.5;
  }
  tryCyclone() {
    if (!this.ready('cyclone') || this.cyclone || this.spinout > 0 || this.dash) return;
    if (!this.onGround || this.wallRun) return;
    const c = this.pos.clone().addScaledVector(this.facingDir(_v), 3.6);
    this.cyclone = { c, R: 3.6, a: Math.atan2(this.pos.z - c.z, this.pos.x - c.x), t: 0, ch: 0, k: 0, lift: false, ts: [], fxT: 0, ringT: 0 };
    this.funnel = { c: c.clone(), f: 0.1, u: 0 };
    this.st.cyK = 0;
    G.audio.play('cyclone');
  }
  // fully charged: it catches everyone round the funnel's foot
  catchCyclone() {
    const s = this.cyclone, c = s.c, E = G.enemies;
    s.lift = true;
    let n = 0;
    for (const e of E.list) {
      if (!this.liftable(e) || e.pos.distanceTo(c) > CYC.radius) continue;
      const rival = e.rival != null, a = n++ * 2.4, o = { x: Math.cos(a) * 1.3 * (n > 1), z: Math.sin(a) * 1.3 * (n > 1) };
      s.ts.push({ e, rival, o, held: e.pos.clone(), yaw: rival ? G.mp?.remotes.get(e.rival)?.facing ?? 0 : e.yaw });
      if (rival) G.mp?.cyclone(e.rival, c);
      else if (G.mp?.guest) G.mp.op('cyclone', e, c);
      else this.liftRobot(e, c, null, o);
      // (the catch never finishes a robot off: it has a fall to take)
      E.damage(e, rival ? CYC.dmg : clamp(e.hp - 1, 0, CYC.dmg), { stun: 1 });
    }
    G.fx.ring(new V3(c.x, c.y + 0.2, c.z), 0x9ad0ff, 0.5, CYC.radius, 0.45, { intensity: 1.2 });
    G.fx.shake(0.4);
    G.hud.flash('#cfe6ff', 0.25, 0.2);
    G.audio.play('cyclone');
    if (!n) { this.cool('cyclone', 2.5); this.endCyclone(); this.speed = 14; }
  }
  updateCyclone(dt) {
    const s = this.cyclone, c = s.c;
    s.t += dt;
    // (round and round, faster and faster, counter-clockwise)
    if (!s.lift) {
      s.ch = Math.min(1, s.t / CYC.charge);
      if (!Input.mouse[2]) {
        // let go before it's full: it just blows out
        this.cool('cyclone', 1.2);
        this.endCyclone();
        return;
      }
      G.hud.setLeap(s.ch, null, false, 'CYCLONE');
      if (s.ch >= 1) { this.catchCyclone(); if (!this.cyclone) return; }
    } else s.k = Math.min(1, (s.t - CYC.charge) / CYC.lift);
    s.a += lerp(9, 26, s.lift ? 1 : s.ch * s.ch) * dt;
    this.pos.x = c.x + Math.cos(s.a) * s.R; this.pos.z = c.z + Math.sin(s.a) * s.R;
    this.facing = this.moveYaw = Math.atan2(-Math.sin(s.a), Math.cos(s.a));
    // (running on the wind: no falling off a kerb or a roof's edge mid-lap)
    this.pos.y = Math.max(this.pos.y, c.y); this.vel.set(0, 0, 0);
    this.speed = 40;
    this.st.cyK = s.lift ? Math.max(0.001, s.k) : 0;
    this.st.cyC = s.lift ? 0 : s.ch;
    for (const t of s.ts) {
      const r = t.rival ? G.mp?.remotes.get(t.e.rival) : null;
      if (!r) continue;
      cycHoldAt(c, t.held, s.k, HOLD, t.o);
      r.carry = cycCarry(HOLD, r.height, t.yaw, r.carry || carrySlot());
      r.carried = true;
      r.pos.copy(r.carry.p);
    }
    this.cycFx(dt, s);
    if (s.lift && s.t >= CYC.charge + CYC.lift) this.cycFling();
  }
  // the funnel's dust, grit and wind (per game second, not per frame: in slow motion they'd pile up)
  cycFx(dt, s) {
    const c = s.c, k = s.lift ? 1 : s.ch * 0.6, fx = G.fx;
    for (s.fxT -= dt; s.fxT <= 0; s.fxT += 1 / 45) {
      const a = rand(0, TAU), y = rand(0, 1.5 + 6 * k), rr = 1.3 + y * 0.15, tx = -Math.sin(a), tz = Math.cos(a);
      fx.emit('norm', _v.set(c.x + Math.cos(a) * rr, c.y + y, c.z + Math.sin(a) * rr), { add: false, count: 1, color: 0x9a8f80, spread: 0.6, vel: { x: tx * 14, y: 5, z: tz * 14 }, life: [0.4, 0.8], size: [0.5, 1.1], grow: 1.8, alpha: 0.4, drag: 1 });
      if (Math.random() < 0.5) fx.emit('add', _v.set(c.x + Math.cos(a) * rr, c.y + y + 0.5, c.z + Math.sin(a) * rr), { count: 1, color: 0x9ad0ff, spread: 0.3, vel: { x: tx * 18, y: 7, z: tz * 18 }, life: [0.2, 0.4], size: [0.2, 0.35], intensity: 2, drag: 1.2 });
      if (Math.random() < 0.15) fx.emit('norm', _v.set(c.x, c.y + 0.3, c.z), { add: false, count: 1, color: 0x3a3630, spread: 3, vel: { x: tx * 10, y: 10, z: tz * 10 }, life: [0.6, 1.1], size: [0.1, 0.22], grow: 1, grav: -8, drag: 0.6 });
    }
    if ((s.ringT -= dt) <= 0) {
      s.ringT = 0.09;
      const y = rand(0.3, 1.5 + 5 * k), r0 = 1.3 + y * 0.13;
      fx.ring(_v.set(c.x, c.y + y, c.z), 0x9ad0ff, r0, r0 + 1.2, 0.3, { intensity: 0.8 });
    }
    G.world.vortex(c, 12, dt);
  }
  // ...and at the top: flung sky-high
  cycFling() {
    const s = this.cyclone, c = s.c;
    this.endCyclone();
    this.cool('cyclone');
    for (const { e, rival } of s.ts) {
      if (rival) G.mp?.throwRival(e.rival, CYC.vy, { perM: CYC.perM, max: CYC.max, name: 'Cyclone Lift' });
      else if (G.mp?.guest) G.mp.op('cyfling', e, CYC.vy);
      else this.flingRobot(e, CYC.vy);
    }
    // he peels off the ring with all his speed (and skids to a stop)
    this.speed = 30;
    this.startAtk('strike', 0.25);
    const foot = new V3(c.x, c.y + 0.25, c.z), top = new V3(c.x, c.y + CYC.height + 1, c.z);
    G.fx.ring(foot, 0xcfe6ff, 1, 15, 0.6, { intensity: 1.3 });
    G.fx.ring(foot, 0xffffff, 0.5, 8, 0.4, { intensity: 0.9 });
    G.fx.ring(top, 0x9ad0ff, 0.5, 4, 0.35, { intensity: 1.2 });
    G.fx.emit('add', top, { count: 26, color: 0x9ad0ff, spread: 3, vel: { x: 0, y: 34, z: 0 }, life: [0.25, 0.6], size: [0.2, 0.5], intensity: 2, drag: 0.6 });
    G.fx.dust(foot, 16, 2);
    G.fx.light(top, 0x9ad0ff, 22, 18, 0.45);
    G.world.blast(c, 16, 24);
    G.fx.shake(1.1);
    G.hud.flash('#e8f4ff', 0.3, 0.25);
    G.audio.play('cycloneLaunch');
  }
  endCyclone() {
    const s = this.cyclone;
    this.cyclone = null; this.st.cyK = 0; this.st.cyC = 0;
    G.hud.setLeap(null);
    for (const t of s?.ts || []) if (t.rival) { const r = G.mp?.remotes.get(t.e.rival); if (r) r.carried = false; }
    this.speed = 20;
  }

  // a robot this machine owns, caught in a funnel at c (by: the co-op guest doing it; null: this
  // player; o: where round the middle it rides)
  liftRobot(e, c, by = null, o = null) {
    if (!e || e.dead || e.grabbed || !c?.isVector3) return;
    FALLS.delete(e);
    if (!o) { const a = (e.id || 0) * 2.4; o = { x: Math.cos(a) * 1.3, z: Math.sin(a) * 1.3 }; }
    LIFTS.set(e, { c: c.clone(), by, k: 0, off: 0, from: e.pos.clone(), yaw: e.yaw, last: G.rtime || 0, o });
  }
  // ...flung up at vy: e.launched (a Skyhook can catch it) till it comes down and takes the fall
  flingRobot(e, vy, by = null) {
    const h = LIFTS.get(e);
    LIFTS.delete(e);
    if (!e || e.dead || e.grabbed) return;
    e.lifted = 0; e.launched = true;
    e.kv.set(rand(-1.5, 1.5), clamp(vy, 0, 60), rand(-1.5, 1.5));
    e.stun = Math.max(e.stun, 3);
    FALLS.set(e, { peak: e.pos.y, t: 0, by: h?.by ?? by });
  }

  // Every frame, in any form: the robots this machine holds in a funnel or watches fall, and the
  // funnels to draw (his own, and other players').
  cycTick(dt) {
    const E = G.enemies, W = G.world, st = this.st;
    for (const [e, h] of LIFTS) {
      // how far up: his own lift's, or (co-op host) that of the guest doing it
      let src = 0;
      if (h.by == null) src = this.cyclone?.lift ? Math.max(0.001, this.cyclone.k) : 0;
      else { const r = G.mp?.remotes.get(h.by); src = r && !r.down ? r.st.cyK || 0 : 0; }
      h.off = src > 0 ? 0 : h.off + dt;
      // let go (it just drops): gone, grabbed, the lift over with no fling, or this machine stopped
      // running him a while (down, an ultimate)
      if (e.dead || e.grabbed || h.off > 0.5 || (G.rtime || 0) - h.last > 0.5) { LIFTS.delete(e); continue; }
      h.last = G.rtime || 0;
      if (src > 0) h.k = h.by == null ? src : Math.max(h.k, damp(h.k, src, 12, dt));
      cycHoldAt(h.c, h.from, h.k, HOLD, h.o);
      e.pos.copy(HOLD.p); e.yaw = h.yaw + HOLD.spin;
      e.lifted = 0.25; e.kv.set(0, 0, 0); e.stun = Math.max(e.stun, 0.6); e.caged = null;
    }
    for (const [e, f] of FALLS) {
      if (e.dead) { FALLS.delete(e); continue; }
      if (e.grabbed) { e.launched = false; FALLS.delete(e); continue; } // (Skyhooked: its slam instead)
      f.t += dt; f.peak = Math.max(f.peak, e.pos.y);
      const gy = W.groundY(e.pos.x, e.pos.z, e.pos.y + 0.5);
      if (!(e.kv.y === 0 && e.pos.y <= gy + 0.05) && f.t < 8) continue;
      FALLS.delete(e); e.launched = false;
      const h = f.peak - gy, dmg = clamp((h - 3) * CYC.robotPerM, 0, CYC.robotMax);
      G.fx.decal('crater', e.pos.x, e.pos.z, 2.4, 25, undefined, 1, { y: gy });
      G.fx.dust(_v.set(e.pos.x, gy + 0.2, e.pos.z), 12, 1.4);
      G.fx.sparks(E.center(e, _v2), 0xffc060, 12, 8);
      G.audio.play('land', 0.08); G.audio.play('punch', 0.08);
      if (this.pos.distanceTo(e.pos) < 25) G.fx.shake(0.35);
      // (a guest's robot: its fall counts toward his combo and ultimate, not the host's)
      if (dmg >= 1) E.damage(e, dmg, { stun: 1.5, trip: 1.5, net: f.by != null });
    }
    // (Skyhooked out of the funnel, or landed: the tumble's over)
    if (this.carried) this.cycHold = null;
    if (this.cycSpin && (this.onGround || this.carried)) this.cycSpin = 0;
    const fu = this.funnel;
    if (fu) {
      if (this.cyclone) fu.f = this.cyclone.lift ? 1 : 0.1 + 0.9 * this.cyclone.ch;
      else fu.u = Math.min(1, fu.u + dt / CYC.fade);
      if (fu.u >= 1) { this.funnel = null; st.cyF = 0; }
      else {
        st.cyX = fu.c.x; st.cyY = fu.c.y; st.cyZ = fu.c.z; st.cyF = fu.f; st.cyU = fu.u;
        Funnel.show('me', fu.c.x, fu.c.y, fu.c.z, fu.f, fu.u, G.time);
      }
    }
    // other players' funnels (smoothed: their state comes 20 times a second)
    if (G.mp) for (const r of G.mp.remotes.values()) {
      const s = r.st, sm = r.cySm || (r.cySm = { f: 0, u: 0 });
      if (!(s.cyF > 0) || r.down) { sm.f = sm.u = 0; continue; }
      sm.f = damp(sm.f, s.cyF, 10, dt);
      sm.u = (s.cyU || 0) > sm.u ? damp(sm.u, s.cyU, 10, dt) : s.cyU || 0;
      Funnel.show(r.id, s.cyX, s.cyY, s.cyZ, sm.f, sm.u, G.time);
    }
  }

  // A rival Velocirazor's Cyclone Lift caught this player (by: his id; c: the funnel's foot,
  // [x, y, z]). Like a Skyhook (yanked): helpless, held in the funnel by this machine
  // (updateCycHold) as far up as the Velocirazor's lift has got (his st.cyK), till he's flung
  // (Player.throwUp, from G.mp.throwRival). Watched as a cutscene of his own.
  cycloned(by, c) {
    const r = G.mp?.remotes.get(by);
    if (this.down || G.ult?.active || !r || r.down || this.carried) return;
    if (this.cling) this.letGo();
    this.dropHeld(true);
    if (this.vortex) this.endVortex();
    this.wallRun = null; this.flying = false; this.dash = null; this.plunge = false; this.leaping = false;
    if (this.leapAim) { this.leapAim = false; this.hideLeap(); }
    this.skyhook = null; this.cyclone = null; this.st.cyK = 0; // (caught mid-move of his own: it's off)
    this.raying = false; this.rayMesh.visible = false; this.prism = false;
    this.stopLoops();
    this.vel.set(0, 0, 0); this.speed = 0; this.knockV.set(0, 0, 0); this.onGround = false;
    this.grounded = Math.max(this.grounded || 0, 2);
    this.cycSpin = 0;
    const foot = new V3(c[0], c[1], c[2]);
    this.cycHold = { by, c: foot, from: this.pos.clone(), k: 0, off: 0, t: 0, last: G.rtime || 0, th: this.thrown, spin: 0, pitch: 0, roll: 0 };
    this.cycHold.o = { x: 0, z: 0 };
    G.hud.toast(`${r.name} whipped up a tornado round you!`, 1.5);
    G.fx.shake(0.5);
    G.audio.play('whoosh');
    G.hud.flash('#cfe6ff', 0.4, 0.3);
  }
  updateCycHold(dt) {
    const h = this.cycHold, r = G.mp?.remotes.get(h.by);
    // flung (thrown since he was caught): off up into the sky, still tumbling
    if (this.thrown && this.thrown !== h.th) {
      this.cycHold = null;
      this.cycSpin = 16;
      G.fx.shake(0.9);
      G.hud.flash('#e8f4ff', 0.35, 0.3);
      return;
    }
    const src = r && !r.down ? r.st.cyK || 0 : 0;
    h.off = src > 0 ? 0 : h.off + dt;
    h.t += dt;
    // the lift fell through with no fling (he was knocked out, left; or this machine stopped
    // running a while): dropped from wherever he was
    if (!r || r.down || h.off > 0.5 || h.t > 12 || (G.rtime || 0) - h.last > 0.5) {
      this.cycHold = null;
      this.vel.y = -2; this.onGround = false;
      return;
    }
    h.last = G.rtime || 0;
    if (src > 0) h.k = Math.max(h.k, damp(h.k, src, 12, dt));
    cycHoldAt(h.c, h.from, h.k, HOLD, h.o);
    this.pos.copy(HOLD.p);
    h.spin = HOLD.spin; h.pitch = HOLD.pitch; h.roll = HOLD.roll;
    this.vel.set(0, 0, 0); this.speed = 0; this.onGround = false;
  }
  // After the model's pose is set: him running rings round the funnel, leaning in; or the one it
  // holds, spun round and tipped over (and still tumbling a while once flung). hkP/hkY/hkR are
  // sent on, so everyone else sees it too.
  cyclonePose(m, dt) {
    const st = this.st;
    if (this.cyclone) {
      st.hkP = 0; st.hkY = 0;
      st.hkR = lerp(0.2, 0.5, this.cyclone.lift ? 1 : this.cyclone.ch);
    } else if (this.cycHold) {
      const h = this.cycHold;
      st.hkP = h.pitch; st.hkY = h.spin; st.hkR = h.roll;
    } else {
      st.hkY = (st.hkY || 0) + this.cycSpin * dt;
      this.cycSpin *= Math.exp(-1.3 * dt);
      if (this.cycSpin < 0.8) this.cycSpin = 0;
      st.hkP = (st.hkP || 0) * Math.exp(-2 * dt); st.hkR = (st.hkR || 0) * Math.exp(-2 * dt);
    }
    skyPose(m, this.pos, this.height, st.hkP, this.facing + st.hkY, st.hkR);
  }

  // ------------------------------------------------------------------ Cinderskull's grabs
  // Two ways he takes hold of someone (this.cgrab is the one in progress; g.e who, g.rival whether
  // that's another player):
  //   Sky Carry (E with someone right in front of him): he grabs them, and they go wherever he
  //     does: SPACE flies them up. E or RMB lets go, and they fall; the drop hurts by height. No time
  //     limit: what he carries fights back (a robot chips at him, a rival hits him: updateCarry,
  //     carryHit), so it's how much he can take.
  //   Hellfire Tackle (SHIFT, close and looking at someone): drags them sideways, very fast, along
  //     where the camera looks (updateTackle), up to TACKLE.range metres, at full speed. With a wall
  //     coming up (not a tree) he lets go and throws a fireball after them (cgToss): from there it's
  //     a cutscene, side-on and in slow motion, of them flying in on fire, slamming into it and
  //     exploding (cgBlast). No wall by max range: they explode there, in a short cinematic.
  // g.vc is the middle of what he has hold of, turned g.vp/g.vw/g.vr; cgPlace puts it there. A
  // robot is put there directly. Another player's stand-in is too, on this screen, and that
  // player's own machine is told he's caught (G.mp.cgrab) and from then on puts him there itself
  // from the numbers sent in st (cgx..cgr: updateGrip), so every screen agrees. It ends with a
  // 'hookslam' (the tackle's blast) or a 'throw' (Sky Carry lets go: his machine deals the fall).

  // can his grabs take hold of it? (robots but no bosses; another player who isn't down or already
  // in someone's grip)
  cgrabbable(e) {
    if (e.dead || e.grabbed || e.thrown) return false;
    if (e.rival != null) { const r = G.mp?.remotes.get(e.rival); return !!r && r.seen && !r.down && !r.carried; }
    return !e.boss;
  }
  // who is right in front of him: within reach (m, from his body) and toward where the camera
  // looks (cos of the angle, flat), or under the crosshair; the best placed one
  cgFront(reach, cos) {
    const E = G.enemies, W = G.world, me = this.center(_cv3), look = dirFromYaw(G.camYaw, _cv2), at = this.aim.target;
    let best = null, bs = Infinity;
    for (const e of E.list) {
      if (!this.cgrabbable(e)) continue;
      const c = E.center(e, _cv), dx = c.x - me.x, dz = c.z - me.z, h = Math.hypot(dx, dz), d = h - e.radius - this.radius;
      if (d > reach || Math.abs(c.y - me.y) > 2.4) continue;
      const ahead = h < 0.3 ? 1 : (dx * look.x + dz * look.z) / h;
      if (e !== at && ahead < cos) continue;
      if (h > 1 && W.lineBlocked(me, c)) continue;
      const s = d - ahead * 2 - (e === at ? 1.5 : 0);
      if (s < bs) { bs = s; best = e; }
    }
    return best;
  }
  // E: someone right in front of him is grabbed (SPACE then flies them up)
  tryCarry() {
    if (this.cgrab || !this.ready('carry') || G.time - (this.cgEndT ?? -9) < 0.4) return false;
    const e = this.cgFront(SKYC.reach, 0.55);
    if (!e) { this.cool('carry', 0.4); G.hud.toast('Sky Carry: get right up to someone and face them', 1.2); return false; }
    this.cgStart('carry', e);
    return true;
  }
  // SHIFT: someone close, and looked straight at
  tryTackle() {
    if (this.cgrab || !this.ready('tackle')) return;
    const e = this.cgFront(TACKLE.reach, 0.85);
    if (!e) { this.cool('tackle', 1); G.hud.toast('Hellfire Tackle: get close and look straight at someone', 1.4); return; }
    this.cool('tackle');
    this.cgStart('tackle', e);
  }

  cgStart(move, e) {
    const E = G.enemies, rival = e.rival != null, carry = move === 'carry';
    E.damage(e, carry ? 6 : 12, { stun: 2 });
    if (e.dead) return; // (the blow alone finished it)
    this.raying = false; this.rayMesh.visible = false; this.charging = 0;
    this.knockV.set(0, 0, 0);
    const d = _cv.subVectors(e.pos, this.pos);
    if (Math.hypot(d.x, d.z) > 0.01) this.facing = Math.atan2(d.x, d.z);
    if (!carry) { this.stopLoops(); this.moveYaw = this.facing = G.camYaw; this.speed = 0; this.vel.set(0, 0, 0); }
    const g = this.cgrab = {
      move, e, rival, drive: true, pin: rival ? e : null, t: 0, chip: 0.6, lastFight: -9,
      yaw: this.facing, dist: 0, v: 0, ph: 'drag', tick: 0, arms: carry ? 1 : 2,
      vc: new V3(), vp: 0, vw: this.facing, vr: 0,
    };
    if (rival) G.mp?.cgrab(e.rival, move);
    else { E.grab(e); this.held = { kind: 'enemy', ref: e }; }
    if (carry) {
      this.cool('carry');
      this.cgHold(this.facing, g.vc);
      G.hud.toast('Got them! Hold SPACE to fly them up, E or RMB lets go', 2);
    } else this.cgTackleSpot(g);
    this.st.cg = CG[move]; this.st.cgph = 0;
    this.cgPlace();
    this.st.cgA = g.arms;
    this.flare = 1;
    G.audio.play('grab'); G.audio.play('whoosh');
    if (!carry) G.audio.play('fireball');
    G.fx.emit('add', this.center(), { count: 24, color: 0xff7a20, spread: 5, life: [0.2, 0.45], size: [0.4, 0.8], intensity: 2.6, drag: 2 });
    G.fx.shake(0.4);
  }
  // lets go of what he has hold of, in the air (the grip gave out, RMB, or the move was cut short):
  // it falls, and the fall hurts by height
  cgRelease(g) {
    const E = G.enemies, e = g.e;
    g.drive = false;
    const half = e.flying ? 0 : (e.height || 1.6) * 0.5;
    const gy = G.world.groundY(g.vc.x, g.vc.z, g.vc.y), h = Math.max(0, g.vc.y - half - gy);
    if (g.rival) {
      const r = G.mp?.remotes.get(e.rival);
      if (r) r.carried = false;
      g.pin = null;
      // (his own machine drops him from where it has him, and deals the fall: throwUp, thrownLand)
      G.mp?.throwRival(e.rival, 0, { perM: SKYC.perM, max: 90, name: g.move === 'carry' ? 'Sky Carry' : 'Hellfire Tackle' });
    } else if (this.held?.ref === e) {
      this.held = null;
      if (!e.dead) {
        e.body.rotation.set(0, 0, 0);
        if (h < 1) E.release(e, 1);
        else {
          const f = dirFromYaw(this.facing, _cv2);
          e.dropDmg = clamp((h - 3) * SKYC.perM, 0, 120);
          E.throwEnemy(e, new V3(f.x * 1.5, -2, f.z * 1.5));
        }
      }
    }
    if (h >= 4) G.hud.toast(`Dropped from ${Math.round(h)} m`, 1.4);
  }
  cgEnd() {
    const g = this.cgrab;
    if (!g) return;
    this.cgrab = null;
    if (g.drive) this.cgRelease(g);
    const st = this.st;
    st.cg = st.cgph = st.cgA = 0;
    if (g.move === 'tackle') this.vel.y = Math.min(this.vel.y, 0);
    this.cgEndT = G.time; // (the E that let go mustn't grab them straight back: tryCarry)
  }

  // His hold: what he caught hangs in front of him, its back to his chest and its shoulders in his
  // hands. f: how far in front (m), y: its middle's height over his feet.
  cgHoldOff(e) { return { f: this.radius * 0.5 + e.radius * 0.75 + 0.15, y: 0.8 - 0.3 * (e.height || 1.6) }; }
  cgHold(yaw, out) {
    const o = this.cgHoldOff(this.cgrab.e);
    return out.set(this.pos.x + Math.sin(yaw) * o.f, this.pos.y + o.y, this.pos.z + Math.cos(yaw) * o.f);
  }
  // jet fire pouring out at p (per game second, not per frame: in slow motion it would pile up)
  cgFlames(p, vx, vy, vz, dt, s = 1) {
    if (Math.random() < dt * 50) G.fx.emit('add', p, { count: 3, color: 0xff7a20, spread: 1.2 * s, vel: { x: vx, y: vy, z: vz }, life: [0.2, 0.45], size: [0.4 * s, 0.8 * s], grow: 1.3, intensity: 2.6, colorVar: 0.35, drag: 0.6 });
  }
  cgJet(v) { if (!this.jet) this.jet = G.audio.loop({ type: 'lowpass', f: 700, q: 0.5 }); this.jet.set(v); }
  // put what he caught where the move has it (another player: on this screen; his own machine
  // does the same from st)
  cgPlace() {
    const g = this.cgrab, e = g.e, st = this.st;
    if (g.rival) {
      const r = g.pin && G.mp?.remotes.get(e.rival);
      if (r && !r.down) {
        const s = r.carry || (r.carry = carrySlot());
        s.q.setFromEuler(_ce.set(g.vp, g.vw, g.vr, 'YXZ'));
        s.root.copy(g.vc).sub(_cv3.set(0, r.height * 0.5, 0).applyQuaternion(s.q));
        r.carried = true;
        r.pos.copy(g.vc); r.pos.y -= r.height * 0.5;
      }
    } else if (!e.dead) {
      e.pos.copy(g.vc);
      if (!e.flying) e.pos.y -= (e.height || 1.6) * 0.5;
      e.yaw = g.vw;
      e.body.rotation.x = clamp(g.vp, -1.6, Math.PI); e.body.rotation.z = g.vr; // (as near as a robot gets to his pose)
    }
    st.cgx = g.vc.x - this.pos.x; st.cgy = g.vc.y - this.pos.y; st.cgz = g.vc.z - this.pos.z;
    st.cgp = wrapAngle(g.vp); st.cgw = wrapAngle(g.vw); st.cgr = wrapAngle(g.vr);
  }
  // his own flips and leans (about his middle), after the model's pose is set
  cgPose(m) {
    const g = this.cgrab, st = this.st;
    st.hkP = g.pitch; st.hkY = g.spin; st.hkR = g.roll; // (sent on: everyone else sees it too)
    skyPose(m, this.pos, this.height, g.pitch, this.facing + g.spin, g.roll);
  }
  // the street under him and what he's carrying, per frame while he flies it up (see tryCarry)
  updateCarry(dt) {
    const g = this.cgrab, e = g.e, st = this.st;
    g.t += dt;
    const r = g.rival ? G.mp?.remotes.get(e.rival) : null;
    // what he had hold of is gone (destroyed, knocked out, left the game, got taken off him)
    if (e.dead || (g.rival && (!r || r.down)) || (!g.rival && !e.grabbed)) { this.cgEnd(); return; }
    // what he carries fights back (a robot chips at him; another player's blows come in as 'cgfight': carryHit)
    if (!g.rival && (g.chip -= dt) <= 0) {
      g.chip = 0.8;
      G.fx.sparks(this.center(_cv), 0xffc070, 5, 5); G.audio.play('hit', 0.1);
      this.hurt(SKYC.chip, 'melee');
      if (this.cgrab !== g) return;
    }
    if ((Input.mousePressed[2] || Input.hit('KeyE')) && g.t > 0.3) { this.cgEnd(); return; }
    // in his arms: kicking a little, its back to his chest
    this.cgHold(this.facing, g.vc); g.vp = -0.1 + Math.sin(g.t * 9) * 0.15; g.vw = this.facing; g.vr = Math.sin(g.t * 7) * 0.2;
    this.cgPlace();
    st.cgA = 1;
  }
  // versus: the one he is carrying hit back (their machine sent 'cgfight')
  carryHit(by) {
    const g = this.cgrab;
    if (!g || g.move !== 'carry' || !g.rival || g.e.rival !== by || G.time - g.lastFight < 0.1) return;
    g.lastFight = G.time;
    if (G.mp) { G.mp.lastHitBy = by; G.mp.lastHitT = G.time; }
    G.fx.sparks(this.center(_cv), 0xffc070, 6, 5); G.audio.play('hit', 0.1);
    this.hurt(SKYC.hit, 'pvp', { pvp: true });
  }

  // where the victim is dragged: out in front of him along the drag, lying flat
  cgTackleSpot(g) {
    const e = g.e, d = dirFromYaw(g.yaw, _cv2), k = this.radius + e.radius + 0.9;
    g.vc.set(this.pos.x + d.x * k, this.pos.y + 1.0, this.pos.z + d.z * k);
    g.vp = -Math.PI / 2; g.vw = g.yaw; g.vr = Math.sin(g.t * 30) * 0.08;
  }
  // the first solid thing (not a tree) a body of radius r at p would be inside, or null
  cgSolid(x, y, z, r) {
    _cs.set(x, y, z);
    const hit = G.world.resolveCircle(_cs, r, G.crystals.colliders());
    return hit && hit.kind !== 'tree' ? hit : null;
  }
  // Hellfire Tackle, every frame: he drives along where the camera looks (SHIFT), the victim out in
  // front of him. Where it is about to meet something solid he lets go and it flies the last
  // stretch alone (g.ph 'toss') and explodes on it (cgBlast); max range: it explodes where it is.
  updateTackle(dt) {
    const g = this.cgrab, e = g.e, st = this.st, W = G.world;
    g.t += dt;
    this.vel.set(0, 0, 0); this.speed = 0; this.knockV.set(0, 0, 0);
    const r = g.rival ? G.mp?.remotes.get(e.rival) : null;
    if (e.dead || (g.rival && (!r || r.down)) || (!g.rival && !e.grabbed)) { this.cgEnd(); return; }
    let left = Math.min(dt, 0.1);
    while (left > 1e-4) {
      const s = Math.min(left, 0.02); left -= s;
      const f = dirFromYaw(g.yaw, _cv2);
      if (g.ph === 'drag') {
        g.yaw = turnToward(g.yaw, G.camYaw, 5 * s);
        g.v = Math.min(TACKLE.speed, g.v + 150 * s);
        const step = g.v * s;
        this.pos.x += f.x * step; this.pos.z += f.z * step; g.dist += step;
        if (this.onGround) this.pos.y = Math.max(W.groundY(this.pos.x, this.pos.z, this.pos.y + 0.5, this.radius * 0.6), this.pos.y - 25 * s);
        this.facing = this.moveYaw = g.yaw;
        this.cgTackleSpot(g);
        // the victim's leading edge, and a little ahead of it for how fast it's going
        const lead = e.radius * 0.8 + 0.5 + g.v * 0.06;
        const solid = this.cgSolid(this.pos.x, this.pos.y + 0.8, this.pos.z, this.radius * 0.8)
          || this.cgSolid(g.vc.x + f.x * lead, g.vc.y, g.vc.z + f.z * lead, e.radius * 0.8);
        // a wall coming up ahead (TACKLE.toss m off): let go now, so it has a stretch to fly alone
        const wall = g.dist > 4 && W.raycast(g.vc, f, TACKLE.toss) < TACKLE.toss;
        if (solid || wall) { this.cgToss(g); break; }
        if (g.dist >= TACKLE.range) { this.cgBlast(g, g.vc, null); return; }
      } else {
        // let go: he brakes, it flies on, on fire, at the thing it was about to hit
        g.v = Math.max(0, g.v - 120 * s);
        this.pos.x += f.x * g.v * s; this.pos.z += f.z * g.v * s;
        g.vc.x += f.x * g.vv * s; g.vc.z += f.z * g.vv * s;
        g.vp -= 9 * s; // (end over end)
        const hit = this.cgSolid(g.vc.x + f.x * e.radius * 0.6, g.vc.y, g.vc.z + f.z * e.radius * 0.6, e.radius * 0.8);
        if (hit || g.t > 1.2) { this.cgBlast(g, g.vc, hit); return; }
      }
    }
    if (this.cgrab !== g) return;
    g.pitch = 0.55; g.arms = 2;
    this.cgPlace();
    st.cgA = 2;
    // jets roaring out behind him, the street scorched under him, anything in the way thrown aside
    const f = dirFromYaw(g.yaw, _cv2);
    if (g.ph === 'drag') {
      this.cgFlames(this.center(_cv).addScaledVector(f, -0.8), -f.x * 16, 1, -f.z * 16, dt * 1.5, 1.1);
      G.fx.sparks(_cv.set(g.vc.x, this.pos.y + 0.2, g.vc.z), 0xffc060, 2, 6);
      this.cgJet(0.55);
      if ((g.tick -= dt) <= 0) {
        g.tick = 0.12;
        if (this.onGround) G.fx.decal('scorch', this.pos.x, this.pos.z, 1.6, 14, undefined, 1, { y: this.pos.y });
        G.enemies.aoe(g.vc, 2.2, 14, { knock: 10, up: 3, exclude: e, silent: true });
      }
    } else {
      // let go of: it burns as it flies (his fireball caught it), his jets dying down behind
      this.cgFlames(_cv.copy(g.vc), -f.x * 5, 2.5, -f.z * 5, dt * 3, 1.3);
      this.cgJet(0.25);
    }
  }
  // Hellfire Tackle: a wall (or a car…) just ahead, so he lets go and it flies the rest on its own.
  // He throws a fireball after it as it goes, it catches fire, and from here to the blast is the
  // cutscene: side-on, in slow motion (style 'side'; cgBlast lands it).
  cgToss(g) {
    const e = g.e, f = dirFromYaw(g.yaw, _cv2);
    g.ph = 'toss'; g.t = 0; g.vv = TACKLE.glide; this.st.cgph = 2;
    G.audio.play('throw');
    // the fireball, from his hand at where it will be a beat from now
    const src = this.model.handWorld(0, new V3());
    const at = g.vc.clone().addScaledVector(f, g.vv * 0.12);
    G.proj.spawn('fireball', src, at.sub(src).normalize().multiplyScalar(70), { owner: 'player', dmg: 8, scale: 1.3 });
    this.startAtk('throw', 0.3, { atkHand: 0 });
    G.audio.play('fireball');
    this.flare = 1;
    if (!g.rival) e.burn = Math.max(e.burn || 0, 3);
    const subject = { pos: g.vc, facing: g.yaw, radius: 1.2, height: 1.2, center: (out = new V3()) => out.copy(g.vc) };
    G.skycut.finish();
    G.skycut.start(this, e, g.rival, { subject, style: 'side', sound: [], live: () => true, cards: { catch: null, slam: ['HELLFIRE TACKLE!', 'Slammed into the wall'] } });
    g.cut = true;
  }
  // it hit `hit` (null: just reached max range) at `at`: the blast. Big damage and a ball of fire,
  // and that moment alone is in slow motion.
  cgBlast(g, at, hit) {
    const E = G.enemies, W = G.world, fx = G.fx, e = g.e;
    g.drive = false;
    const c = at.clone(), d = dirFromYaw(g.yaw, new V3());
    const q = new V3(c.x - d.x * (hit ? e.radius + 0.3 : 0), 0, c.z - d.z * (hit ? e.radius + 0.3 : 0));
    q.y = W.groundY(q.x, q.z, c.y + 0.5);
    fx.explosion(c, g.cut ? 1.5 : 2.2); // (smaller in the cutscene: held in slow motion, it would white out the shot)
    fx.ring(c, 0xff8a30, 0.8, 13, 0.6, { intensity: 1.4 });
    fx.ring(c, 0xfff0c0, 0.4, 8, 0.4, { intensity: 1 });
    fx.emit('add', c, { count: 50, color: 0xff7a20, spread: 9, up: 4, life: [0.3, 0.8], size: [0.3, 0.8], intensity: 2.4, drag: 1.2 });
    fx.debris(c, 0x6a665e, 18, 11);
    fx.dust(c, 12, 2);
    fx.sparks(c, 0xffc060, 22, 12);
    fx.fire(c, 2, 8);
    fx.decal('scorch', q.x, q.z, 6, 30, undefined, 1, { y: q.y });
    fx.shake(1.8);
    G.hud.flash('#ffd0a0', 0.15, 0.2); // (light: the cinematic that follows should be seen)
    W.smash(c, 3); W.glassShatter(c, 16); W.blast(c, 14, 20); W.heatArea(q, 6, 1);
    for (const car of W.cars) if ((car.state === 'parked' || car === hit?.ref) && Math.hypot(car.pos.x - c.x, car.pos.z - c.z) < 5.5) W.igniteCar(car);
    W.igniteTreesNear(c, 5.5);
    if (hit?.kind === 'car' && hit.ref.state === 'parked') W.wreckCar(hit.ref);
    E.aoe(c, 6, 45, { knock: 16, up: 8, burn: 3, exclude: e });
    G.audio.play('explode'); G.audio.play('hellfire'); G.audio.play('land');
    if (g.rival) {
      // put down at the foot of it on this screen (held there till his own machine catches up), and
      // his machine told the same (slammed)
      const r = G.mp?.remotes.get(e.rival);
      if (r && !r.down) { r.carried = false; r.pos.copy(q); r.pinT = 0.6; }
      g.pin = null;
      G.mp?.hookSlam(e.rival, q);
      if (!e.dead) E.damage(e, TACKLE.dmgR, {});
    } else {
      if (this.held?.ref === e) this.held = null;
      e.body.rotation.set(0, 0, 0);
      if (!e.dead) { E.pile(e, q.clone()); E.damage(e, TACKLE.dmg, { burn: 4 }); }
    }
    this.flare = 1;
    this.cgEnd();
    // the blast as a short cinematic (the drag before it stays full speed): the flair-move cutscene
    // started straight at its impact, so it's just the hit-stop, the title card and the camera
    // swinging round the fireball in slow motion before handing back (no music)
    const tag = hit ? (hit.kind === 'car' ? 'Rammed into a car' : 'Slammed into the wall') : 'Burned out at full range';
    if (g.cut && G.skycut.active) {
      // the side-on shot of it flying in (cgToss) lands here
      G.skycut.cards.slam = ['HELLFIRE TACKLE!', tag];
      G.skycut.slam(g.rival);
      return;
    }
    // (no wall in range: just the blast, framed as something big so the camera stands back from
    // the fireball instead of in it)
    const subject = { pos: c, facing: g.yaw + Math.PI, radius: 3, height: 5, far: 1.8, center: (out = new V3()) => out.copy(c).setY(c.y + 1) };
    G.skycut.start(this, e, g.rival, { subject, style: 'orbit', sound: [], live: () => true, cards: { catch: ['HELLFIRE TACKLE!', tag], slam: ['HELLFIRE TACKLE!', tag] } });
    G.skycut.slam(g.rival);
  }
  // ---- on the receiving end (versus: another player's Cinderskull, by, caught this one with
  // move m; G.mp 'cgrab'). Helpless in its grip, put where its machine says (updateGrip) until the
  // tackle's blast (slammed) or he lets go of him in the air (throwUp: he falls the rest himself).
  // He can hit back (the carry): mash an attack button, and every blow hurts the Cinderskull.
  gripped(by, m) {
    const r = G.mp?.remotes.get(by);
    if (this.down || G.ult?.active || !r || r.down) return;
    if (this.cling) this.letGo();
    this.dropHeld(true);
    if (this.vortex) this.endVortex();
    if (this.cgrab) this.cgEnd(); // (two Cinderskulls: the one that caught the other wins)
    this.wallRun = null; this.flying = false; this.dash = null; this.plunge = false; this.leaping = false;
    if (this.leapAim) { this.leapAim = false; this.hideLeap(); }
    this.skyhook = null;
    this.raying = false; this.rayMesh.visible = false; this.prism = false;
    this.stopLoops();
    this.vel.set(0, 0, 0); this.speed = 0; this.knockV.set(0, 0, 0); this.onGround = false;
    this.thrown = null; this.dazed = 0;
    this.grounded = 2;
    const c = this.carried = { by, m, grip: true, t: 0, gone: 0, s: null, at: 0, to: new V3(), ov: new V3(), off: new V3(), p: 0, w: this.facing, r: 0, tp: 0, tw: this.facing, tr: 0, fight: -9 };
    c.off.copy(this.pos).sub(r.pos); c.off.y += this.height * 0.5; // (his middle, from it: till its numbers come in)
    c.to.copy(c.off);
    G.skycut.finish();
    G.fx.shake(0.5);
    G.hud.flash('#ff9a40', 0.4, 0.3);
    G.hud.toast(m === 'carry' ? `${r.name} has grabbed you! Mash attack to hit back and make him drop you` : `${r.name} has you in a Hellfire Tackle!`, 2.2);
  }
  updateGrip(dt) {
    const c = this.carried, r = G.mp?.remotes.get(c.by);
    c.t += dt;
    // let go in mid-air (Sky Carry: its machine threw him, throwUp): he falls the rest of the way
    // himself, and the fall hurts (thrownLand)
    if (this.thrown) { this.carried = null; return; }
    // hitting back (Sky Carry): every blow hurts him, on his machine (carryHit)
    if (c.m === 'carry' && c.t - c.fight > 0.1 && (Input.mousePressed[0] || Input.mousePressed[2] || Input.hit('KeyE') || Input.hit('KeyF'))) {
      c.fight = c.t;
      G.mp?.cgfight(c.by);
      G.audio.play('punch', 0.1);
    }
    const s = r?.st, on = !!s && s.cg === CG[c.m];
    c.gone = on ? 0 : c.gone + dt;
    // its move ended with no slam or drop (cut short), or it's gone: let go
    if (!r || r.down || c.t > 15 || c.gone > 0.7) { this.dropCarried(); return; }
    const now = performance.now() / 1000;
    if (on && s !== c.s) {
      // a new update from its machine: where it has him (from it), and how fast that's changing
      _cv.set(s.cgx || 0, s.cgy || 0, s.cgz || 0);
      if (c.s && now > c.at) { c.ov.subVectors(_cv, c.to).divideScalar(Math.max(now - c.at, 0.03)); if (c.ov.lengthSq() > 80 * 80) c.ov.set(0, 0, 0); }
      c.to.copy(_cv); c.at = now; c.s = s;
      c.tp = s.cgp || 0; c.tw = s.cgw || 0; c.tr = s.cgr || 0;
    }
    if (c.s) {
      const k = 1 - Math.exp(-dt * 22);
      c.off.lerp(_cv.copy(c.to).addScaledVector(c.ov, Math.min(now - c.at, 0.1)), k);
      c.p += wrapAngle(c.tp - c.p) * k; c.w += wrapAngle(c.tw - c.w) * k; c.r += wrapAngle(c.tr - c.r) * k;
    }
    // his middle, turned as its machine has him (st.hk*: sent on, so everyone else sees it too)
    const h = this.height, mid = _cv.copy(r.pos).add(c.off);
    CARRY.q.setFromEuler(_ce.set(c.p, c.w, c.r, 'YXZ'));
    CARRY.root.copy(mid).sub(_cv2.set(0, h * 0.5, 0).applyQuaternion(CARRY.q));
    this.pos.copy(mid); this.pos.y -= h * 0.5;
    this.facing = this.moveYaw = c.w;
    this.st.hkP = c.p; this.st.hkY = 0; this.st.hkR = c.r;
    this.vel.set(0, 0, 0); this.speed = 0; this.onGround = false;
  }

  // Quadbrute, in the air: drive straight down
  startPlunge() {
    this.plunge = true; this.leaping = true;
    this.vel.y = Math.min(this.vel.y, 0) - 22;
    this.speed *= 0.4;
    G.audio.play('whoosh');
    G.fx.emit('add', this.center(), { count: 14, color: 0xffe0c0, spread: 3, life: [0.2, 0.4], size: [0.2, 0.4], intensity: 1.5 });
  }

  // ------------------------------------------------------------------ Velocirazor's Wall Flip
  // On a wall-run (once FLIP.climb m up, off cooldown), whenever there's someone to dive at, an
  // "F · WALL FLIP" marker sits on them: the best placed enemy away from the wall, within
  // FLIP.range and in the clear, the one nearest the crosshair first (flipTarget, every frame in
  // flipPrompt). The first time one lights up on a run, time slows for a moment so there's a beat
  // to take it. F (or LMB) goes: he pushes off in a backflip and dives head-first at where they
  // were when he went (startFlip). No homing: whoever has moved off that spot by the time he gets
  // there is a miss. The whole move is a cutscene (G.skycut, no music): the push-off held in slow
  // motion, the dive, and on arrival the impact (DIRECT HIT, a heavy blow) or the miss. Everyone
  // else sees it from his position and pose (st.hkP) as streamed; a rival takes the blow over the
  // network like any hit (Enemies.damage -> Multiplayer.hitRival).
  flipTarget() {
    const wr = this.wallRun;
    if (!wr) return null;
    const o = this.center(new V3()), at = this.aim.target, c = new V3(), d = new V3();
    // (seen from just off the wall's face: at a low frame rate he can be a little way into it)
    const b = wr.b;
    if (wr.nx) o.x = wr.nx > 0 ? Math.max(o.x, b.maxX + 0.8) : Math.min(o.x, b.minX - 0.8);
    if (wr.nz) o.z = wr.nz > 0 ? Math.max(o.z, b.maxZ + 0.8) : Math.min(o.z, b.minZ - 0.8);
    let best = null, bs = Infinity;
    for (const e of G.enemies.list) {
      if (e.dead || e.grabbed || e.caged) continue;
      G.enemies.center(e, c); d.subVectors(c, o);
      const len = d.length();
      if (len > FLIP.range || len < 3) continue;
      if ((d.x * wr.nx + d.z * wr.nz) / len < 0.2) continue; // (out from the wall, not along it)
      d.divideScalar(len);
      if (G.world.raycast(o, d, len) < len - e.radius - 0.6) continue; // (something in the way)
      const s = len / FLIP.range - 0.8 * d.dot(this.aim.dir) - (e === at ? 1 : 0);
      if (s < bs) { bs = s; best = { e, c: c.clone(), len }; }
    }
    return best;
  }
  // every frame he isn't mid-flip: whether it's on, and the marker on whom
  flipPrompt() {
    const wr = this.wallRun;
    const T = wr && this.form === 'velo' && !this.cyclone && !G.skycut.active && this.ready('flip') && this.pos.y - wr.y0 >= FLIP.climb ? this.flipTarget() : null;
    this.flipT = T;
    if (!wr) this._flipRun = false;
    if (!T) { if (this._flipMark) { G.hud.setHook(null); this._flipMark = false; } return; }
    // on the target; or, with it off screen (behind him, as he faces the wall), under the crosshair
    let at = this.screenOf(T.c), lbl = 'F · WALL FLIP';
    if (!at || at.x < 30 || at.x > innerWidth - 30 || at.y < 30 || at.y > innerHeight - 30) {
      at = { x: innerWidth / 2, y: innerHeight * 0.64 }; lbl = 'F · WALL FLIP (behind you)';
    }
    G.hud.setHook(at, 'lock', lbl);
    this._flipMark = true;
    if (!this._flipRun) {
      // the first time one lights up on this run: a beat of slow motion to take it
      this._flipRun = true;
      G.slowmo = { k: 0.3, hold: 0.55, ease: 0.45 };
      G.audio.play('whoosh', 0.3);
      if (!this._toldFlip) { this._toldFlip = true; G.hud.toast('Target! Press F to Wall Flip', 1.6); }
    }
  }
  endFlip() {
    this.wallFlip = null;
    G.hud.setHook(null);
  }
  // F / LMB with a target lit up: off the wall, in a cutscene
  startFlip(T) {
    const wr = this.wallRun, from = this.pos.clone(), b = wr.b, r = this.radius + 0.05;
    // (pushed back out to the wall's face, should he have sunk into it at a low frame rate)
    if (wr.nx) from.x = wr.nx > 0 ? Math.max(from.x, b.maxX + r) : Math.min(from.x, b.minX - r);
    if (wr.nz) from.z = wr.nz > 0 ? Math.max(from.z, b.maxZ + r) : Math.min(from.z, b.minZ - r);
    const f = this.wallFlip = { go: true, t: 0, from, nx: wr.nx, nz: wr.nz, e: T.e, rival: T.e.rival != null, c: T.c.clone() };
    const d = T.c.clone().sub(from).normalize();
    f.f0 = this.facing = Math.atan2(wr.nx, wr.nz); // (his back to the street as he pushes off)
    f.to = T.c.clone().addScaledVector(d, -this.height * 0.5); // (the crown of his head on it)
    f.alpha = clamp(Math.asin(-d.y), -0.3, 1.2);
    f.dur = clamp(T.len / 40, 0.45, 0.7);
    f.yaw = Math.atan2(f.to.x - from.x, f.to.z - from.z);
    this.cool('flip');
    this.wallRun = null; this.onGround = false; this.vel.set(0, 0, 0); this.speed = 0;
    G.slowmo = null;
    G.hud.setHook(null); this._flipMark = false;
    G.audio.play('whoosh');
    G.fx.ring(this.center(), 0x9ad0ff, 0.4, 3, 0.3, { intensity: 1.2 });
    G.fx.emit('add', this.center(), { count: 14, color: 0x3a8cff, spread: 3, life: [0.2, 0.4], size: [0.2, 0.4], intensity: 2 });
    G.fx.dust(from, 8, 1);
    // the cutscene: held on the push-off, following the dive, the impact (or the miss) on arrival
    G.skycut.finish();
    G.skycut.start(this, T.e, f.rival, {
      live: () => !!this.wallFlip?.go, sound: [], style: 'classic', // (side-on: along the wall, never into it)
      cards: { catch: ['WALL FLIP!', 'Off the wall, headfirst'], slam: ['DIRECT HIT!', f.rival ? 'He never saw it coming' : 'Dead on target'] },
    });
  }
  updateWallFlip(dt) {
    const f = this.wallFlip;
    if (!f) { this.flipPrompt(); return; }
    if (this.form !== 'velo' || this.down || this.thrown || this.carried) { this.endFlip(); return; }
    f.t += dt;
    // the flip and dive
    const k = Math.min(1, f.t / f.dur), kk = Math.pow(k, 1.35), arc = Math.sin(Math.PI * k) * (1 - k);
    this.pos.lerpVectors(f.from, f.to, kk);
    this.pos.x += f.nx * 3.2 * arc; this.pos.z += f.nz * 3.2 * arc; this.pos.y += 2.6 * arc;
    this.facing = f.f0 + wrapAngle(f.yaw - f.f0) * ss01(0, 0.4, k);
    this.moveYaw = this.facing;
    // a full backflip, ending nose-first along the dive (head the way he's going)
    this.st.hkP = lerp(0, -1.5 * Math.PI + f.alpha, ss01(0, 0.6, k)) + 0;
    this.vel.set(0, 0, 0); this.speed = 30;
    this.trail.push(this.center(), UP, 1.5); this.trail.update();
    this.trail2.push(this.model.emblemWorld(new V3()), UP, 2); this.trail2.update();
    if (k < 1) return;
    // arrived
    this.endFlip();
    this.vel.set(0, -4, 0); this.speed = 8; this.onGround = false;
    const t = f.e;
    if (t && !t.dead && G.enemies.center(t, _v).distanceTo(f.c) < FLIP.hit + t.radius) this.flipHit(t, f);
    else {
      this.cool('flip', 4);
      if (G.skycut.active && G.skycut.cards) G.skycut.cards.slam = ['MISSED!', 'He moved off the spot'];
      G.fx.dust(this.pos, 10, 1.4);
    }
    G.skycut.slam(f.rival); // (the cutscene's impact: the hit-stop, the card, the hand-back)
  }
  flipHit(t, f) {
    const c = G.enemies.center(t, new V3()), dir = dirFromYaw(f.yaw, new V3());
    G.enemies.damage(t, FLIP.dmg, { stun: 2.5, trip: 2.5, knock: dir.clone().multiplyScalar(8).setY(5) });
    G.fx.sparks(c, 0x9ad0ff, 24, 12);
    G.fx.sparks(c, 0xffffff, 12, 8);
    G.fx.ring(c, 0xcfe6ff, 0.5, 7, 0.4, { intensity: 1.5 });
    G.fx.shake(1);
    G.audio.play('punch'); G.audio.play('crack');
    G.hud.flash('#ffffff', 0.3, 0.2);
  }

  // Velocirazor, mid wall-run: Space kicks off the wall, back the way he came
  wallKick() {
    const wr = this.wallRun;
    this.wallRun = null;
    this.moveYaw = this.facing = Math.atan2(wr.nx, wr.nz);
    this.speed = Math.max(20, this.speed * 0.7);
    this.vel.y = 12;
    this.onGround = false;
    G.audio.play('whoosh');
    G.fx.emit('add', this.center(), { count: 16, color: 0x3a8cff, spread: 4, life: [0.2, 0.4], size: [0.2, 0.4], intensity: 2 });
  }

  skid(dt) {
    this.speed = approach(this.speed, 0, 75 * dt);
    this.skidT -= dt;
    if (this.skidT <= 0) {
      this.skidT = 0.05;
      const md = dirFromYaw(this.moveYaw, _v);
      G.fx.decal('skid', this.pos.x, this.pos.z, 0.6, 18, this.moveYaw, 2.5);
      G.fx.decal('scorch', this.pos.x - md.x * 0.5, this.pos.z - md.z * 0.5, 0.9, 10);
      G.fx.sparks(this.pos.clone().setY(this.pos.y + 0.1), 0xffd070, 4, 5);
      G.audio.play('skid', 0.3);
    }
  }

  // ------------------------------------------------------------------ environment interactions
  environment(dt, zone, onWater) {
    const W = G.world, fx = G.fx, p = this.pos;
    if (this.form === 'cinder') {
      // heat: still → asphalt softens / grass browns ; walking → scorched footprints
      this.stillT = this.speed < 0.6 && this.onGround ? this.stillT + dt : 0;
      this.heatTick -= dt;
      if (this.heatTick <= 0 && this.soak < 0.8) {
        this.heatTick = 0.25;
        W.heatArea(p, 1.4 + Math.min(this.stillT, 5) * 0.5, 0.2);
        if (this.onGround && this.speed > 1) fx.decal('scorch', p.x + rand(-0.2, 0.2), p.z + rand(-0.2, 0.2), 0.9, 10, undefined, 1, { y: p.y });
        if (this.stillT > 1 && this.onGround) {
          if (!this.meltDecal || this.meltDecal.life <= 0 || Math.hypot(this.meltDecal.mesh.position.x - p.x, this.meltDecal.mesh.position.z - p.z) > 0.5) {
            this.meltDecal = fx.decal(zone.grass ? 'scorch' : 'glow', p.x, p.z, 1.2, 12, undefined, 1, { y: p.y, grow: 0.4, alpha: 0.9 });
            if (!zone.grass && !this._toldAsphalt) { this._toldAsphalt = true; G.hud.toast('The asphalt is softening under him…', 1.6); }
          }
          this.meltDecal.life = 12;
          if (this.meltDecal.size > 4) this.meltDecal.grow = 0;
        }
      }
      // shimmer & embers
      if (Math.random() < 0.5 * (1 - this.soak)) fx.emit('add', this.center().add(new V3(rand(-0.4, 0.4), rand(-0.6, 0.6), rand(-0.3, 0.3))), { count: 1, color: 0xff7a20, spread: 0.3, up: 1.5, life: [0.4, 0.8], size: [0.05, 0.1], intensity: 2 });
      // water exposure
      let wet = 0;
      if (onWater || (zone.pond && this.pos.y < 0.5)) wet = 1.3;
      if (zone.puddle && this.onGround) {
        wet = Math.max(wet, 0.55);
        for (const z of W.zones) if (z.type === 'puddle' && Math.hypot(z.x - p.x, z.z - p.z) < z.r) { z.life -= dt * 2.5; z.decal.life = Math.min(z.decal.life, z.life); }
      }
      for (const h of W.hydrants) if (h.burst > 0 && Math.hypot(h.pos.x - p.x, h.pos.z - p.z) < 2.5) wet = Math.max(wet, 1);
      if (W.raining) {
        wet = Math.max(wet, 0.05);
        if (Math.random() < 0.6) fx.steam(this.center().setY(p.y + this.height + 0.6), 1);
      }
      if (wet > 0.04) {
        this.soak = Math.min(1, this.soak + wet * dt);
        if (Math.random() < wet) fx.steam(this.center().setY(p.y + rand(0.3, 1.8)), 1);
        G.audio.play('hiss', 0.5);
      } else this.soak = Math.max(0, this.soak - 0.1 * dt);
      if (this.soak > 0.05 && Math.random() < this.soak * 0.4) fx.steam(this.center(), 1);
      if (this.soak > 0.9 && !(this._stoneT > 0)) { G.hud.toast('Cinderskull is cooling into plain stone!', 1.8); this._stoneT = 5; }
      this._stoneT -= dt;
      // standing in fire heals
      for (const f of W.fires) {
        if (Math.hypot(f.pos.x - p.x, f.pos.z - p.z) < f.radius + 0.5 && Math.abs(f.pos.y + f.yOff - p.y) < 2.5) this.hp = Math.min(this.maxHp, this.hp + 12 * dt);
      }
      this.flare = damp(this.flare, 0.15, 0.9, dt);
    }
    if (this.form === 'velo') {
      const fast = this.speed > 18;
      G.projTimeScale = damp(G.projTimeScale, fast ? 0.2 : 1, 6, dt);
      // oil / gravel / ice: rolling feet lose grip
      if (this.onGround && this.spinout <= 0 && !this.vortex && ((zone.oil && this.speed > 12) || (zone.gravel && this.speed > 24))) {
        this.spinout = 1.1;
        G.hud.toast(zone.oil ? 'Slipped on oil! Tumbling!' : 'Loose gravel! No grip!', 1.4);
        G.audio.play('skid');
        G.fx.shake(0.3);
      }
      if (this.speed > 10) {
        W.wind(p, this.vel, 5 + this.speed * 0.08);
        if (this.onGround && Math.random() < 0.5) fx.dust(p.clone().setY(p.y + 0.1), 1, 0.6, zone.grass ? 0x5a7a40 : 0x8a7f70);
        if (Math.random() < 0.6) fx.emit('add', this.center().add(new V3(rand(-0.3, 0.3), rand(-0.3, 0.3), rand(-0.3, 0.3))), { count: 1, color: 0x3a8cff, spread: 0.2, life: [0.2, 0.4], size: [0.25, 0.4], intensity: 2.2 });
      }
      if (onWater && fast) {
        fx.water(p.clone().setY(0.3), 4, { x: -this.vel.x * 0.1, y: 4, z: -this.vel.z * 0.1 }, 2);
        if (!this._toldWater) { this._toldWater = true; G.hud.toast('Running across the water!', 1.2); }
      }
      // trails: blue streak + smeared green emblem
      const tint = clamp((this.speed - 8) / 20, 0, 1);
      const side = _v.set(-Math.cos(this.facing), 0, Math.sin(this.facing));
      const c = this.center(new V3());
      this.trail.push(c, UP, tint * 1.6);
      this.trail2.push(this.model.emblemWorld(new V3()), UP, tint * 2.2);
      this.trail.update(); this.trail2.update();
      if (!this.wind) this.wind = G.audio.loop({ type: 'bandpass', f: 500, q: 0.7 });
      this.wind.set(clamp(this.speed / 42, 0, 1) * 0.18 + (this.vortex || this.cyclone ? 0.2 : 0), 300 + this.speed * 40);
    } else {
      G.projTimeScale = 1;
    }
    if (this.form === 'shard' && zone.grass && this.onGround && this.speed > 1) {
      this.stepTick -= dt;
      if (this.stepTick <= 0) { this.stepTick = 0.35; G.fx.decal('footprint', p.x, p.z, 0.8, 12); }
    }
    if (this.form === 'shard' && Math.random() < 0.3) {
      fx.emit('add', this.center().add(new V3(rand(-0.4, 0.4), rand(-0.9, 0.8), rand(-0.3, 0.3))), { count: 1, color: 0xeafff2, spread: 0.1, life: [0.1, 0.25], size: [0.05, 0.12], intensity: 3, grow: 0.2 });
    }
    // everyone: wading
    if (onWater && this.speed > 2 && Math.random() < 0.3 && !(this.form === 'velo' && this.speed > 18)) fx.water(p.clone().setY(0.3), 2, null, 1.5);
  }

  // ------------------------------------------------------------------ abilities
  abilities(dt) {
    const m = this.model, st = this.st, fx = G.fx, E = G.enemies;
    // (his hands are full while he carries someone: no attacks, RMB lets go: updateCarry)
    const hands = this.cgrab?.move === 'carry';
    const L = !hands && Input.mouse[0], Lp = !hands && Input.mousePressed[0], R = !hands && Input.mouse[2];
    switch (this.form) {
      // ============================================================ KID
      case 'boy': {
        if (Lp && this.ready('punch')) {
          // jab, jab, UPPERCUT
          const fin = this.chainStep('boy');
          this.cool('punch', fin ? 0.6 : 0.45);
          this.faceAim(99, 1);
          this.startAtk(fin ? 'uppercut' : 'punch', fin ? 0.4 : 0.3);
          const c = this.center().addScaledVector(this.facingDir(_v), fin ? 1.2 : 1);
          if (E.aoe(c, fin ? 1.4 : 1.0, fin ? 18 : 8, fin ? { knock: 5, up: 9, stun: 0.8 } : { knock: 4, up: 1 })) {
            G.audio.play('punch');
            if (fin) { G.fx.shake(0.2); G.fx.sparks(c, 0xffd070, 10, 7); }
          }
          G.world.hitHydrants(c, 0.6);
        }
        break;
      }
      // ============================================================ CINDERSKULL
      case 'cinder': {
        const soak = this.soak;
        // Hellfire Tackle (SHIFT): from here updateTackle runs it and holds his hands till it's done
        if (!this.cgrab && (Input.hit('ShiftLeft') || Input.hit('ShiftRight'))) this.tryTackle();
        if (this.cgrab?.move === 'tackle') break;
        if (L && this.ready('fire') && !this.charging) this.charging = 0.0001;
        if (this.charging > 0) {
          this.charging += dt;
          st.charge = Math.min(1, this.charging / 0.12);
          if (this.charging >= 0.12) {
            this.charging = 0;
            // every fourth fireball in a chain is a METEOR: twice the size, a far bigger blast
            const fin = this.chainStep('cinder');
            this.cool('fire', (fin ? 0.55 : 0.3) * (1 + soak * 1.8));
            this.throwHand ^= 1;
            this.faceAim(99, 1);
            const src = m.handWorld(this.throwHand, new V3());
            const dir = this.aimFrom(src, new V3());
            G.proj.spawn('fireball', src, dir.multiplyScalar(fin ? 36 : 44), { owner: 'player', dmg: (fin ? 55 : 24) * (1 - soak * 0.5), scale: (fin ? 1.9 : 1) * (1 - soak * 0.4) });
            this.startAtk('throw', fin ? 0.35 : 0.25, { atkHand: this.throwHand });
            this.flare = fin ? 1 : Math.min(1, this.flare + 0.45);
            G.audio.play('fireball');
            if (fin) { G.fx.shake(0.2); G.fx.emit('add', src, { count: 24, color: 0xff7a20, spread: 4, life: [0.2, 0.4], size: [0.3, 0.6], intensity: 2.6 }); }
          }
        } else st.charge = damp(st.charge || 0, 0, 8, dt);

        // Heat ray: melts steel, absorbs fires it touches, scorches robots
        this.raying = R && soak < 0.92;
        if (this.raying) {
          st.atk = 'ray'; st.atkT = 0.5; this.atkTime = 0; this.atkDur = 0.15;
          const a = m.handWorld(0, new V3()), b = m.handWorld(1, new V3());
          const src = a.add(b).multiplyScalar(0.5);
          const dir = this.aimFrom(src, new V3());
          const maxL = 20;
          let len = Math.min(G.world.raycast(src, dir, maxL), maxL);
          const end = src.clone().addScaledVector(dir, len);
          const power = 1 - soak * 0.75;
          this.rayMesh.visible = true;
          this.rayMesh.position.copy(src);
          this.rayMesh.lookAt(end);
          const wdt = (0.12 + Math.sin(st.t * 60) * 0.03) * (0.5 + power * 0.5);
          this.rayMesh.scale.set(wdt, wdt, len);
          this.rayMesh.material.color.setRGB(3 * power + 0.5, 1.2 * power + 0.3, 0.3);
          let scorching = false;
          for (const e of E.list) {
            if (e.dead) continue;
            if (pointSegDist(E.center(e, _v), src, end) < e.radius + 0.5) { E.damage(e, 48 * power * dt, { burn: 2, silent: true }); scorching = true; }
          }
          // the ray's damage is continuous, so it feeds the combo on a steady beat while it's on a robot
          if ((this.rayHitT -= dt) <= 0 && scorching) { this.rayHitT = 0.4; G.combo.hit(); }
          for (const bar of G.world.barriers) {
            if (bar.state !== 'solid') continue;
            if (pointSegDist(_v.set(bar.pos.x, 1, bar.pos.z), src, end) < 2.2) G.world.heatBarrier(bar, 0.75 * power * dt);
          }
          let draining = false;
          for (const f of G.world.fires) {
            const fp = _v.set(f.pos.x, f.pos.y + f.yOff, f.pos.z);
            if (pointSegDist(fp, src, end) < f.radius + 1.2) {
              draining = true;
              f.intensity -= 0.4 * dt;
              this.hp = Math.min(this.maxHp, this.hp + 30 * dt);
              this.soak = Math.max(0, this.soak - 0.3 * dt);
              const toMe = this.center(_v2).sub(fp);
              fx.emit('add', fp, { count: 3, color: 0xff8a30, spread: 0.6, vel: toMe.multiplyScalar(2.2), life: [0.35, 0.5], size: [0.3, 0.5], grow: 0.3, intensity: 2.5, drag: 0 });
            }
          }
          if (draining) { G.audio.play('drain', 0.3); if (!this._toldDrain) { this._toldDrain = true; G.hud.toast('Draining the fire\'s heat — it heals him!', 1.6); } }
          for (const car of G.world.cars) {
            if (car.state !== 'parked' || car.fire) continue;
            if (pointSegDist(_v.set(car.pos.x, 0.8, car.pos.z), src, end) < 2) { car.heat = (car.heat || 0) + dt; if (car.heat > 1.2) G.world.igniteCar(car); }
          }
          // trees catch the same way: the ray through the crown, or held on the trunk
          for (const t of G.world.flammableTrees()) {
            const cr = G.world.crownPos(t, _v);
            const onTrunk = !t.group && pointSegDist(_v2.set(t.x, 1.5, t.z), src, end) < 1.2;
            if (onTrunk || pointSegDist(cr, src, end) < (t.crown || 2)) { t.heat = (t.heat || 0) + dt; if (t.heat > 1) G.world.igniteTree(t); }
          }
          G.world.heatArea(end, 1.4, dt * 2);
          if (Math.random() < 0.7) fx.sparks(end, 0xffa040, 2, 4);
          if (Math.random() < 0.3 && end.y < 0.3) fx.decal('scorch', end.x, end.z, 1, 8);
          this.flare = Math.min(1, this.flare + dt * 2);
          if (!this.rayLoop) this.rayLoop = G.audio.loop({ type: 'lowpass', f: 900 });
          this.rayLoop.set(0.22 * power);
        } else {
          this.rayMesh.visible = false;
          if (this.rayLoop) { this.rayLoop.stop(); this.rayLoop = null; }
          if (st.atk === 'ray') st.atk = null;
        }

        // Sky Carry (E): grab whoever is right in front of him (from then on updateCarry has them)
        if (Input.hit('KeyE') && !this.cgrab) this.tryCarry();
        // Flare Burst (F)
        if (Input.hit('KeyF') && this.ready('flare') && !hands) {
          this.cool('flare');
          this.startAtk('flare', 0.55);
          this.flare = 1;
          const c = this.center();
          const power = 1 - soak * 0.7;
          E.aoe(c, 8, 50 * power, { knock: 18, up: 7, burn: 3 });
          fx.ring(new V3(this.pos.x, this.pos.y + 0.4, this.pos.z), 0xff7a20, 0.5, 9 * power, 0.55);
          fx.ring(c, 0xffc060, 0.3, 6 * power, 0.4, { vertical: true, lookAt: G.camera.position });
          fx.explosion(c, 0.9 * power);
          fx.decal('scorch', this.pos.x, this.pos.z, 7, 30, undefined, 1, { y: this.pos.y });
          G.world.heatArea(this.pos, 8, 1);
          G.world.hitHydrants(this.pos, 3);
          for (const car of G.world.cars) if (car.state === 'parked' && Math.hypot(car.pos.x - this.pos.x, car.pos.z - this.pos.z) < 7) G.world.igniteCar(car);
          G.world.igniteTreesNear(c, 7);
          fx.shake(0.6);
          G.audio.play('fireball'); G.audio.play('explode');
        }

        // Flame-jet flight (with someone in his arms, Sky Carry, they go up with him)
        this.flying = false;
        if (Input.down('Space') && this.grounded > 0) {
          if (Input.hit('Space')) G.hud.toast('The jets won\'t light: you were just dragged down!', 1);
        } else if (Input.down('Space')) {
          if (soak < 0.85) {
            this.flying = true;
            if (this.onGround) { this.vel.y = 6; this.onGround = false; }
            this.vel.y = Math.min(this.vel.y + 50 * dt, this.cgrab ? SKYC.rise : 9);
            for (let i = 0; i < 2; i++) {
              const fp = _v.copy(this.pos).add(new V3(rand(-0.25, 0.25), 0, rand(-0.25, 0.25)));
              fx.emit('add', fp, { count: 3, color: 0xff7a20, spread: 1.2, vel: { x: 0, y: -12, z: 0 }, life: [0.15, 0.35], size: [0.35, 0.6], grow: 1.2, intensity: 2.6, colorVar: 0.3, drag: 0.5 });
            }
            if (this.pos.y < 6 && Math.random() < 0.3) { fx.decal('scorch', this.pos.x, this.pos.z, 1.6, 10, undefined, 1, { y: G.world.groundY(this.pos.x, this.pos.z, this.pos.y) }); G.world.heatArea(new V3(this.pos.x, 0, this.pos.z), 2, 0.3); }
            if (!this.jet) this.jet = G.audio.loop({ type: 'lowpass', f: 700, q: 0.5 });
            this.jet.set(0.35);
          } else if (Input.hit('Space')) G.hud.toast('Too soaked to light the jets!', 1.2);
        }
        if (!this.flying && this.jet) this.jet.set(0);
        break;
      }
      // ============================================================ QUADBRUTE
      case 'quad': {
        st.onStep = () => {
          G.fx.shake(0.12);
          G.audio.play('step', 0.15);
          if (this.onGround) G.fx.dust(this.pos.clone().setY(this.pos.y + 0.1), 3, 0.8);
        };
        const free = !this.cling; // (his hands are busy holding onto a wall)
        if (L && free && this.ready('punch') && this.held?.kind === 'tree') {
          // swing the tree overhead like a club; the third swing in a row is TIMBER!
          this.swingFin = this.chainStep('swing');
          this.cool('punch', this.swingFin ? 0.95 : 0.7);
          this.startAtk('swing', this.swingFin ? 0.6 : 0.5);
          this.swingT = this.swingFin ? 0.36 : 0.3; // lands as the slam pose completes (atkT 0.6)
          this.faceAim(2, 1);
          G.audio.play('whoosh');
        } else if (L && free && this.ready('punch')) {
          this.cool('punch');
          const arm = [1, 2, 0, 3][this.combo++ % 4];
          this.startAtk('punch', 0.32, { atkArm: arm });
          this.faceAim(1.2, 1);
          if (this.held?.kind === 'enemy') {
            // pound the robot in your fists; the fourth blow PILEDRIVES it into the street
            const e = this.held.ref;
            const fin = this.chainStep('pound');
            E.damage(e, fin ? 50 : 34, {});
            G.audio.play('punch');
            G.fx.shake(fin ? 0.5 : 0.15);
            if (fin && !e.dead) {
              this.held = null; st.holding = null;
              const g = this.pos.clone().addScaledVector(this.facingDir(_v), 2.2);
              E.pile(e, g.setY(G.world.groundY(g.x, g.z, this.pos.y + 1)));
              E.aoe(e.pos.clone().setY(e.pos.y + 0.6), 4, 28, { exclude: e, knock: 12, up: 6 });
              G.fx.decal('crater', g.x, g.z, 3, 30, undefined, 1, { y: e.pos.y });
              G.fx.dust(e.pos.clone().setY(e.pos.y + 0.2), 16, 1.6);
              G.audio.play('land');
            }
            if (e.dead) { this.held = null; st.holding = null; }
          } else if (this.chainStep('quad')) {
            // fourth punch in a row: all four fists come down together
            this.startAtk('smash', 0.48);
            this.cool('punch', 0.75);
            this.smashT = 0.24;
          } else {
            const fd = this.facingDir(_v);
            const c = this.center().addScaledVector(fd, 2.2).setY(this.pos.y + 1.8);
            const n = E.aoe(c, 2.6, 30, { knock: 12, up: 6, from: this.pos });
            G.world.smash(c.clone().setY(this.pos.y + 0.5), 1.2);
            // punching a car shoves it
            const car = G.world.nearestCar(c, 1.5);
            if (car && car.state === 'parked') { car.group.position.addScaledVector(fd, 1.2); G.world.resolveCircle(car.group.position, 1.5); car.group.rotation.y += rand(-0.1, 0.1); G.audio.play('hit'); }
            if (n) { G.audio.play('punch'); G.fx.shake(0.18); }
            else G.audio.play('whoosh', 0.2);
          }
        }
        if (this.smashT >= 0 && (this.smashT -= dt) < 0) {
          const c = this.pos.clone().addScaledVector(this.facingDir(_v), 2.6);
          E.aoe(c.clone().setY(this.pos.y + 1), 4.4, 55, { knock: 18, up: 11, stun: 1 });
          G.world.smash(c.clone().setY(this.pos.y + 0.4), 2.2);
          G.fx.decal('crater', c.x, c.z, 4, 30, undefined, 1, { y: this.pos.y });
          G.fx.ring(c.clone().setY(this.pos.y + 0.3), 0xffe0c0, 1, 6, 0.4, { intensity: 1.1 });
          G.fx.dust(c.clone().setY(this.pos.y + 0.2), 20, 2);
          G.fx.shake(0.6);
          G.audio.play('land'); G.audio.play('punch');
        }
        if (this.swingT >= 0 && (this.swingT -= dt) < 0 && this.held?.kind === 'tree') this.treeImpact(this.held.ref, this.swingFin);
        if (R && free && this.ready('clap')) {
          this.cool('clap');
          this.startAtk('clap', 0.7);
          this.clapT = 0.38;
        }
        if (this.clapT >= 0) {
          this.clapT -= dt;
          if (this.clapT < 0) {
            const c = this.center().addScaledVector(this.facingDir(_v), 1.5);
            G.fx.ring(new V3(this.pos.x, this.pos.y + 0.5, this.pos.z), 0xfff0d0, 1, 16, 0.6, { intensity: 1.6 });
            G.fx.ring(c, 0xffffff, 0.5, 9, 0.45, { vertical: true, lookAt: this.pos.clone().setY(c.y), intensity: 1.5 });
            G.fx.burst(c, 0xffffff, 0.4, 3, 0.25, 0.6);
            G.fx.dust(new V3(this.pos.x, 0.3, this.pos.z), 30, 2.6);
            E.aoe(c, 14, 35, { knock: 26, up: 9, stun: 1.5 });
            G.world.glassShatter(this.pos, 34);
            G.world.smash(this.pos, 5, 1.3);
            G.world.blast(this.pos, 16, 26);
            G.fx.shake(1.1);
            G.audio.play('clap');
            G.hud.flash('#ffffff', 0.25, 0.25);
          }
        }
        if (Input.hit('KeyE') && free && this.ready('grab')) {
          this.cool('grab');
          if (this.held) this.throwHeld();
          else {
            // small robots (no bosses, no fliers), cars, and trees, lamp posts and traffic lights
            // (all in world.trees): grab whichever is closest in front
            const front = this.pos.clone().addScaledVector(this.facingDir(_v), 2.2);
            const flat = (x, z) => Math.hypot(x - front.x, z - front.z);
            const cands = [];
            const en = E.nearest(front, 3.4, (e) => !e.boss && !e.flying && !e.grabbed);
            if (en) cands.push(['enemy', en, flat(en.pos.x, en.pos.z) - 0.5]);
            const car = G.world.nearestCar(front, 3.2);
            if (car) cands.push(['car', car, flat(car.pos.x, car.pos.z)]);
            const tree = G.world.nearestTree(front, 3.6);
            if (tree) cands.push(['tree', tree, tree.group ? flat(tree.group.position.x, tree.group.position.z) : flat(tree.x, tree.z)]);
            cands.sort((a, b) => a[2] - b[2]);
            const pick = cands[0]?.[0];
            if (pick === 'tree') {
              G.world.uproot(tree);
              this.held = { kind: 'tree', ref: tree };
              st.holding = 'tree';
              G.audio.play('grab'); G.audio.play('crack');
              G.fx.shake(0.35);
              const what = G.world.propName(tree);
              G.hud.toast(`${what === 'tree' ? 'Uprooted a tree' : `Ripped up a ${what}`}! LMB to swing it, E to throw.`, 1.8);
            } else if (pick === 'enemy') {
              this.held = { kind: 'enemy', ref: en };
              E.grab(en);
              st.holding = 'enemy';
              G.audio.play('grab');
              G.hud.toast('Grabbed! LMB to pound it, E to throw.', 1.6);
            } else if (pick === 'car') {
              this.held = { kind: 'car', ref: car };
              car.state = 'held';
              st.holding = 'car';
              G.audio.play('grab');
              G.fx.dust(car.pos.clone().setY(0.3), 8, 1.4);
              G.hud.toast('Lifted a car! E to throw.', 1.4);
            } else G.hud.toast('Nothing to grab.', 0.8);
          }
        }
        // carry
        if (this.held) {
          const fd = this.facingDir(_v);
          if (this.held.kind === 'enemy') {
            const e = this.held.ref;
            if (e.dead) { this.held = null; st.holding = null; }
            // (Skyhook: hoisted overhead, wrestler-style, all the way down)
            else if (this.skyhook?.e === e) { e.pos.copy(this.pos).addScaledVector(fd, 0.4).setY(this.pos.y + this.height + 0.5); e.yaw = this.facing + Math.PI; }
            else { e.pos.copy(this.pos).addScaledVector(fd, 1.7).setY(this.pos.y + 1.4); e.yaw = this.facing + Math.PI; }
          } else if (this.held.kind === 'tree') {
            // placed after the model animates (see update), so it sits in this frame's fists
          } else {
            const car = this.held.ref;
            car.group.position.copy(this.pos).setY(this.pos.y + 4.4);
            car.group.rotation.set(0, this.facing + Math.PI / 2, 0);
          }
        }
        break;
      }
      // ============================================================ VELOCIRAZOR
      case 'velo': {
        // Wall Flip: F (or LMB) on a wall-run, with the marker on someone (flipPrompt)
        if ((Input.hit('KeyF') || Lp) && this.wallRun && !this.wallFlip && !this.cyclone) {
          if (this.flipT) this.startFlip(this.flipT);
          else if (!this.ready('flip')) G.hud.toast('Wall Flip is recharging.', 0.8);
          else G.hud.toast(`No one to dive at: Wall Flip needs an enemy within ${FLIP.range} m out from the wall.`, 1.4);
        }
        if (Lp && this.ready('strike') && !this.vortex && !this.cyclone && !this.wallFlip && !this.wallRun && !this.cling) {
          this.cool('strike');
          // ground only: anything up in the air (flung, flying, on a roof) is out of reach of the
          // blitz (the cyclone and the wall flip are what get at those)
          const low = (e) => !e.flying && !e.launched && !(e.lifted > 0) && !e.grabbed && Math.abs(e.pos.y - this.pos.y) < 2.2;
          let t = this.aim.target;
          if (t && (t.pos.distanceTo(this.pos) > 32 || !low(t))) t = null;
          if (!t) t = E.nearest(this.pos.clone().addScaledVector(this.aimFlat(), 5), 9, low);
          const from = this.pos.clone();
          let to;
          if (t) {
            const c = t.pos.clone(); const d = _v.subVectors(from, c).setY(0).normalize();
            to = c.addScaledVector(d, t.radius + 0.9); to.y = G.world.groundY(to.x, to.z, t.pos.y + 1);
          } else {
            const d = this.aimFlat();
            const len = Math.min(G.world.raycast(from.clone().setY(from.y + 0.6), d, 12) - 0.6, 12);
            to = from.clone().addScaledVector(d, Math.max(len, 0));
          }
          this.dash = { from, to, t: 0, dur: 0.11, target: t, kind: 'strike', fin: this.chainStep('velo') };
          this.startAtk('strike', 0.25);
          G.audio.play('whoosh');
        }
        if (Input.hit('KeyE') && this.ready('tie') && !this.vortex && !this.cyclone && !this.wallFlip) {
          let t = this.aim.target;
          if (!t || t.pos.distanceTo(this.pos) > 25 || t.boss) t = E.nearest(this.pos, 16, (e) => !e.boss && !e.flying && !e.tied);
          if (t) {
            this.cool('tie');
            const from = this.pos.clone();
            const d = _v.subVectors(from, t.pos).setY(0).normalize();
            const to = t.pos.clone().addScaledVector(d, t.radius + 1);
            to.y = G.world.groundY(to.x, to.z, t.pos.y + 1);
            this.dash = { from, to, t: 0, dur: 0.12, target: t, kind: 'tie' };
            G.audio.play('whoosh');
          } else G.hud.toast('No one close enough to tie up.', 0.9);
        }
        // RMB (hold): Cyclone Lift (updateCyclone)
        if (Input.mousePressed[2] && R && !this.cyclone) this.tryCyclone();
        break;
      }
      // ============================================================ SHARDJAW
      case 'shard': {
        this.prism = Input.down('ShiftLeft') || Input.down('ShiftRight');
        // V or the mouse wheel: swap between shooting and the gem sword
        if ((Input.hit('KeyV') || Input.wheel) && !this.spireAim) this.setSword(!this.sword);
        if (this.sword && L && this.ready('sword') && !this.prism && !this.spireAim) this.swordSwing();
        if (this.swordHit && (this.swordHit.t -= dt) <= 0) { const s = this.swordHit; this.swordHit = null; this.swordStrike(s.step); }
        if (L && !this.sword && this.ready('shard') && !this.prism) {
          this.cool('shard');
          this.startAtk('shard', 0.3);
          this.faceAim(99, 1);
          const src = m.handWorld(1, new V3());
          const dir = this.aimFrom(src, new V3());
          // third volley in a row: SHARD STORM, a seven-shard fan
          const fin = this.chainStep('shard'), n = fin ? 3 : 1;
          for (let k = -n; k <= n; k++) {
            const d = dir.clone().applyAxisAngle(UP, k * (fin ? 0.085 : 0.07));
            G.proj.spawn('shard', src, d.multiplyScalar(58), { owner: 'player', dmg: fin ? 20 : 16 });
          }
          G.audio.play('shard');
          if (fin) { this.cool('shard', 0.7); G.audio.play('crystal'); G.fx.emit('add', src, { count: 18, color: 0x5affa0, spread: 4, life: [0.2, 0.4], size: [0.08, 0.16], intensity: 2.5 }); }
        }
        if (R && this.ready('wall')) {
          this.cool('wall');
          this.startAtk('wall', 0.45);
          this.faceAim(99, 1);
          const d = this.aimFlat();
          const c = this.pos.clone().addScaledVector(d, 5);
          G.crystals.wall(c, new V3(-d.z, 0, d.x));
          G.audio.play('crystal');
          G.fx.shake(0.25);
        }
        if (Input.hit('KeyE') && this.ready('cage')) {
          let t = this.aim.target;
          if (t?.rival != null) t = null; // crystal cages hold robots, not other players
          if (!t || t.pos.distanceTo(this.pos) > 40) t = E.nearest(this.pos, 18, (e) => !e.caged && e.rival == null);
          if (t && !t.caged) {
            this.cool('cage');
            this.startAtk('cage', 0.45);
            this.faceAim(99, 1);
            G.crystals.cage(t);
            G.fx.beam(m.handWorld(0, new V3()), E.center(t, new V3()), 0x39ff7a, 0.08, 0.25);
          } else G.hud.toast('No target for a cage.', 0.8);
        }
        if (Input.hit('KeyF') && this.ready('hammer')) {
          this.cool('hammer');
          this.startAtk('hammer', 0.6);
          this.hammerT = 0.32;
          this.faceAim(99, 1);
        }
        if (this.hammerT >= 0) {
          this.hammerT -= dt;
          if (this.hammerT < 0) {
            const c = this.pos.clone().addScaledVector(this.facingDir(_v), 2.6);
            G.crystals.spikes(c, 9, 2.6);
            E.aoe(c.clone().setY(c.y + 1), 4.2, 50, { knock: 12, up: 8, stun: 0.6 });
            G.world.smash(c, 2.5);
            G.fx.decal('crater', c.x, c.z, 3.5, 25, undefined, 1, { y: this.pos.y });
            G.fx.dust(c, 12, 1.4);
            G.fx.shake(0.5);
            G.audio.play('land'); G.audio.play('crystal');
          }
        }
        // SPIRE LAUNCH: hold C to lock on (the reticle), release to throw it to the sky
        if (Input.hit('KeyC')) {
          if (this.ready('spire') && !this.spire) this.spireAim = true;
          else G.hud.toast('Spire Launch is recharging.', 0.8);
        }
        if (this.spireAim) {
          const t = this._spireT = this.spireTarget();
          const at = t && this.screenOf(E.center(t, _v2));
          G.hud.setHook(at, at ? 'lock spire' : null);
          if (at) G.hud.el.hookLbl.textContent = 'SPIRE LAUNCH!';
          if (!Input.down('KeyC')) { // (a tap locks and throws in one go)
            this.spireAim = false;
            G.hud.setHook(null);
            if (t) this.spireLaunch(t);
            else G.hud.toast('Spire Launch: no robot or rival on the ground in front of him.', 1.2);
          }
        }
        break;
      }
    }
  }

  aimFlat() { const d = this.aim.dir.clone().setY(0); if (d.lengthSq() < 1e-4) d.copy(this.facingDir()); return d.normalize(); }

  throwHeld() {
    const h = this.held;
    const st = this.st;
    this.startAtk('throw', 0.35);
    this.faceAim(99, 1);
    const src = this.pos.clone().setY(this.pos.y + (h.kind === 'car' ? 4.4 : 2));
    const dir = this.aimFrom(src, new V3());
    if (h.kind === 'enemy') G.enemies.throwEnemy(h.ref, dir.multiplyScalar(32).add(new V3(0, 5, 0)));
    else if (h.kind === 'tree') {
      // hurled end over end; projectiles.js keeps it spinning about its middle
      const t = h.ref;
      t.state = 'flying';
      t.group.rotation.set(0, Math.atan2(dir.x, dir.z), 0, 'YXZ');
      G.proj.spawn('tree', this.pos.clone().setY(this.pos.y + 3.6), dir.setY(Math.max(dir.y, -0.1)).normalize().multiplyScalar(28).add(new V3(0, 7, 0)), { owner: 'player', dmg: 70, tree: t, life: 6 });
    } else {
      const car = h.ref;
      car.state = 'flying';
      G.proj.spawn('car', src, dir.multiplyScalar(30).add(new V3(0, 6, 0)), { owner: 'player', dmg: 90, car });
    }
    this.held = null; st.holding = null;
    G.audio.play('throw');
    G.fx.shake(0.3);
  }

  // the swung tree hits the street where its crown comes down
  treeImpact(t, fin) {
    const g = t.group;
    g.updateMatrixWorld(true);
    const c = g.localToWorld(new V3(0, t.top * 0.85, 0));
    c.y = G.world.groundY(c.x, c.z, this.pos.y + 1);
    const n = G.enemies.aoe(c.clone().setY(c.y + 1), fin ? 5 : 3.4, fin ? 70 : 40, { ...(fin ? { knock: 22, up: 12, stun: 1.2 } : { knock: 16, up: 6, stun: 0.4 }), burn: t.fire ? 2 : 0 });
    G.world.smash(c.clone().setY(c.y + 0.4), fin ? 3 : 1.8);
    G.world.propBurst(t, c.clone().setY(c.y + 1.5), fin ? 50 : 22);
    if (t.fire) { G.fx.emit('add', c.clone().setY(c.y + 1), { count: fin ? 40 : 18, color: 0xff7a20, spread: 7, up: 4, life: [0.3, 0.7], size: [0.2, 0.5], intensity: 2.4, drag: 1.4 }); G.world.heatArea(c, fin ? 4 : 2.5, 0.8); }
    G.fx.dust(c.clone().setY(c.y + 0.2), fin ? 22 : 10, fin ? 2.4 : 1.5, 0x6a5a44);
    if (fin) { G.fx.decal('crater', c.x, c.z, 4.5, 30, undefined, 1, { y: c.y }); G.fx.ring(c.clone().setY(c.y + 0.3), 0xd8c8a0, 1, 7, 0.45, { intensity: 1 }); }
    G.fx.shake(fin ? 0.7 : 0.35);
    G.audio.play(n ? 'punch' : 'land');
    if (fin) G.audio.play('crack');
    // every blow splinters the trunk a little; it doesn't last forever
    t.hp -= fin ? 2 : 1;
    if (t.hp <= 0) {
      G.world.splinter(t, c);
      this.held = null; this.st.holding = null;
      G.hud.toast(t.prop === 'tree' ? 'The tree splinters apart!' : `The ${G.world.propName(t)} snaps apart!`, 1.2);
    }
  }

  updateDash(dt) {
    const d = this.dash;
    d.t += dt;
    const k = Math.min(d.t / d.dur, 1);
    this.pos.lerpVectors(d.from, d.to, k);
    this.facing = Math.atan2(d.to.x - d.from.x, d.to.z - d.from.z);
    this.moveYaw = this.facing;
    this.vel.set(0, 0, 0);
    this.speed = 40;
    for (let i = 0; i < 3; i++) G.fx.emit('add', _v.lerpVectors(d.from, d.to, k - i * 0.05).setY(this.pos.y + 0.8), { count: 1, color: 0x3a8cff, spread: 0.2, life: [0.2, 0.35], size: [0.4, 0.6], intensity: 2.2 });
    if (k >= 1) {
      const t = d.target;
      if (t && !t.dead && !(d.kind === 'strike' && (t.launched || Math.abs(t.pos.y - this.pos.y) > 3.2))) { // (flung up out of reach meanwhile: a whiff)
        const c = G.enemies.center(t, new V3());
        if (d.kind === 'strike') {
          G.enemies.damage(t, 26, { stun: 1.3, trip: 1.3, knock: dirFromYaw(this.facing, new V3()).multiplyScalar(6).setY(3) });
          G.fx.sparks(c, 0x9ad0ff, 14, 9);
          G.audio.play('punch');
          if (d.fin) {
            // RAZOR FLURRY: a dozen cuts in a blink on everything around the target
            G.enemies.aoe(c, 5, 22, { exclude: t, stun: 1.5, knock: 4, up: 3 });
            if (!t.dead) G.enemies.damage(t, 20, { stun: 1.5 });
            for (let k = 0; k < 4; k++) G.fx.sparks(c.clone().add(new V3(rand(-2, 2), rand(-0.5, 1), rand(-2, 2))), 0x9ad0ff, 8, 8);
            G.fx.ring(c.clone().setY(t.pos.y + 0.3), 0x5aa8ff, 0.5, 5.5, 0.35, { intensity: 1.4 });
            G.fx.shake(0.3);
            G.audio.play('whoosh');
          }
        } else {
          G.enemies.tie(t);
          G.enemies.damage(t, 10, {});
          G.fx.ring(c, 0x5aa8ff, 0.4, t.radius + 0.6, 0.4, { vertical: false });
          G.audio.play('tie');
          G.hud.toast('Tied up!', 0.8);
        }
      }
      this.dash = null;
      this.speed = d.kind === 'strike' ? 14 : 6;
    }
  }

  updateVortex(dt) {
    const v = this.vortex;
    v.t += dt;
    v.a += dt * 9;
    const nx = v.c.x + Math.cos(v.a) * v.r, nz = v.c.z + Math.sin(v.a) * v.r;
    this.vel.set((nx - this.pos.x) / dt, this.vel.y, (nz - this.pos.z) / dt);
    this.pos.x = nx; this.pos.z = nz;
    this.vel.x = 0; this.vel.z = 0;
    this.facing = v.a + Math.PI; // tangent direction (counter-clockwise)
    this.facing = Math.atan2(-Math.sin(v.a), Math.cos(v.a));
    this.moveYaw = this.facing;
    this.speed = 32;
    const power = Math.min(v.t / 0.8, 1);
    G.enemies.vortexPull(v.c, 13, dt, power);
    if ((this.vortexHitT -= dt) <= 0 && G.enemies.list.some((e) => e.lifted > 0)) { this.vortexHitT = 0.5; G.combo.hit(); }
    G.world.vortex(v.c, 14, dt);
    const fx = G.fx;
    for (let i = 0; i < 3; i++) {
      const a = rand(0, 6.28), r = rand(0.5, 5) * power, h = rand(0, 8) * power;
      fx.emit('norm', new V3(v.c.x + Math.cos(a) * r, h, v.c.z + Math.sin(a) * r), { add: false, count: 1, color: 0x9a8f80, spread: 0.5, vel: { x: -Math.sin(a) * 12, y: 4, z: Math.cos(a) * 12 }, life: [0.4, 0.8], size: [0.5, 1], grow: 1.6, alpha: 0.4, drag: 1 });
    }
    if (Math.random() < 0.4) fx.ring(new V3(v.c.x, rand(0.3, 6) * power, v.c.z), 0x6ab0ff, 1, 3 + power * 3, 0.4, { intensity: 0.9 });
    this.trail.push(this.center(), UP, 1.5); this.trail.update();
    this.trail2.push(this.model.emblemWorld(new V3()), UP, 2); this.trail2.update();
  }

  endVortex() {
    G.enemies.vortexRelease();
    this.vortex = null;
    this.speed = 20;
    this.moveYaw = this.facing;
  }
}
