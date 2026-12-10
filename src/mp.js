// Multiplayer: co-op against the robot waves, or versus (first to KO_GOAL knockouts).
//
// Who owns what
//   * every machine owns its own player: it moves him, applies the damage he takes, and sends
//     his state 20 times a second ('st');
//   * co-op: the host owns the robots and the waves. It sends a snapshot of every robot 20 times
//     a second ('snap'); guests show stand-ins (replicas) and send the blows they land to the host
//     ('hits'), plus what they do to robots with their hands ('op': grab, throw, piledrive, tie);
//   * robots on the host hunt whichever player is nearest; a hit on a guest is sent to it ('hurt').
//     Their bullets, water, oil and missiles are copied to every machine, and each machine's copy
//     hits only its own player, so nobody waits on the network to dodge;
//   * versus: other players are added to the robot list as "rivals", so every attack already
//     aims at and hits them; the damage goes to that player's machine as a 'hurt'.
//
// Effects (particles, decals, sounds, smashed glass, crystal walls, thrown cars...) are recorded at
// the API boundary on the machine that causes them and replayed everywhere else. See CAPTURE.
import * as THREE from 'three';
import { G } from './state.js';
import { Net } from './net.js';
import { Input } from './input.js';
import { BUILDERS } from './models.js';
import { FORMS, gripTree, skyPose, layPose } from './player.js';
import { Ribbon } from './effects.js';
import { V3, clamp, wrapAngle, dirFromYaw } from './util.js';

const TICK = 0.05;                 // network updates: 20 a second
const PVP = 0.6;                   // player-vs-player damage scale (the aliens were tuned on robots)
export const KO_GOAL = 5;          // versus: knockouts to win
const RESPAWN = { coop: 10, versus: 3 };
const HEAR = 60;                   // another player's sounds carry this far
const MAX_OPS = 200;               // effect calls per update; beyond it the cosmetic ones are dropped
export const SLOT_COLORS = ['#39ff7a', '#5aa8ff', '#ffb020', '#ff5aa8'];
// starting spots: co-op together on the main street, versus spread out over the crossroads
const SPAWN_COOP = [[0, 22], [3, 22], [-3, 22], [0, 25.5]];
const SPAWN_VS = [[0, 22], [0, -22], [22, 0], [-22, 0]];

// The calls recorded and replayed. Each runs where it is called, so a nested one (an explosion's
// own sparks) isn't recorded twice: only the outermost call is.
const CAPTURE = {
  fx: ['emit', 'sparks', 'smoke', 'fire', 'water', 'steam', 'dust', 'debris', 'explosion', 'decal', 'ring', 'beam', 'burst', 'light'],
  world: ['heatArea', 'heatBarrier', 'smash', 'hitHydrants', 'wind', 'blast', 'vortex', 'glassShatter', 'uproot', 'leafBurst', 'fell', 'splinter', 'addZone', 'igniteCar', 'igniteTree', 'wreckCar', 'evaporate'],
  crystals: ['wall', 'cage', 'spikes', 'pillar'],
  audio: ['play'],
  proj: ['spawn'],
  enemies: ['addSonic', 'dropOrb'],
};
const KEYS = Object.entries(CAPTURE).flatMap(([o, names]) => names.map((n) => `${o}.${n}`));
const KEY_ID = new Map(KEYS.map((k, i) => [k, i]));
const COSMETIC = new Set(['fx.emit', 'fx.smoke', 'fx.steam', 'fx.fire', 'fx.water', 'fx.dust', 'world.wind', 'world.vortex', 'world.heatArea']);

const r3 = (n) => Math.round(n * 1000) / 1000;
const r2 = (n) => Math.round(n * 100) / 100;
const _v = new V3(), _v2 = new V3();

// arguments -> JSON: vectors as {V:[x,y,z]}, cars/trees/robots/barriers as {R:[kind,id]}
function ser(v, depth = 0) {
  if (v == null) return null;
  const t = typeof v;
  if (t === 'number') return Number.isFinite(v) ? r3(v) : 0;
  if (t === 'string' || t === 'boolean') return v;
  if (t !== 'object' || depth > 3) return null;
  if (v.isVector3) return { V: [r3(v.x), r3(v.y), r3(v.z)] };
  if (v.isColor) return v.getHex();
  if (v.netRef) return { R: v.netRef };
  if (v.isObject3D || v.isMaterial || v.isTexture) return null;
  if (Array.isArray(v)) return v.map((x) => ser(x, depth + 1));
  const o = {};
  for (const k in v) {
    const s = ser(v[k], depth + 1);
    if (s !== null) o[k] = s;
  }
  return o;
}

function resolve([kind, id]) {
  switch (kind) {
    case 'E': return G.enemies.byId.get(id) ?? null;
    case 'C': return G.world.cars[id] ?? null;
    case 'T': return G.world.treeById.get(id) ?? null;
    case 'B': return G.world.barriers[id] ?? null;
  }
  return null;
}
function de(v) {
  if (v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(de);
  if (v.V) return new V3(v.V[0], v.V[1], v.V[2]);
  if (v.R) return resolve(v.R);
  const o = {};
  for (const k in v) o[k] = de(v[k]);
  return o;
}

// ======================================================================== name tag
// floats over another player: name, and a health bar
class Tag {
  constructor(name, color) {
    this.name = name; this.color = color; this.key = '';
    this.c = document.createElement('canvas');
    this.c.width = 256; this.c.height = 64;
    this.tex = new THREE.CanvasTexture(this.c);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, depthTest: false, transparent: true, toneMapped: false }));
    this.sprite.scale.set(2.6, 0.65, 1);
    this.sprite.renderOrder = 10;
    G.scene.add(this.sprite);
  }
  draw(frac, down) {
    const key = `${Math.round(frac * 40)}|${down}`;
    if (key === this.key) return;
    this.key = key;
    const x = this.c.getContext('2d');
    x.clearRect(0, 0, 256, 64);
    x.font = 'bold 26px system-ui, sans-serif';
    x.textAlign = 'center';
    x.lineWidth = 5; x.strokeStyle = 'rgba(0,0,0,0.75)';
    const label = down ? `${this.name} · DOWN` : this.name;
    x.strokeText(label, 128, 28);
    x.fillStyle = down ? '#ff6a6a' : this.color;
    x.fillText(label, 128, 28);
    x.fillStyle = 'rgba(0,0,0,0.6)'; x.fillRect(48, 40, 160, 12);
    x.fillStyle = frac > 0.35 ? this.color : '#ff5a4a'; x.fillRect(50, 42, 156 * clamp(frac, 0, 1), 8);
    this.tex.needsUpdate = true;
  }
  dispose() { G.scene.remove(this.sprite); this.tex.dispose(); this.sprite.material.dispose(); }
}

