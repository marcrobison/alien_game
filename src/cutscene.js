import * as THREE from 'three';
import { G } from './state.js';
import { Input } from './input.js';
import { FORMS } from './player.js';
import { V3, clamp, lerp, dirFromYaw } from './util.js';

// Transformation cutscene: a short letterboxed shot that plays when the dial is slammed.
//   1. KID   — close-up over the watch: the dial is up with the alien's hologram, his palm
//              slams it down, then green energy climbs his arm (hard cut in).
//   2. ALIEN — white-green flash, cut to an orbiting camera that pans from behind the
//              alien round to its front while it performs a signature move (roar etc).
//   3. OUT   — the orbit whips round to the gameplay camera and control returns.
// The world is frozen while it plays (enemies and projectiles don't update), the player
// is invulnerable, and Space / Click skips to the hand-back.

const IMPACT = 0.34; // seconds until the kid's palm hits the popped-up dial
const KID_T = 0.95;  // seconds on the kid before the swap
const OUT_T = 0.85;  // seconds to swing back to the gameplay camera

const ss = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const _a = new V3(), _b = new V3(), _c = new V3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();

// Camera per form. Angles are relative to the alien's facing (0 = straight in front of
// its face, PI = behind it); distances and heights are multiples of the form's height.
//   pan: seconds (after the swap) for the orbit to arrive at its front angle
//   a0/a1: start/end orbit angle · d0/d1: distance · h0/h1: camera height · l0/l1: look-at height
const SCRIPTS = {
  cinder: {
    len: 2.65, title: 0.9, tag: 'Living magma with a short fuse',
    cam: { pan: 2.0, a0: 2.5, a1: 0.42, d0: 2.2, d1: 1.6, h0: 0.22, h1: 0.4, l0: 0.5, l1: 0.7, fov0: 52, fov1: 47 },
    // flame-head brightness: a low pilot light that erupts on the roar
    flare: (u) => 0.25 + 0.75 * ss(0.7, 0.95, u) * (1 - ss(2.0, 2.65, u)),
    beats: [
      [0.78, (P, c) => {
        G.audio.play('roarCinder');
        G.fx.ring(c.ground, 0xff7a20, 0.5, 9, 0.8);
        G.fx.ring(c.chest, 0xffc060, 0.3, 5, 0.5, { vertical: true, lookAt: G.camera.position });
        G.fx.emit('add', c.head, { count: 26, color: 0xff7a20, spread: 2.5, up: 9, life: [0.4, 0.8], size: [0.25, 0.55], intensity: 1.6, colorVar: 0.4, drag: 1.5 });
        G.fx.light(c.chest, 0xff7a20, 22, 18, 1);
        G.fx.decal('scorch', P.pos.x, P.pos.z, 6, 25, undefined, 1, { y: P.pos.y });
        G.fx.shake(0.5);
      }],
    ],
    tick(u, P, c) {
      if (u > 0.8 && u < 2.0 && Math.random() < 0.5) G.fx.fire(c.head, 0.7, 1);
    },
  },
  quad: {
    len: 2.85, title: 0.85, tag: 'Four fists. Zero patience.',
    cam: { pan: 2.1, a0: 2.6, a1: 0.4, d0: 2.5, d1: 1.85, h0: 0.16, h1: 0.3, l0: 0.46, l1: 0.6, fov0: 58, fov1: 54 },
    beats: [
      [0.68, (P, c) => {
        G.audio.play('roarQuad');
        G.fx.dust(c.ground, 14, 1.8);
        G.fx.shake(0.35);
      }],
      // the thunderclap: all four hands slam together in front of him
      [1.64, (P, c) => {
        const front = _a.copy(c.chest).addScaledVector(c.fwd, 1.6);
        G.audio.play('clap');
        G.fx.ring(c.ground, 0xfff0d0, 1, 16, 0.7, { intensity: 1.6 });
        G.fx.ring(front, 0xffffff, 0.5, 9, 0.5, { vertical: true, lookAt: c.chest, intensity: 1.5 });
        G.fx.burst(front, 0xffffff, 0.3, 1.4, 0.2, 0.35);
        G.fx.dust(c.ground, 24, 2.4);
        G.fx.shake(1.0);
        G.hud.flash('#ffffff', 0.15, 0.25);
      }],
    ],
  },
  velo: {
    len: 2.45, title: 1.05, tag: 'Faster than the bullets',
    cam: { pan: 1.8, a0: 2.4, a1: 0.45, d0: 2.7, d1: 2.0, h0: 0.25, h1: 0.45, l0: 0.5, l1: 0.66, fov0: 54, fov1: 50 },
    beats: [
      [0.6, (P, c) => { G.audio.play('whoosh'); G.fx.ring(c.ground, 0x3a8cff, 0.5, 5, 0.5); }],
      [1.0, (P, c) => { G.audio.play('skid'); G.fx.sparks(c.ground, 0xffd070, 16, 6); G.fx.dust(c.ground, 8, 1); }],
      [1.06, (P, c) => {
        G.audio.play('screech');
        G.fx.ring(c.head, 0x5aa8ff, 0.2, 4, 0.45, { vertical: true, lookAt: G.camera.position });
        G.fx.light(c.chest, 0x3a8cff, 30, 14, 0.6);
      }],
    ],
    // a blur-spin on the spot before he skids to a stop facing the camera
    tick(u, P, c) {
      if (u < 0.6 || u > 1.0) return;
      for (let k = 0; k < 3; k++) {
        const a = u * 40 + k * 2.1;
        _b.set(P.pos.x + Math.cos(a) * 0.6, P.pos.y + 0.9, P.pos.z + Math.sin(a) * 0.6);
        G.fx.emit('add', _b, { count: 2, color: 0x3a8cff, spread: 0.2, life: [0.2, 0.4], size: [0.25, 0.4], intensity: 2.2 });
      }
    },
  },
  shard: {
    len: 2.75, title: 1.0, tag: 'Cut gem. Unbreakable. Mostly.',
    cam: { pan: 2.0, a0: 2.5, a1: 0.4, d0: 2.3, d1: 1.65, h0: 0.2, h1: 0.38, l0: 0.5, l1: 0.68, fov0: 52, fov1: 47 },
    beats: [
      // gauntlets clang together...
      [0.74, (P, c) => {
        const front = _a.copy(c.chest).addScaledVector(c.fwd, 0.7);
        G.audio.play('crystal'); G.audio.play('shard');
        G.fx.sparks(front, 0xd8ffe8, 24, 6);
        G.fx.light(front, 0x39ff7a, 30, 15, 0.4);
      }],
      // ...then he throws his arms wide and the ground erupts in crystal
      [1.0, (P, c) => {
        G.audio.play('roarShard');
        G.crystals.spikes(P.pos, 7, 1.9);
        G.fx.ring(c.ground, 0x39ff7a, 0.5, 8, 0.7);
        G.fx.emit('add', c.chest, { count: 26, color: 0x7dffb0, spread: 6, life: [0.3, 0.7], size: [0.05, 0.12], intensity: 2, drag: 1.5 });
        G.fx.light(c.chest, 0x39ff7a, 18, 14, 0.8);
        G.fx.shake(0.5);
      }],
    ],
  },
};

