import * as THREE from 'three';
import { G } from './state.js';
import { Input } from './input.js';
import { BUILDERS } from './models.js';
import { Ribbon } from './effects.js';
import { V3, clamp, lerp, rand, damp, approach, turnToward, wrapAngle, dirFromYaw, yawFromDir, pointSegDist } from './util.js';
import { POND } from './world.js';

export const FORMS = {
  boy:   { name: 'Kid',         color: '#e0712a', maxHp: 100, speed: 6.5, sprint: 10, accel: 40, decel: 40, turn: 14, jump: 9, radius: 0.4, height: 1.5, cam: [5.2, 1.5], light: [0x000000, 0] },
  cinder:{ name: 'Cinderskull', color: '#ff8a2a', maxHp: 280, speed: 10, accel: 40, decel: 40, turn: 14, jump: 10, radius: 0.55, height: 2.15, cam: [7, 2.1], light: [0xff7a20, 6] },
  quad:  { name: 'Quadbrute',   color: '#ff5a4a', maxHp: 440, speed: 8.5, accel: 6.5, decel: 12, turn: 2.4, jump: 12, radius: 1.15, height: 3.6, cam: [10.5, 3.4], light: [0x000000, 0] },
  velo:  { name: 'Velocirazor', color: '#5aa8ff', maxHp: 210, speed: 42, accel: 22, decel: 30, turn: 7, jump: 12, radius: 0.5, height: 1.6, cam: [6.5, 1.7], light: [0x3a8cff, 2] },
  shard: { name: 'Shardjaw',    color: '#4dff9a', maxHp: 380, speed: 7.5, accel: 30, decel: 30, turn: 10, jump: 8.5, radius: 0.62, height: 2.3, cam: [7.5, 2.3], light: [0x39ff7a, 4] },
};

const ABILITIES = {
  boy: [{ key: 'LMB', name: 'Punch', id: 'punch' }, { key: 'SHIFT', name: 'Sprint', id: 'sprint' }, { key: 'Q', name: 'Pop the dial', id: 'dial' }],
  cinder: [{ key: 'LMB', name: 'Fireball', id: 'fire' }, { key: 'RMB', name: 'Heat Ray', id: 'ray' }, { key: 'E', name: 'Flare Burst', id: 'flare' }, { key: 'SPACE (hold)', name: 'Flame-jet Flight', id: 'fly' }, { key: 'T', name: 'Tap Emblem', id: 'tap' }],
  quad: [{ key: 'LMB', name: 'Four-Fist Combo', id: 'punch' }, { key: 'RMB', name: 'Thunderclap', id: 'clap' }, { key: 'E', name: 'Grab / Throw', id: 'grab' }, { key: 'SPACE', name: 'Block Leap', id: 'leap' }, { key: 'T', name: 'Tap Emblem', id: 'tap' }],
  velo: [{ key: 'LMB', name: 'Blitz Strike', id: 'strike' }, { key: 'RMB (hold)', name: 'Vortex', id: 'vortex' }, { key: 'E', name: 'Tie-Up', id: 'tie' }, { key: 'RUN', name: 'Wall-run / Water-run', id: 'run' }, { key: 'T', name: 'Tap Emblem', id: 'tap' }],
  shard: [{ key: 'LMB', name: 'Shard Volley', id: 'shard' }, { key: 'RMB', name: 'Crystal Wall', id: 'wall' }, { key: 'E', name: 'Crystal Cage', id: 'cage' }, { key: 'F', name: 'Crystal Hammer', id: 'hammer' }, { key: 'SHIFT (hold)', name: 'Prism Stance', id: 'prism' }, { key: 'T', name: 'Tap Emblem', id: 'tap' }],
};
const CDMAX = { fire: 0.3, flare: 7, punch: 0.36, clap: 5, grab: 0.4, strike: 0.45, tie: 4, shard: 0.42, wall: 4, cage: 6, hammer: 2.2 };