// ======================================================================== another player
class Remote {
  constructor(id, name, mp) {
    this.mp = mp;
    this.id = this.pid = id;
    this.name = name;
    this.color = SLOT_COLORS[id % 4];
    this.models = {};
    this.form = null; this.model = null;
    const s0 = (mp.coop ? SPAWN_COOP : SPAWN_VS)[id % 4];
    this.pos = new V3(s0[0], 0, s0[1]);
    this.np = this.pos.clone(); this.nv = new V3(); this.age = 0; this.lastT = 0;
    this.facing = Math.PI; this.nFacing = Math.PI;
    this.st = { t: 0, speed: 0, air: false, atk: null, atkT: 0 };
    this.atkDur = 1;
    this.hp = 100; this.maxHp = 100; this.down = false; this.speed = 0;
    this.hd = null;                 // what he's holding: [kind, id]
    this.held = null;               // (robots' code reads G.player.held; a remote's stays empty)
    this.vel = new V3(); this.onGround = true; // robots' stomps write vel.y: sent on as a launch
    this.aim = { point: new V3() };
    this.prism = false; this.vortex = null; this.ray = null; this.hadVortex = false;
    this.seen = false;              // got his first state yet?
    this.flash = 0;
    this.tag = new Tag(name, this.color);
    this.trail = new Ribbon(0x2f7dff, 30, 0.55);
    // versus: a stand-in in the robot list, so every attack can target and hit him
    this.rival = mp.coop ? null : {
      rival: id, pos: this.pos, kv: new V3(), radius: 0.4, height: 1.5, hp: 100, maxHp: 100, yaw: 0,
      boss: true, flying: false, dead: true, grabbed: false, caged: null, tied: 0, stun: 0, trip: 0, lifted: 0,
    };
    if (this.rival) G.enemies.list.push(this.rival);
    this.setForm('boy', false);
  }

  get radius() { return FORMS[this.form].radius; }
  get height() { return FORMS[this.form].height; }
  center(out = new V3()) { return out.copy(this.pos).setY(this.pos.y + this.height * 0.55); }
  isFast() { return this.form === 'velo' && this.speed > 18; }

  // a robot (on the host) hits this player: his own machine applies it
  hurt(dmg, type, o = {}) {
    if (this.down || G.over) return 'immune';
    if (this.form === 'shard' && this.prism && type === 'laser') return 'reflect'; // the host bends the beam
    this.mp.send(this.id, { k: 'hurt', d: r2(dmg), ty: type, atk: o.attacker?.id ?? -1 });
    return 'hit';
  }
  // after a robot thinks at him: a stomp or a flood throws him up in the air
  afterThink() {
    if (this.vel.y > 0) this.mp.send(this.id, { k: 'launch', vy: r2(this.vel.y) });
    this.vel.set(0, 0, 0);
  }

  model0(f) {
    if (!this.models[f]) {
      const m = BUILDERS[f]();
      m.root.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
      m.root.visible = false;
      for (const mat of m.emblems || []) mat.color.set(0x39ff7a).multiplyScalar(1.3);
      G.scene.add(m.root);
      this.models[f] = m;
    }
    return this.models[f];
  }
  setForm(f, fx = true) {
    if (!FORMS[f]) return;
    if (this.model) this.model.root.visible = false;
    const was = this.form;
    this.form = f;
    this.model = this.model0(f);
    if (this.rival) { this.rival.radius = this.radius; this.rival.height = this.height; }
    if (this.form !== 'velo') this.trail.clear();
    if (!fx || was === f) return;
    const c = this.center();
    if (f === 'boy') {
      G.fx.burst(c, 0xff3030, 0.3, 2.4, 0.6, 0.8, () => this.center());
      G.fx.emit('add', c, { count: 40, color: 0xff3a3a, spread: 6, life: [0.3, 0.7], size: [0.1, 0.2], intensity: 2 });
      if (this.mp.near(this.pos)) G.audio.play('revert');
    } else {
      G.fx.burst(c, 0x39ff7a, 0.3, this.height * 1.3, 0.75, 0.9, () => this.center());
      G.fx.emit('add', c, { count: 70, color: 0x39ff7a, spread: 9, life: [0.4, 0.9], size: [0.1, 0.25], intensity: 2.5, drag: 2 });
      G.fx.ring(new V3(this.pos.x, this.pos.y + 0.2, this.pos.z), 0x39ff7a, 0.5, 9, 0.6);
      if (this.mp.near(this.pos)) G.audio.play('transform');
    }
  }

  apply(s) {
    const first = !this.seen;
    this.seen = true;
    if (s.f !== this.form) this.setForm(s.f, !first);
    const now = performance.now() / 1000;
    if (!first) {
      // velocity from consecutive updates, to glide between them
      const dt = Math.max(now - this.lastT, 0.02);
      this.nv.set((s.p[0] - this.np.x) / dt, (s.p[1] - this.np.y) / dt, (s.p[2] - this.np.z) / dt);
      if (this.nv.lengthSq() > 60 * 60) this.nv.set(0, 0, 0);
    }
    this.lastT = now;
    this.np.set(s.p[0], s.p[1], s.p[2]);
    this.age = 0;
    if (first) this.pos.copy(this.np);
    this.nFacing = s.y;
    this.speed = s.sp;
    this.st = s.st || this.st;
    this.atkDur = s.ad || 1;
    this.hp = s.hp; this.maxHp = s.mh;
    const down = !!s.dn;
    if (down !== this.down) {
      this.down = down;
      const c = this.center();
      if (down) {
        G.fx.burst(c, 0xff3030, 0.3, 3, 0.8);
        if (this.mp.near(this.pos)) G.audio.play('revert');
      } else {
        this.pos.copy(this.np);
        G.fx.burst(c, 0x39ff7a, 0.3, 2.2, 0.5, 0.7);
      }
    }
    this.hold(s.hd || null);
    this.vortex = s.vx || null;
    this.prism = !!s.pr;
    this.ray = s.ry || null;
    if (s.ax) this.aim.point.set(s.ax[0], s.ax[1], s.ax[2]);
    if (this.rival) {
      this.rival.dead = this.down;
      this.rival.hp = this.hp; this.rival.maxHp = this.maxHp;
    }
  }