export class Cutscene {
  constructor() {
    this.active = false;
    const $ = (id) => document.getElementById(id);
    this.el = { root: $('cine'), card: $('cineCard'), name: $('cineName'), tag: $('cineTag') };
    this.camPos = new V3();
    this.look = new V3();
  }

  // form: the alien to become · onDone: called once control returns to the player
  start(form, onDone) {
    const P = G.player;
    this.active = true;
    this.form = form;
    this.s = SCRIPTS[form];
    this.t = 0;
    this.swapped = false;
    this.skipped = false;
    this.fired = 0;
    this.onDone = onDone;
    // plant the kid on the ground, facing the way the gameplay camera looks, so the
    // hand-back lands behind the alien's shoulder
    P.speed = 0; P.vel.set(0, 0, 0);
    P.pos.y = G.world.groundY(P.pos.x, P.pos.z, P.pos.y + 0.5);
    P.onGround = true;
    P.facing = P.moveYaw = G.camYaw;
    this.yaw = P.facing;

    this.impacted = false;
    this.el.name.textContent = FORMS[form].name.toUpperCase();
    this.el.tag.textContent = this.s.tag;
    this.el.card.classList.remove('show');
    this.el.root.classList.add('on');
    G.hud.el.hud.classList.add('cine');
  }