const GRAV = 30;
// Basic-attack chains: attack again within CHAIN_GAP seconds of the last one to advance the
// chain; its last step is the form's finisher. CHAIN[form] = [steps, finisher name].
const CHAIN_GAP = 0.9;
const CHAIN = { boy: [3, 'UPPERCUT'], cinder: [4, 'METEOR'], quad: [4, 'QUAD SLAM'], velo: [3, 'RAZOR FLURRY'], shard: [3, 'SHARD STORM'], pound: [4, 'PILEDRIVER'], swing: [3, 'TIMBER!'] };
const _v = new V3(), _v2 = new V3(), _v3 = new V3(), UP = new V3(0, 1, 0);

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
  pillar(x, z, { w = 0.9, h = 3.4, life = 14, hp = 70, solid = true, tilt = null, delay = 0, cage = null } = {}) {
    const m = new THREE.Mesh(this.geo, this.mat);
    m.position.set(x, 0, z);
    m.rotation.y = rand(0, 6.28);
    if (tilt) { m.rotation.x = tilt.x; m.rotation.z = tilt.z; }
    m.scale.set(w, 0.001, w);
    m.castShadow = true;
    this.scene.add(m);
    const c = { mesh: m, x, z, r: w * 0.95, h, w, hp, life, grow: -delay, solid, kind: 'crystal', cage };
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
    this.st.atk = null; this.st.holding = null; this.st.soak = 0; this.st.cracks = 0; this.st.crestBroken = 0; this.st.prism = false;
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
    if (G.over || this.down || this.invuln > 0 || G.ult?.active) return 'immune';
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
    this.lastHurt += dt;
    if (st.atk) { this.atkTime += dt; st.atkT = this.atkTime / this.atkDur; if (st.atkT >= 1) { st.atk = null; st.atkT = 0; } }

    this.updateAim();
    const watchBusy = G.watch.state === 'selecting' || G.watch.state === 'slamming';
    const canAct = !watchBusy && !G.over;

    // ---- input direction relative to camera
    const fwd = dirFromYaw(G.camYaw, _v2);
    const right = _v3.set(-fwd.z, 0, fwd.x);
    const wish = new V3();
    if (!G.over) {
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
    else if (this.vortex) this.updateVortex(dt);
    else if (this.spinout > 0) {
      this.spinout -= dt;
      this.speed = approach(this.speed, 0, 14 * dt);
      m.body.rotation.y += dt * 18; m.body.rotation.z = Math.sin(st.t * 20) * 0.6;
      if (this.spinout <= 0) { m.body.rotation.set(0, 0, 0); this.hurt(12, 'melee'); G.fx.dust(this.pos, 10, 1.2); }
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
    if (!this.dash && !this.vortex) {
      const md = dirFromYaw(this.moveYaw, _v);
      this.vel.x = md.x * this.speed; this.vel.z = md.z * this.speed;
    }

    // ---- form abilities
    if (canAct && Input.hit('KeyR')) G.ult.tryStart();
    if (G.ult.active) return; // the ultimate's cutscene takes over from here
    if (canAct) this.abilities(dt);
    else { this.raying = false; this.rayMesh.visible = false; this.prism = false; }

    // ---- jump / flight (boy's jump is handled here too)
    if (canAct && this.form !== 'cinder' && Input.hit('Space') && this.onGround && !this.vortex && this.spinout <= 0) {
      if (this.form === 'quad') {
        this.vel.y = 20; this.leaping = true;
        const d = wishLen > 0 ? yawFromDir(wish) : G.camYaw;
        this.moveYaw = d; this.facing = d;
        this.speed = Math.max(this.speed, 22);
        const md = dirFromYaw(this.moveYaw, _v); this.vel.x = md.x * this.speed; this.vel.z = md.z * this.speed;
        G.fx.dust(new V3(this.pos.x, 0.2, this.pos.z), 14, 2);
        G.fx.decal('crater', this.pos.x, this.pos.z, 2.5, 20, undefined, 1, { y: this.pos.y });
        G.audio.play('whoosh');
        G.fx.shake(0.3);
      } else this.vel.y = F.jump;
      this.onGround = false;
    }

    // ---- shoved by another player (versus)
    if (this.knockV.lengthSq() > 0.01) {
      this.pos.x += this.knockV.x * dt; this.pos.z += this.knockV.z * dt;
      this.knockV.multiplyScalar(Math.exp(-5 * dt));
    }

    // ---- vertical
    let grav = GRAV;
    if (this.wallRun) {
      grav = 0;
      this.vel.y = clamp(this.speed * 0.8, 15, 32);
      if (!Input.down('KeyW') || this.speed < 14) { this.wallRun = null; this.vel.y = 2; }
      if (this.wallRun && Math.random() < 0.6) G.fx.emit('add', this.pos, { count: 2, color: 0x3a8cff, spread: 1, life: [0.2, 0.4], size: [0.2, 0.4], intensity: 2 });
    }
    if (this.form === 'cinder' && !this.onGround) grav = 16;
    this.vel.y -= grav * dt;
    this.pos.addScaledVector(this.vel, dt);

    // ---- collisions
    const prevY = this.pos.y;
    const hit = W.resolveCircle(this.pos, this.radius, G.crystals.colliders());
    if (hit && !this.dash) this.onWall(hit);
    if (this.wallRun && this.pos.y >= this.wallRun.b.h) {
      this.wallRun = null; this.vel.y = 6;
      const md = dirFromYaw(this.moveYaw, _v); this.pos.addScaledVector(md, 1.2);
      G.hud.toast('Up and over!', 1);
    }
    const gy = W.groundY(this.pos.x, this.pos.z, Math.max(prevY, this.pos.y));
    if (this.pos.y <= gy) {
      if (!this.onGround && this.vel.y < -12) this.onLand(-this.vel.y);
      this.pos.y = gy;
      this.vel.y = 0;
      this.onGround = true;
      this.leaping = false;
    } else if (this.pos.y > gy + 0.05) this.onGround = false;
    if (this.pos.y > 80) { this.pos.y = 80; this.vel.y = Math.min(this.vel.y, 0); }

    // ---- environment
    this.environment(dt, zone, onWaterSurface);

    // ---- facing
    const attacking = st.atk || this.raying || this.prism || Input.mouse[0] && canAct && this.form !== 'quad';
    if (this.vortex || this.dash) { /* set in their updaters */ }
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
    st.speed = this.vortex ? 30 : Math.hypot(this.vel.x, this.vel.z) * (this.spinout > 0 ? 0 : 1);
    st.air = !this.onGround && !this.wallRun;
    st.flying = this.flying;
    st.soak = this.soak; st.cracks = this.cracks; st.crestBroken = this.crestBroken; st.prism = this.prism;
    st.flare = this.flare ?? 0.2;
    st.sink = this.form === 'shard' && zone.grass && this.onGround ? 0.1 : 0;
    m.anim(st, dt);
    m.root.position.copy(this.pos);
    if (onWaterSurface && !(this.form === 'velo' && this.speed > 18)) m.root.position.y -= this.form === 'quad' ? 0.25 : 0.4;
    m.root.rotation.y = this.facing;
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
    G.hud.updateAbilities(cdf, act);
    G.hud.setStatus(this.statusText());
  }

  statusText() {
    switch (this.form) {
      case 'cinder': return this.soak > 0.05 ? `<span style="color:#7fc4ff">SOAKED ${Math.round(this.soak * 100)}%</span> — glow dimming, moving stiffly` : (this.flare > 0.7 ? 'Flaring up!' : '');
      case 'velo': return `SPEED ${Math.round(this.speed * 3.6)} km/h${this.spinout > 0 ? ' — <span style="color:#ff6a6a">SPINNING OUT</span>' : ''}${G.projTimeScale < 0.6 ? ' — bullets hang in the air' : ''}`;
      case 'shard': return this.cracks > 0.05 ? `<span style="color:#d8fff0">CRACKS ${Math.round(this.cracks * 100)}%</span>${this.prism ? ' — PRISM STANCE' : ''}` : (this.prism ? 'PRISM STANCE — lasers will be redirected' : '');
      case 'quad': {
        const h = this.held;
        if (!h) return '';
        if (h.kind === 'tree') return `Wielding a tree (${'|'.repeat(Math.max(h.ref.hp, 0))}) — LMB to swing, E to throw`;
        return h.kind === 'car' ? 'Holding a car — E to throw' : 'Holding a robot — LMB to pound it, E to throw';
      }
      default: return this.hp < 40 ? '<span style="color:#ff7a7a">Hurt — find cover!</span>' : '';
    }
  }

  // ------------------------------------------------------------------ walls & landing
  onWall(hit) {
    const md = dirFromYaw(this.moveYaw, _v);
    const into = -(md.x * hit.nx + md.z * hit.nz);
    if (this.form === 'velo' && hit.kind === 'building' && this.speed > 22 && into > 0.55 && hit.ref.h > 3 && !this.wallRun && Input.down('KeyW')) {
      this.wallRun = { b: hit.ref, nx: hit.nx, nz: hit.nz };
      this.moveYaw = Math.atan2(-hit.nx, -hit.nz);
      G.audio.play('whoosh');
      G.hud.toast('Wall-run!', 0.8);
      return;
    }
    if (this.wallRun) return;
    if (into > 0.3) {
      if (this.form === 'velo' && this.speed > 15) {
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
      const p = new V3(this.pos.x, this.pos.y + 0.3, this.pos.z);
      G.fx.decal('crater', p.x, p.z, big ? 6 : 3, 40, undefined, 1, { y: this.pos.y });
      G.fx.dust(p, big ? 26 : 10, big ? 2.5 : 1.2);
      G.fx.ring(p, 0xffe0c0, 1, big ? 11 : 5, 0.5, { intensity: 1.2 });
      G.fx.shake(big ? 1.0 : 0.4);
      G.audio.play('land');
      G.enemies.aoe(p, big ? 7 : 4, big ? 45 : 15, { knock: 14, up: 9, stun: 0.8 });
      G.world.smash(p, big ? 4 : 2);
      if (this.pos.y > 1 && big) G.hud.toast('The roof groans under the impact!', 1.2);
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
      this.wind.set(clamp(this.speed / 42, 0, 1) * 0.18 + (this.vortex ? 0.2 : 0), 300 + this.speed * 40);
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
    const L = Input.mouse[0], Lp = Input.mousePressed[0], R = Input.mouse[2];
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

        if (Input.hit('KeyE') && this.ready('flare')) {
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
          fx.shake(0.6);
          G.audio.play('fireball'); G.audio.play('explode');
        }

        // Flame-jet flight
        this.flying = false;
        if (Input.down('Space')) {
          if (soak < 0.85) {
            this.flying = true;
            if (this.onGround) { this.vel.y = 6; this.onGround = false; }
            this.vel.y = Math.min(this.vel.y + 50 * dt, 9);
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
        if (L && this.ready('punch') && this.held?.kind === 'tree') {
          // swing the tree overhead like a club; the third swing in a row is TIMBER!
          this.swingFin = this.chainStep('swing');
          this.cool('punch', this.swingFin ? 0.95 : 0.7);
          this.startAtk('swing', this.swingFin ? 0.6 : 0.5);
          this.swingT = this.swingFin ? 0.36 : 0.3; // lands as the slam pose completes (atkT 0.6)
          this.faceAim(2, 1);
          G.audio.play('whoosh');
        } else if (L && this.ready('punch')) {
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
        if (R && this.ready('clap')) {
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
        if (Input.hit('KeyE') && this.ready('grab')) {
          this.cool('grab');
          if (this.held) this.throwHeld();
          else {
            // small robots (no bosses, no fliers), cars and trees: grab whichever is closest in front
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
              G.hud.toast('Uprooted a tree! LMB to swing it, E to throw.', 1.8);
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
        if (Lp && this.ready('strike') && !this.vortex) {
          this.cool('strike');
          let t = this.aim.target;
          if (t && t.pos.distanceTo(this.pos) > 32) t = null;
          if (!t) t = E.nearest(this.pos.clone().addScaledVector(this.aimFlat(), 5), 9);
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
        if (Input.hit('KeyE') && this.ready('tie') && !this.vortex) {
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
        if (R && this.onGround && !this.vortex && !this.dash && this.spinout <= 0) {
          const c = this.pos.clone().addScaledVector(this.facingDir(_v), 3.6);
          this.vortex = { c, a: Math.atan2(this.pos.z - c.z, this.pos.x - c.x), r: 3.6, t: 0 };
          G.hud.toast('Running in circles — VORTEX!', 1.2);
        }
        if (!R && this.vortex) this.endVortex();
        break;
      }
      // ============================================================ SHARDJAW
      case 'shard': {
        this.prism = Input.down('ShiftLeft') || Input.down('ShiftRight');
        if (L && this.ready('shard') && !this.prism) {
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
    const n = G.enemies.aoe(c.clone().setY(c.y + 1), fin ? 5 : 3.4, fin ? 70 : 40, fin ? { knock: 22, up: 12, stun: 1.2 } : { knock: 16, up: 6, stun: 0.4 });
    G.world.smash(c.clone().setY(c.y + 0.4), fin ? 3 : 1.8);
    G.world.leafBurst(c.clone().setY(c.y + 1.5), fin ? 50 : 22);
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
      G.hud.toast('The tree splinters apart!', 1.2);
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
      if (t && !t.dead) {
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