  // what he holds; letting go of a car sets it down (a throw has already turned it into a projectile)
  hold(hd) {
    const prev = this.hd, W = G.world;
    if (prev && hd && prev[0] === hd[0] && prev[1] === hd[1]) return;
    if (prev?.[0] === 'car') {
      const car = W.cars[prev[1]];
      if (car && car.state === 'held') {
        car.state = 'parked';
        car.group.position.set(this.pos.x, 0, this.pos.z);
        car.group.rotation.set(0, Math.round(car.group.rotation.y / (Math.PI / 2)) * (Math.PI / 2), 0);
        W.setCarExtents(car);
        W.resolveCircle(car.group.position, 1.6);
      }
    }
    this.hd = hd;
    if (hd?.[0] === 'car') { const car = W.cars[hd[1]]; if (car) car.state = 'held'; }
    if (hd?.[0] === 'tree') {
      const t = W.treeById.get(hd[1]);
      if (t && !t.group) this.mp.as(null, () => W.uproot(t)); // (normally already replayed)
      if (t) t.state = 'held';
    }
  }

  update(dt) {
    G.ult.spectate(this, dt);
    if (!this.seen) return;
    this.age += dt;
    // In this player's Quadbrute's fists (Player.skyhookPose puts him there), his Velocirazor's
    // funnel (Player.updateCyclone) or his Cinderskull's grab (Player.cgPlace), or just slammed
    // down by the Quadbrute (held where it put him until his own updates catch up): not where his
    // machine says. Otherwise the move was cut short.
    if (this.carried && G.me.skyhook?.e !== this.rival && !G.me.cyclone?.ts.some((t) => t.e === this.rival) && G.me.cgrab?.pin !== this.rival) this.carried = false;
    if (this.pinT > 0) this.pinT -= dt;
    if (!this.carried && !(this.pinT > 0)) {
      const want = _v.copy(this.np).addScaledVector(this.nv, Math.min(this.age, 0.15));
      if (this.pos.distanceToSquared(want) > 100) this.pos.copy(want);
      else this.pos.lerp(want, 1 - Math.exp(-dt * 16));
    }
    this.facing += wrapAngle(this.nFacing - this.facing) * (1 - Math.exp(-dt * 16));
    const st = this.st;
    st.t = (st.t || 0) + dt;
    if (st.atk) st.atkT = Math.min(1, (st.atkT || 0) + dt / this.atkDur);
    const m = this.model;
    m.root.visible = !this.down && !(this.flash > 0 && Math.sin(st.t * 60) > 0);
    this.flash -= dt;
    if (!this.down) {
      m.anim(st, dt);
      if (this.carried) { m.root.position.copy(this.carry.root); m.root.quaternion.copy(this.carry.q); }
      // (slammed flat by one: lay; until his own updates say so, flat as soon as he's put down)
      else if (st.lay || this.pinT > 0) layPose(m, this.pos, this.facing, this.pinT > 0 ? Math.max(st.lay || 0, 1) : st.lay);
      // (a Quadbrute mid-Skyhook flips or spins: hkP, hkY)
      else skyPose(m, this.pos, this.height, st.hkP || 0, this.facing + (st.hkY || 0), st.hkR || 0);
    }
    // held things follow his hands
    const W = G.world;
    if (this.hd && !this.down) {
      const [k, i] = this.hd;
      if (k === 'car') {
        const car = W.cars[i];
        if (car?.state === 'held') {
          car.group.position.copy(this.pos).setY(this.pos.y + 4.4);
          car.group.rotation.set(0, this.facing + Math.PI / 2, 0);
        }
      } else if (k === 'tree' && this.form === 'quad') {
        const t = W.treeById.get(i);
        if (t?.group && t.state === 'held') gripTree(m, this.pos, t);
      }
    }
    // Cinderskull's heat ray
    const ray = this.mp.rayMesh(this);
    ray.visible = !!this.ray && !this.down;
    if (ray.visible) {
      const r = this.ray;
      ray.position.set(r[0], r[1], r[2]);
      ray.quaternion.set(r[3], r[4], r[5], r[6]);
      ray.scale.set(r[7], r[8], r[9]);
    }
    // Velocirazor's streak
    if (this.form === 'velo' && !this.down) {
      this.trail.push(this.center(_v2), new V3(0, 1, 0), clamp((this.speed - 8) / 20, 0, 1) * 1.6);
      this.trail.update();
    }
    this.tag.sprite.visible = true;
    this.tag.sprite.position.set(this.pos.x, this.pos.y + this.height + 0.75, this.pos.z);
    this.tag.draw(this.maxHp ? this.hp / this.maxHp : 0, this.down);
  }

  dispose() {
    G.ult.unspectate(this);
    this.hold(null);
    for (const k in this.models) G.scene.remove(this.models[k].root);
    if (this.rayM) G.scene.remove(this.rayM);
    G.scene.remove(this.trail.mesh);
    this.tag.dispose();
    if (this.rival) {
      this.rival.dead = true;
      const i = G.enemies.list.indexOf(this.rival);
      if (i >= 0) G.enemies.list.splice(i, 1);
    }
  }
}