  skip() {
    if (!this.swapped) this.swap();
    this.skipped = true;
    this.t = Math.max(this.t, KID_T + this.s.len);
  }

  swap() {
    this.swapped = true;
    G.player.transform(this.form, { cinematic: true });
    G.hud.flash('#d8ffe4', 0.9, 0.4);
  }

  finish() {
    const P = G.player;
    this.active = false;
    P.st.intro = null;
    P.invuln = Math.max(P.invuln, 0.8);
    this.el.root.classList.remove('on');
    this.el.card.classList.remove('show');
    G.hud.el.hud.classList.remove('cine');
    this.onDone?.();
  }

  // anchor points around the player used by the beats
  anchors(P) {
    const H = FORMS[P.form].height;
    return {
      ground: new V3(P.pos.x, P.pos.y + 0.2, P.pos.z),
      chest: new V3(P.pos.x, P.pos.y + H * 0.6, P.pos.z),
      head: new V3(P.pos.x, P.pos.y + H * 0.95, P.pos.z),
      fwd: dirFromYaw(P.facing, new V3()),
    };
  }

  update(rdt) {
    if (!this.active) return;
    const P = G.player, st = P.st;
    this.t += rdt;
    if (this.t > 0.35 && !this.skipped && (Input.hit('Space') || Input.hit('Enter') || Input.mousePressed[0])) this.skip();
    if (!this.swapped && this.t >= KID_T) this.swap();

    P.invuln = Math.max(P.invuln, 0.5);
    st.t += rdt; st.speed = 0; st.air = false; st.flying = false; st.atk = null; st.holding = null;
    const m = P.model;
    const F = FORMS[P.form];

    if (!this.swapped) {
      // the dial is up showing the chosen alien; his palm winds up beside it and slams it
      // down, then the light climbs his arm
      const t = this.t;
      const drive = clamp((t - (IMPACT - 0.12)) / 0.12, 0, 1);
      st.watchPose = 1;
      st.slam = drive * drive; // accelerates into the hit
      st.dialUp = t < IMPACT ? 1 : 1 - ss(IMPACT, IMPACT + 0.04, t);
      st.sel = G.watch.sel; // the one he dialled (a malfunction can still give another)
      st.intro = null;
      m.anim(st, rdt);
      const face = P.models.boy.watch.dial.getWorldPosition(_c);
      if (!this.impacted && t >= IMPACT) {
        this.impacted = true;
        G.audio.play('slam');
        G.audio.play('charge');
        G.fx.sparks(face, 0x8affb0, 10, 2.5);
        G.fx.ring(new V3(P.pos.x, P.pos.y + 0.08, P.pos.z), 0x39ff7a, 0.15, 0.6, 0.6);
        G.fx.light(face, 0x39ff7a, 3, 4, 0.3);
        G.fx.shake(0.2);
        G.hud.flash('#39ff7a', 0.12, 0.2);
      }
      if (this.impacted) {
        const k = (t - IMPACT) / (KID_T - IMPACT);
        const c = P.center();
        for (let i = 0; i < 3; i++) {
          const a = Math.random() * Math.PI * 2, r = 0.35 + Math.random() * 0.4;
          _b.set(c.x + Math.cos(a) * r, P.pos.y + Math.random() * 1.6, c.z + Math.sin(a) * r);
          G.fx.emit('add', _b, { count: 1, color: 0x39ff7a, spread: 0.3, up: 4, life: [0.3, 0.6], size: [0.06, 0.14], intensity: 2.5 });
        }
        P.light.color.setHex(0x39ff7a);
        P.light.intensity = 4 * k * k;
        P.center(P.light.position);
      } else P.light.intensity = 0;
    } else {
      const u = this.t - KID_T, s = this.s;
      st.intro = u;
      if (s.flare) { st.flare = s.flare(u); P.flare = Math.max(P.flare ?? 0, st.flare); }
      m.anim(st, rdt);
      const c = this.anchors(P);
      if (!this.skipped) {
        while (this.fired < s.beats.length && u >= s.beats[this.fired][0]) s.beats[this.fired++][1](P, c);
        s.tick?.(u, P, c);
      }
      const show = u >= s.title && u < s.len;
      this.el.card.classList.toggle('show', show);
      const [lc, li] = F.light;
      P.light.color.setHex(lc);
      P.light.intensity = li * (P.form === 'cinder' ? 0.7 + st.flare * 0.8 : 1);
      P.center(P.light.position);
    }
    m.root.position.copy(P.pos);
    m.root.rotation.y = P.facing;
    m.root.visible = true;

    if (this.t >= KID_T + this.s.len + OUT_T) this.finish();
  }