// ======================================================================== the session
export class Multiplayer {
  constructor({ mode, host, players }) {
    this.mode = mode;
    this.coop = mode === 'coop';
    this.id = Net.id;
    this.host = Net.id === host;
    this.guest = this.coop && !this.host;          // a co-op guest: the host runs the robots
    const n = players.length;
    this.waveScale = this.coop ? 1 + 0.5 * (n - 1) : 1;
    this.bossScale = this.coop ? 1 + 0.6 * (n - 1) : 1;
    this.rec = null; this.depth = 0; this.mute = 0; this.ghost = false;
    this.pfx = []; this.efx = [];
    this.hits = []; this.hurts = new Map();
    this.remotes = new Map();
    this.kos = new Map(players.map((p) => [p.id, 0]));
    this.sendT = 0; this.boardT = 0;
    this.downT = 0; this.lastHitBy = -1; this.lastHitT = -99;
    this.wrap();
    for (const p of players) if (p.id !== this.id) this.remotes.set(p.id, new Remote(p.id, p.name, this));
    G.me.pid = this.id;
    Net.on.m = (m) => this.onMsg(m.from, m.d);
    Net.on.left = (m) => this.onLeft(m.id);
    Net.on.closed = (m) => this.lost(m.why);
    Net.on.drop = () => this.lost('Lost the connection to the game server.');
    this.board = document.getElementById('mpBoard');
    this.board.classList.remove('hidden');
  }

  // ------------------------------------------------------------------ capture & replay
  wrap() {
    const objs = { fx: G.fx, world: G.world, crystals: G.crystals, audio: G.audio, proj: G.proj, enemies: G.enemies };
    this.orig = {}; this.objs = {};
    const mp = this;
    for (const key of KEYS) {
      const [o, name] = key.split('.');
      const obj = objs[o], orig = obj[name];
      const id = KEY_ID.get(key);
      this.orig[key] = orig; this.objs[key] = obj;
      obj[name] = function (...a) {
        if (mp.rec && mp.depth === 0) mp.rec.push([id, a.map((x) => ser(x))]);
        mp.depth++;
        try { return orig.apply(this, a); } finally { mp.depth--; }
      };
    }
  }
  // run fn recording into buf (null: record nothing)
  as(buf, fn) {
    const r = this.rec, d = this.depth;
    this.rec = buf; this.depth = 0;
    try { return fn(); } finally { this.rec = r; this.depth = d; }
  }
  near(p) { return !G.me || G.me.pos.distanceTo(p) < HEAR; }

  // replay effect calls from another machine. remote: the player who made them (null: the host's
  // robots). A player's projectiles come back as harmless ghosts; robots' ones are real here.
  replay(ops, remote) {
    if (!Array.isArray(ops) || !ops.length) return;
    const hear = remote ? this.near(remote.pos) : true;
    this.mute++;
    const r = this.rec;
    this.rec = null;
    try {
      for (const op of ops) {
        const key = KEYS[op?.[0]];
        if (!key || !Array.isArray(op[1])) continue;
        if (key === 'audio.play' && !hear) continue;
        // a top-level reference that doesn't resolve here (a robot that just died) voids the call
        let ok = true;
        const a = op[1].map((x) => { const v = de(x); if (x?.R && !v) ok = false; return v; });
        if (!ok) continue;
        if (key === 'proj.spawn' && !this.prepSpawn(a, !!remote)) continue;
        if (key === 'crystals.cage' && a[0]?.caged) continue;
        try { this.orig[key].apply(this.objs[key], a); } catch (err) { console.warn('[mp] replay', key, err); }
      }
    } finally { this.rec = r; this.mute--; }
  }
  prepSpawn(a, ghost) {
    const [type, pos, vel] = a;
    if (!pos?.isVector3 || !vel?.isVector3) return false;
    const o = a[3] = a[3] || {};
    if (type === 'car') {
      if (!o.car) return false;
      o.car.state = 'flying';
    } else if (type === 'tree') {
      const t = o.tree;
      if (!t?.group || t.state === 'gone') return false;
      t.state = 'flying';
      t.group.rotation.set(0, Math.atan2(vel.x, vel.z), 0, 'YXZ');
    }
    if (ghost) o.ghost = true;
    return true;
  }

  // ------------------------------------------------------------------ damage routing
  // Enemies.damage asks first: true = handled here (sent elsewhere, or not ours to deal)
  intercept(e, amt, o) {
    if (this.mute || this.ghost) return true; // a copy of someone else's action: they deal it
    if (e.rival != null) { this.hitRival(e, amt, o); return true; }
    if (!this.guest) return false;
    if (e.dead) return true;
    // co-op guest: the host owns the robots; send it the blow, show it here straight away
    const k = o.knock?.isVector3 ? [r2(o.knock.x), r2(o.knock.y), r2(o.knock.z)] : 0;
    const prev = o.silent && !k && !o.stun && !o.trip && this.hits.find((h) => h.id === e.id && h.s && !h.k && !h.st && !h.tr);
    if (prev) { prev.a += amt; prev.b = Math.max(prev.b, o.burn || 0); }
    else this.hits.push({ id: e.id, a: amt, k, st: o.stun || 0, tr: o.trip || 0, b: o.burn || 0, s: o.silent ? 1 : 0, m: G.combo?.mult ?? 1 });
    if (!o.noCharge) G.ult?.gain(Math.min(amt, e.hp) / 12);
    if (!o.silent) G.combo?.hit();
    e.hitFlash = 0.1;
    return true;
  }
  hitRival(e, amt, o) {
    const r = this.remotes.get(e.rival);
    if (!r || r.down || G.over) return;
    let h = this.hurts.get(e.rival);
    if (!h) this.hurts.set(e.rival, (h = { d: 0, k: new V3() }));
    h.d += amt * PVP;
    if (!o.noCharge) G.ult?.gain(Math.min(amt * PVP, r.hp) / 12);
    if (o.knock?.isVector3) h.k.add(o.knock);
    if (!o.silent) { G.combo?.hit(); r.flash = 0.12; }
  }
  // versus: this player's Quadbrute caught a rival in the air (Player.skyhookGrab); his machine
  // drops him out of the sky
  yank(pid, from) {
    if (this.coop || this.mute || this.ghost) return;
    this.send(pid, { k: 'yank', p: [r2(from.x), r2(from.y), r2(from.z)] });
  }
  // A flair move threw this rival into the air: his machine launches him (Player.throwUp) at vy,
  // and he takes perM damage a metre for the fall (up to max). name: the move, for his toast.
  throwRival(pid, vy, o = {}) {
    if (this.coop || this.mute || this.ghost) return;
    this.send(pid, { k: 'throw', vy: r2(vy), pm: r2(o.perM ?? 4), mx: r2(o.max ?? 90), n: String(o.name || '').slice(0, 24) });
  }
  // ...Shardjaw's Spire Launch, after throwRival: he hangs at the top for hang seconds and
  // watches it as a cutscene of his own (Player.spireLofted)
  spire(pid, hang) {
    if (this.coop || this.mute || this.ghost) return;
    this.send(pid, { k: 'spire', h: r2(hang) });
  }
  // ...and landed with him: his machine drives him into the street at p
  hookSlam(pid, p) {
    if (this.coop || this.mute || this.ghost) return;
    this.send(pid, { k: 'hookslam', p: [r2(p.x), r2(p.y), r2(p.z)] });
  }
  // versus: this player's Velocirazor whipped up a tornado round a rival, its foot at c
  // (Player.startCyclone): his machine holds him in it as it lifts (Player.cycloned), till the
  // fling (throwRival)
  cyclone(pid, c) {
    if (this.coop || this.mute || this.ghost) return;
    this.send(pid, { k: 'cyclone', c: [r2(c.x), r2(c.y), r2(c.z)] });
  }
  // versus: this player's Cinderskull grabbed a rival (m: 'tackle' or 'carry'); his machine hands
  // him over to it (Player.gripped) and from then on puts him where its updates say. It ends with
  // a 'hookslam' (Hellfire Tackle's blast) or a 'throw' (Sky Carry lets go).
  cgrab(pid, m) {
    if (this.coop || this.mute || this.ghost) return;
    this.send(pid, { k: 'cgrab', m });
  }
  // ...and the rival in his arms hits back (Sky Carry): hurts him and loosens his grip
  cgfight(pid) {
    if (this.coop || this.mute || this.ghost) return;
    this.send(pid, { k: 'cgfight' });
  }
  // guest -> host: what the guest did to a robot with its hands (Enemies.grab/release/throw/pile/tie)
  op(kind, e, arg) {
    if (!this.guest || this.mute || e.id == null) return;
    this.send('host', { k: 'op', o: kind, id: e.id, a: ser(arg) });
  }
  hostOp(from, d) {
    const E = G.enemies, e = E.byId.get(d.id);
    if (!e || e.dead) return;
    const mine = e.holder === from || !e.grabbed;
    switch (d.o) {
      case 'grab': if (!e.grabbed) { e.grabbed = true; e.caged = null; e.holder = from; } break;
      case 'release': if (e.holder === from) { e.grabbed = false; e.holder = null; e.stun = Math.max(e.stun, +d.a || 0.5); } break;
      case 'throw': if (mine) E.throwEnemy(e, de(d.a) ?? new V3()); break;
      case 'pile': if (mine && de(d.a)?.isVector3) E.pile(e, de(d.a)); break;
      case 'tie': E.tie(e); break;
      case 'launch': if (mine && Array.isArray(d.a)) E.launch(e, clamp(+d.a[0] || 0, 0, 60), clamp(+d.a[1] || 0, 0, 3)); break;
      // (Velocirazor's Cyclone Lift: held in the funnel here, as far up as the guest's lift has got)
      case 'cyclone': if (!e.grabbed && de(d.a)?.isVector3) G.me.liftRobot(e, de(d.a), from); break;
      case 'cyfling': if (!e.grabbed) G.me.flingRobot(e, clamp(+d.a || 0, 0, 60), from); break;
    }
  }

  // ------------------------------------------------------------------ robots' targets (host)
  targetFor(e) {
    const ok = (p) => p && !p.down && (p === G.me || (p.seen && this.remotes.get(p.id) === p));
    if (!ok(e.tgt) || G.time > e.tgtUntil) {
      // the closest player, re-checked every few seconds so the pack spreads over the team
      let best = G.me, bd = ok(G.me) ? G.me.pos.distanceToSquared(e.pos) : Infinity;
      for (const r of this.remotes.values()) {
        if (!ok(r)) continue;
        const d = r.pos.distanceToSquared(e.pos);
        if (d < bd) { bd = d; best = r; }
      }
      e.tgt = best; e.tgtUntil = G.time + 3;
    }
    return e.tgt;
  }
  centerOf(pid, out) {
    const r = pid === this.id ? null : this.remotes.get(pid);
    return r ? r.center(out) : G.me.center(out);
  }

  // ------------------------------------------------------------------ the frame
  step(dt, rdt) {
    const P = G.me;
    if (this.menu) { // the menu is open: the game goes on, the player just lets go of the controls
      Input.keys.clear(); Input.pressed.clear();
      Input.mouse = [false, false, false]; Input.mousePressed = [false, false, false];
    }
    if (!G.over) {
      if (P.down) this.tickDown(dt);
      else {
        this.as(this.pfx, () => {
          if (G.ult.active) G.ult.update(rdt);
          else { G.watch.update(dt, rdt); P.update(dt); G.ult.tick(dt); }
        });
      }
    }
    if (this.coop && this.host) {
      this.as(this.efx, () => { this.hostHolds(dt); G.enemies.update(dt); });
      if (!G.over && P.down && [...this.remotes.values()].every((r) => r.down)) G.gameOver(false);
    } else if (this.coop) G.enemies.updateReplicas(dt);
    G.proj.update(dt);
    G.crystals.update(dt);
    // fires burning robots: only the host's (each guest's would be another copy of the same burn)
    if (this.coop && this.host) G.world.update(dt);
    else { this.mute++; try { G.world.update(dt); } finally { this.mute--; } }
    G.fx.update(dt);
    G.combo.update(dt);
    for (const r of this.remotes.values()) r.update(dt);
    if (!this.coop) G.score = this.kos.get(this.id) || 0;
    G.hud.setScore(G.score);
    G.hud.update(rdt);
    if ((this.boardT -= rdt) <= 0) { this.boardT = 0.25; this.drawBoard(); }
    if ((this.sendT -= rdt) <= 0) { this.sendT = TICK; this.flush(); }
  }