  // Called after the gameplay camera has been placed: overrides it with the cutscene
  // shot, blending back to it during the OUT phase.
  camera(cam) {
    if (!this.active) return;
    const P = G.player;
    _a.copy(cam.position); _q.copy(cam.quaternion);
    const gameFov = cam.fov;
    const fwd = dirFromYaw(this.yaw, _c);
    let fov, w = 0;

    if (!this.swapped) {
      // over the watch from in front and to his left, looking down onto the face and the
      // hologram for the slam; then easing back to take in the kid as the light climbs
      const k = ss(IMPACT, KID_T, this.t);
      const face = P.models.boy.watch.group.getWorldPosition(_b);
      const left = new V3(fwd.z, 0, -fwd.x);
      this.look.copy(face).lerp(new V3(P.pos.x, P.pos.y + 1.0, P.pos.z), k).y += 0.22 * (1 - k);
      this.camPos.copy(face).addScaledVector(fwd, 1.15 + 0.4 * k).addScaledVector(left, 0.45);
      this.camPos.y = face.y + 0.3 - 0.15 * k;
      fov = 50;
    } else {
      const s = this.s, C = s.cam, H = FORMS[P.form].height;
      const u = this.t - KID_T;
      const k = ss(0, C.pan, u);
      w = ss(s.len, s.len + OUT_T, u);
      // orbit: behind → round the side → in front; then keep going round to behind for the hand-back
      const ang = this.yaw + lerp(lerp(C.a0, C.a1, k), -Math.PI, w);
      const dist = lerp(H * lerp(C.d0, C.d1, k), FORMS[P.form].cam[0], w);
      const camH = lerp(H * lerp(C.h0, C.h1, k), FORMS[P.form].cam[1] + 0.6, w);
      this.look.set(P.pos.x, P.pos.y + H * lerp(C.l0, C.l1, k), P.pos.z);
      this.camPos.set(P.pos.x + Math.sin(ang) * dist, P.pos.y + camH, P.pos.z + Math.cos(ang) * dist);
      fov = lerp(C.fov0, C.fov1, k);
    }

    // keep the shot out of walls
    const d = _b.subVectors(this.camPos, this.look);
    const len = d.length(); d.divideScalar(len);
    const hit = G.world.raycast(this.look, d, len);
    const minD = FORMS[P.form].radius + 0.7;
    if (hit < len) this.camPos.copy(this.look).addScaledVector(d, Math.max(minD, hit - 0.3));
    if (this.camPos.y < P.pos.y + 0.25) this.camPos.y = P.pos.y + 0.25;
    if (G.shake > 0) {
      const sk = G.shake * 0.22;
      this.camPos.x += (Math.random() - 0.5) * sk; this.camPos.y += (Math.random() - 0.5) * sk; this.camPos.z += (Math.random() - 0.5) * sk;
    }

    cam.position.copy(this.camPos);
    cam.lookAt(this.look);
    if (w > 0) {
      // the orbit already swings round behind; the last stretch eases onto the exact gameplay pose
      const e = w * w;
      _q2.copy(cam.quaternion);
      cam.position.lerp(_a, e);
      cam.quaternion.slerpQuaternions(_q2, _q, e);
    }
    cam.fov = lerp(fov, gameFov, w * w);
    cam.updateProjectionMatrix();
  }
}