  // host: robots held by guests go where those guests' hands are; their vortices pull robots in
  hostHolds(dt) {
    for (const e of G.enemies.list) {
      if (e.holder == null || e.dead) continue;
      const r = this.remotes.get(e.holder);
      if (!r || r.down || !r.seen) { G.enemies.release(e, 0.5); continue; }
      e.pos.copy(r.pos).addScaledVector(dirFromYaw(r.facing, _v), 1.7).setY(r.pos.y + 1.4);
      e.yaw = r.facing + Math.PI;
    }
    for (const r of this.remotes.values()) {
      if (r.vortex && !r.down) {
        G.enemies.vortexPull(_v2.set(r.vortex[0], 0, r.vortex[1]), 13, dt, r.vortex[2]);
        r.hadVortex = true;
      } else if (r.hadVortex) { G.enemies.vortexRelease(); r.hadVortex = false; }
    }
  }

  // ------------------------------------------------------------------ sending
  send(to, d) { Net.to(to, d); }
  trim(ops) {
    if (ops.length <= MAX_OPS) return ops;
    const keep = ops.filter((o) => !COSMETIC.has(KEYS[o[0]]));
    return keep.length <= MAX_OPS ? keep.concat(ops.filter((o) => COSMETIC.has(KEYS[o[0]])).slice(0, MAX_OPS - keep.length)) : keep.slice(-MAX_OPS);
  }
  flush() {
    const P = G.me, st = {};
    for (const k in P.st) { const v = P.st[k]; if (typeof v === 'number') st[k] = r3(v); else if (typeof v !== 'function' && typeof v !== 'object') st[k] = v; }
    const h = P.held;
    const ray = P.rayMesh.visible ? [...P.rayMesh.position.toArray(), ...P.rayMesh.quaternion.toArray(), ...P.rayMesh.scale.toArray()].map(r3) : 0;
    this.send('all', {
      k: 'st', f: P.form, p: [r3(P.pos.x), r3(P.pos.y), r3(P.pos.z)], y: r3(P.facing), sp: r2(P.speed),
      hp: Math.max(0, Math.round(P.hp)), mh: P.maxHp, dn: P.down ? 1 : 0, st, ad: r3(P.atkDur),
      hd: h && h.kind !== 'enemy' && h.ref.netRef ? [h.kind, h.ref.netRef[1]] : 0,
      vx: P.vortex ? [r2(P.vortex.c.x), r2(P.vortex.c.z), r2(Math.min(P.vortex.t / 0.8, 1))] : 0,
      pr: P.prism ? 1 : 0, ry: ray, ax: [r2(P.aim.point.x), r2(P.aim.point.y), r2(P.aim.point.z)],
      ops: this.trim(this.pfx),
    });
    this.pfx = [];
    if (this.hits.length) { this.send('host', { k: 'hits', l: this.hits.map((x) => ({ ...x, a: r2(x.a) })) }); this.hits = []; }
    for (const [pid, h] of this.hurts) {
      if (h.d > 0) this.send(pid, { k: 'hurt', d: r2(h.d), ty: 'pvp', kn: [r2(h.k.x * PVP), r2(h.k.y * PVP), r2(h.k.z * PVP)] });
    }
    this.hurts.clear();
    if (this.coop && this.host) { this.send('all', this.snapshot()); this.efx = []; }
  }
  snapshot() {
    const E = G.enemies, list = [];
    for (const e of E.list) {
      if (e.dead || e.rival != null) continue;
      const flags = (e.grabbed ? 1 : 0) | (e.thrown ? 2 : 0) | (e.caged ? 4 : 0) | (e.act?.jumped ? 8 : 0) | (e.launched ? 16 : 0);
      list.push([e.id, e.type, r2(e.pos.x), r2(e.pos.y), r2(e.pos.z), r2(e.yaw), Math.ceil(e.hp), e.maxHp, flags,
        r2(e.stun), r2(e.trip), r2(e.tied), r2(e.burn), r2(e.lifted), r2(e.topple), r2(e.moving || 0), e.burst || 0, r2(e.cd),
        r2(e.charge || 0), r2(e.pulse || 0), r2(e.P.rear || 0), e.act?.kind || 0, r2(e.act?.t || 0),
        e.grabbed ? e.holder ?? this.id : -1, r2(e.hitFlash), e.xs ? e.xs.map(r2) : 0]);
    }
    const el = G.hud.el;
    return { k: 'snap', t: r3(G.time), e: list, sc: G.score, wi: E.waves.i, rn: G.world.raining ? 1 : 0,
      wv: [el.wave.textContent, el.enemies.textContent], ops: this.trim(this.efx) };
  }

  // ------------------------------------------------------------------ receiving
  onMsg(from, d) {
    if (!d || typeof d !== 'object') return;
    const r = this.remotes.get(from);
    try {
      switch (d.k) {
        case 'st': if (r) { this.replay(d.ops, r); r.apply(d); } break;
        case 'snap': if (this.guest) this.applySnap(d); break;
        case 'hits': if (this.coop && this.host) this.as(this.efx, () => this.applyHits(d.l)); break;
        case 'op': if (this.coop && this.host) this.as(this.efx, () => this.hostOp(from, d)); break;
        case 'hurt': this.takeHurt(from, d); break;
        case 'launch': if (!G.me.down) { G.me.vel.y = Math.max(G.me.vel.y, +d.vy || 0); G.me.onGround = false; } break;
        case 'yank': if (!this.coop && r) G.me.yanked(from); break;
        case 'throw': if (!this.coop && r) G.me.throwUp(clamp(+d.vy || 0, 0, 60), { by: from, perM: clamp(+d.pm || 4, 0, 10), max: clamp(+d.mx || 90, 0, 150), name: String(d.n || '').slice(0, 24) }); break;
        case 'spire': if (!this.coop && r) G.me.spireLofted(from, clamp(+d.h || 0, 0, 3)); break;
        case 'hookslam': if (!this.coop && Array.isArray(d.p) && d.p.length === 3) G.me.slammed(d.p.map((n) => +n || 0)); break;
        case 'cyclone': if (!this.coop && r && Array.isArray(d.c) && d.c.length === 3) G.me.cycloned(from, d.c.map((n) => +n || 0)); break;
        case 'cgrab': if (!this.coop && r && ['tackle', 'carry'].includes(d.m)) G.me.gripped(from, d.m); break;
        case 'cgfight': if (!this.coop && r) G.me.carryHit(from); break;
        case 'orb': G.enemies.takeOrb(d.id); break;
        case 'ultgo': if (r) G.hud.toast(`${r.name} unleashed ${String(d.n).slice(0, 24)}!`, 2.2); break;
        case 'say': if (d.fn === 'banner' || d.fn === 'toast') G.hud[d.fn](...(d.a || [])); break;
        case 'heal': this.heal(); break;
        case 'ko': this.addKo(d.v, d.by); break;
        case 'over':
          if (from !== Net.hostId) break;
          if (this.coop) { G.score = +d.sc || G.score; G.enemies.waves.i = d.wi ?? G.enemies.waves.i; }
          G.gameOver(this.coop ? !!d.won : d.winner === this.id, d);
          break;
      }
    } catch (err) { console.warn('[mp] message', d.k, err); }
  }
  applyHits(list) {
    if (!Array.isArray(list)) return;
    const E = G.enemies;
    for (const h of list) {
      const e = E.byId.get(h.id);
      if (!e || e.dead) continue;
      E.damage(e, +h.a || 0, { knock: Array.isArray(h.k) ? new V3(h.k[0], h.k[1], h.k[2]) : null, stun: h.st, trip: h.tr, burn: h.b, silent: !!h.s, mult: h.m, net: true });
    }
  }
  applySnap(s) {
    const E = G.enemies, me = G.me, seen = new Set();
    for (const a of s.e) {
      const [id, type, x, y, z, yaw, hp, mh, fl, stun, trip, tied, burn, lifted, topple, moving, burst, cd, charge, pulse, rear, ak, at, holder, hf, xs] = a;
      seen.add(id);
      let e = E.byId.get(id);
      if (!e) e = E.addReplica(type, id, x, y, z, yaw, mh);
      const n = e.net;
      if (n.t != null && s.t > n.t) n.v.set((x - n.p.x) / (s.t - n.t), (y - n.p.y) / (s.t - n.t), (z - n.p.z) / (s.t - n.t));
      else n.v.set(0, 0, 0);
      if (n.v.lengthSq() > 50 * 50) n.v.set(0, 0, 0);
      n.p.set(x, y, z); n.t = s.t; n.age = 0; n.yaw = yaw;
      e.hp = hp; e.maxHp = mh;
      e.grabbed = !!(fl & 1); e.thrown = !!(fl & 2); e.caged = fl & 4 ? (e.caged || true) : null;
      e.launched = !!(fl & 16); // (thrown up by a flair move: a guest's Quadbrute can Skyhook it)
      e.stun = stun; e.trip = trip; e.tied = tied; e.burn = burn; e.lifted = lifted; e.topple = topple;
      e.moving = moving; e.burst = burst; e.cd = cd; e.charge = charge; e.pulse = Math.max(e.pulse || 0, pulse); e.P.rear = rear;
      e.act = ak ? { kind: ak, t: at, jumped: !!(fl & 8) } : null;
      e.holder = holder >= 0 ? holder : null;
      e.hitFlash = Math.max(e.hitFlash, hf);
      e.xs = Array.isArray(xs) ? xs : null; // (a boss's own state: the Undertow underground, the Overcast's searchlight)
      // two players grabbed the same robot: the host gave it to the other one
      if (me.held?.ref === e && holder >= 0 && holder !== this.id) { me.held = null; me.st.holding = null; }
    }
    this.replay(s.ops, null);
    for (const e of E.list.slice()) if (e.net && !seen.has(e.id)) E.removeReplica(e);
    G.score = s.sc;
    E.waves.i = s.wi;
    if (!!s.rn !== G.world.raining) G.world.setRain(!!s.rn);
    if (Array.isArray(s.wv)) G.hud.setWave(s.wv[0], s.wv[1]);
  }
  takeHurt(from, d) {
    const P = G.me;
    if (P.down || G.over) return;
    if (d.ty === 'pvp') {
      if (this.coop) return;
      this.lastHitBy = from; this.lastHitT = G.time;
      const res = P.hurt(+d.d || 0, 'pvp', { pvp: true });
      if (res === 'hit' && Array.isArray(d.kn) && !P.down) P.push(_v.set(d.kn[0], d.kn[1], d.kn[2]));
      return;
    }
    if (from !== Net.hostId) return;
    const atk = G.enemies.byId.get(d.atk);
    P.hurt(+d.d || 0, String(d.ty), atk ? { attacker: atk } : {});
  }

  // ------------------------------------------------------------------ shared events
  // this player started an ultimate: tell the others
  ultGo(name) { this.send('all', { k: 'ultgo', n: String(name).slice(0, 24) }); }
  say(fn, a) { if (this.coop && this.host) this.send('all', { k: 'say', fn, a }); }
  healAll() { if (this.coop && this.host) this.send('all', { k: 'heal' }); }
  heal() { if (!G.me.down) { if (G.me.form === 'boy') G.me.hp = G.me.maxHp; else G.me.boyHp = 100; } }
  orbTaken(id) { this.send('all', { k: 'orb', id }); }

  // ------------------------------------------------------------------ down & back up
  onLocalDown() {
    const P = G.me;
    if (P.down) return;
    this.as(null, () => {
      P.dropHeld(true);
      if (P.vortex) P.endVortex();
      P.dash = null; P.raying = false; P.rayMesh.visible = false; P.prism = false; P.flying = false;
      P.wallRun = null; P.cling = null; P.plunge = false; P.leaping = false; P.leapAim = false; P.skyhook = null; P.hideLeap();
      if (P.cgrab) P.cgEnd();
      P.carried = null; P.dazed = 0; P.thrown = null; G.skycut.finish();
      P.stopLoops();
      P.down = true; P.hp = 0;
      P.model.root.visible = false;
      G.fx.burst(P.center(), 0xff3030, 0.3, 3, 0.8);
      G.audio.play('revert');
    });
    G.combo.drop();
    this.downT = RESPAWN[this.mode];
    if (this.coop) G.hud.banner('DOWN', `Your team fights on: back in ${this.downT} seconds`, 2.4, '#ff4a4a');
    else {
      const by = G.time - this.lastHitT < 8 ? this.lastHitBy : -1;
      G.hud.banner('KNOCKED OUT', by >= 0 ? `by ${Net.nameOf(by)}` : '', 2, '#ff4a4a');
      this.send('all', { k: 'ko', v: this.id, by });
      this.addKo(this.id, by);
    }
  }
  tickDown(dt) {
    this.downT -= dt;
    G.hud.setHp(0);
    G.hud.setStatus(`<span style="color:#ff7a7a">DOWN</span> — back in ${Math.max(0, Math.ceil(this.downT))}s`);
    if (this.downT <= 0) this.respawn();
  }
  respawn() {
    const P = G.me, at = this.spawnPoint();
    P.pos.set(at[0], 0, at[1]);
    P.pos.y = G.world.groundY(at[0], at[1], 5);
    G.world.resolveCircle(P.pos, P.radius);
    P.vel.set(0, 0, 0); P.knockV.set(0, 0, 0); P.speed = 0; P.onGround = true;
    P.down = false;
    P.hp = P.maxHp; P.boyHp = 100;
    P.invuln = 2;
    P.model.root.visible = true;
    this.as(null, () => G.fx.burst(P.center(), 0x39ff7a, 0.3, 2.2, 0.5, 0.7));
    G.hud.toast('Back in the fight!', 1.2);
  }
  spawnPoint() {
    if (this.coop) {
      // next to a teammate who's still standing
      for (const r of this.remotes.values()) if (r.seen && !r.down) return [r.pos.x + 2.5, r.pos.z + 2.5];
      return SPAWN_COOP[this.id % 4];
    }
    // versus: the spot farthest from everyone else
    let best = SPAWN_VS[0], bd = -1;
    for (const s of SPAWN_VS) {
      let d = Infinity;
      for (const r of this.remotes.values()) if (r.seen && !r.down) d = Math.min(d, Math.hypot(r.pos.x - s[0], r.pos.z - s[1]));
      if (d > bd) { bd = d; best = s; }
    }
    return best;
  }
  placeLocal() {
    const P = G.me, s = (this.coop ? SPAWN_COOP : SPAWN_VS)[this.id % 4];
    P.pos.set(s[0], 0, s[1]);
    // face the middle of the crossroads (versus) or up the street (co-op)
    P.facing = P.moveYaw = this.coop ? Math.PI : Math.atan2(-s[0], -s[1]);
    G.camYaw = P.facing;
  }

  addKo(victim, by) {
    if (by >= 0 && by !== victim) this.kos.set(by, (this.kos.get(by) || 0) + 1);
    if (by >= 0 && by !== victim && victim !== this.id) {
      G.hud.toast(by === this.id ? `You knocked out ${Net.nameOf(victim)}!` : `${Net.nameOf(by)} knocked out ${Net.nameOf(victim)}`, 1.8);
    }
    this.drawBoard();
    if (this.host && !G.over) {
      for (const [pid, n] of this.kos) if (n >= KO_GOAL) { G.gameOver(pid === this.id, { winner: pid }); break; }
    }
  }

  // ------------------------------------------------------------------ end of the game
  // the host decides; G.gameOver (main.js) calls this to tell everyone
  over(won, info) {
    if (!this.host) return;
    this.send('all', { k: 'over', won, winner: info?.winner ?? -1, sc: G.score, wi: G.enemies.waves.i });
  }
  overText(won, info) {
    if (this.coop) {
      return {
        title: won ? 'CITY SAVED' : 'TEAM WIPED OUT',
        sub: won ? `Your team scrapped every boss on ${G.diff.name}. Team score: ${G.score.toLocaleString()}`
          : `Everyone was down at once on wave ${G.enemies.waves.i + 1} (${G.diff.name}). Team score: ${G.score.toLocaleString()}`,
      };
    }
    const w = info?.winner ?? -1;
    const table = [...this.kos].sort((a, b) => b[1] - a[1]).map(([pid, n]) => `${Net.nameOf(pid)} ${n}`).join(' · ');
    return { title: w === this.id ? 'YOU WIN' : w >= 0 ? `${Net.nameOf(w).toUpperCase()} WINS` : 'GAME OVER', sub: `Knockouts: ${table}` };
  }
  lost(why) {
    if (G.over) return;
    G.gameOver(false, { lost: why });
  }
  onLeft(id) {
    const r = this.remotes.get(id);
    if (!r) return;
    // the host lets go of robots that player was holding
    if (this.coop && this.host) for (const e of G.enemies.list) if (e.holder === id) G.enemies.release(e, 0.5);
    r.dispose();
    this.remotes.delete(id);
    G.hud.toast(`${r.name} left the game.`, 2);
    this.drawBoard();
  }

  // ------------------------------------------------------------------ helpers
  rayMesh(r) {
    if (!r.rayM) {
      const src = G.me.rayMesh;
      r.rayM = new THREE.Mesh(src.geometry, src.material);
      r.rayM.visible = false;
      G.scene.add(r.rayM);
    }
    return r.rayM;
  }
  drawBoard() {
    const el = this.board;
    if (!el) return;
    const rows = [[this.id, `${Net.nameOf(this.id)} (you)`, G.me]];
    for (const r of this.remotes.values()) rows.push([r.id, r.name, r]);
    rows.sort((a, b) => a[0] - b[0]);
    el.replaceChildren(...rows.map(([pid, name, p]) => {
      const d = document.createElement('div');
      d.className = 'mpRow' + (p.down ? ' down' : '');
      d.style.setProperty('--pc', SLOT_COLORS[pid % 4]);
      const n = document.createElement('span'); n.className = 'n'; n.textContent = name;
      const v = document.createElement('span'); v.className = 'v';
      v.textContent = p.down ? 'DOWN' : this.coop ? `${FORMS[p.form]?.name ?? ''} ${Math.round(100 * p.hp / (p.maxHp || 1))}%` : `${this.kos.get(pid) || 0} KO`;
      d.append(n, v);
      return d;
    }));
  }
}
