import * as THREE from 'three';
import { G } from './state.js';
import { V3, clamp, lerp, dirFromYaw } from './util.js';

// Quadbrute's Skyhook, played as a short cutscene (like the ultimates, but over in a few seconds
// and never waiting on anything: the game keeps running underneath, only slowed).
//   1. CATCH — letterbox in, time all but stops on the pair in mid-air.
//   2. FALL  — time picks up; he comes down with it, flipping or spinning (Player.skyhookPose).
//   3. SLAM  — a hit-stop on impact, the title card, the aftermath in slow motion.
//   4. OUT   — back to the gameplay camera.
// Player.skyhookGrab starts it, Player.skyhookLand calls slam(). In co-op the robots belong to the
// whole room, so the shot plays at full speed there.
//
// How it's shot is a STYLE (G.skyStyle, or ?sky=<name> in the address, remembered):
//   classic — side-on, swinging round to the front as the camera drops to street level.
//   impact  — freeze-frames: the catch and the slam each all but stop time, with a zoom punch in
//             and (on the slam) a Dutch tilt.
//   orbit   — one long pan: from over his shoulder at the catch, round his side, to in front of
//             him for the slam, still circling the crater after.
//   cuts    — three hard-cut shots: looking up at the catch from below, from above him as he
//             plunges at the street, and a wide street-level shot of the crater.
// Timings in real seconds: freeze (time all but stopped on the catch, at kFreeze), catchT (the
// catch held at kCatch) easing over ramp to kFall for the fall; stop (the hit-stop, at kStop),
// after (the aftermath at kAfter), out (easing back to full speed and the gameplay camera).
// punch: how hard the zoom punches in on the catch and the slam.
export const SKY_STYLES = {
  classic: { name: 'Classic', freeze: 0, kFreeze: 0.07, catchT: 0.55, kCatch: 0.07, ramp: 0.35, kFall: 0.5, stop: 0.16, kStop: 0.02, after: 0.7, kAfter: 0.3, out: 0.55, punch: 0 },
  impact:  { name: 'Freeze-frame', freeze: 0.34, kFreeze: 0.004, catchT: 0.75, kCatch: 0.06, ramp: 0.35, kFall: 0.45, stop: 0.45, kStop: 0.003, after: 0.85, kAfter: 0.22, out: 0.55, punch: 1 },
  orbit:   { name: 'Orbit', freeze: 0.15, kFreeze: 0.01, catchT: 0.5, kCatch: 0.05, ramp: 0.5, kFall: 0.3, stop: 0.22, kStop: 0.01, after: 1.1, kAfter: 0.2, out: 0.6, punch: 0.6 },
  cuts:    { name: 'Hard cuts', freeze: 0.22, kFreeze: 0.006, catchT: 0.65, kCatch: 0.05, ramp: 0.2, kFall: 0.55, stop: 0.3, kStop: 0.005, after: 0.9, kAfter: 0.28, out: 0.5, punch: 0.8 },
};
// Each Skyhook is shot in the next style in turn (from a random one), unless one is pinned:
// G.skyStyle, or ?sky=<name> in the address (remembered; ?sky=rotate goes back to rotating).
const ORDER = Object.keys(SKY_STYLES);
// ...and ones a move asks for by name (o.style), not in the rotation:
//   side — Hellfire Tackle's: a side-on tracking shot of what he let go of gliding into the wall,
//          time near stopped as he lets go and slow all the way to the blast, then the fireball.
SKY_STYLES.side = { name: 'Side-on', freeze: 0.15, kFreeze: 0.04, catchT: 0.45, kCatch: 0.1, ramp: 0.35, kFall: 0.28, stop: 0.22, kStop: 0.02, after: 0.95, kAfter: 0.22, out: 0.5, punch: 0.5 };
let turn = Math.random() * ORDER.length | 0;
export function skyStyleName() {
  const q = new URLSearchParams(location.search).get('sky');
  try {
    if (q === 'rotate') localStorage.removeItem('skyStyle');
    else if (q && SKY_STYLES[q]) localStorage.setItem('skyStyle', q);
  } catch (_) {}
  let s = G.skyStyle;
  if (!s) { try { s = localStorage.getItem('skyStyle'); } catch (_) {} }
  if (SKY_STYLES[s]) return s;
  return ORDER[turn++ % ORDER.length];
}

const ss = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const _a = new V3(), _b = new V3(), _d = new V3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();

export class SkyhookCut {
  constructor() {
    this.active = false;
    const $ = (id) => document.getElementById(id);
    this.el = { root: $('cine'), card: $('cineCard'), name: $('cineName'), tag: $('cineTag') };
    this.camPos = new V3(); this.look = new V3(); this.slamAt = new V3();
    this.k = 1;
    this.S = SKY_STYLES.classic;
  }

  // P: this player. e: what he caught, rival: whether it's another player. o.victim: this player is
  // the one caught, by that (remote) Quadbrute: the same shot of it carrying him down, at full speed
  // (its machine's slow motion already shows in how it moves) and no hand-back blow.
  //
  // Shared by every alien's flair move (not only the Skyhook): the move starts it, calls slam() on
  // its big impact, and passes
  //   o.cards  — title cards: { catch: [name, tagline], slam: [name, tagline] } (Skyhook's by default;
  //              shown to the one doing it and, with o.victim, to the one it's done to)
  //   o.live   — () => whether the move is still going: once false before slam(), the shot skips
  //              straight to the hand-back (default: the Skyhook's own check)
  //   o.sound  — [catch sound, slam sound] for G.audio.play (default the Skyhook's fanfare and slam)
  //   o.style  — a SKY_STYLES name to shoot it in (default: the next in the rotation)
  //   o.subject — what the shot is framed on instead of the one doing it (a move that throws
  //              something else into the air, or a dive): { pos, facing, radius, height, center(out) }
  //              (it may move; o.focus is accepted as another name for it, and a move can also
  //              set this.focus later, e.g. once it lets go of what it caught)
  start(P, e, rival, o = {}) {
    this.active = true;
    this.focus = o.focus || null;
    this.styleName = SKY_STYLES[o.style] ? o.style : skyStyleName();
    this.S = SKY_STYLES[this.styleName];
    this.t = 0; this.slamT = -1; this.after = null; this.cut = 0;
    this.e = e; this.rival = rival;
    this.victim = o.victim || null;
    this.subject = o.subject || o.focus || null;
    this.cards = o.cards || null;
    this.live = o.live || null;
    this.sound = o.sound || ['skyFanfare', 'skySlam'];
    this.slow = !G.mp?.coop && !this.victim;
    const S = this.subject || this.victim || P; // (the Quadbrute: the shot is framed on him)
    // film from whichever side of his heading has more room
    const f = dirFromYaw(this.victim || this.subject ? S.facing : P.moveYaw, new V3()), c = S.center(new V3());
    const right = new V3(-f.z, 0, f.x);
    const roomR = G.world.raycast(c, right, 14), roomL = G.world.raycast(c, _a.copy(right).negate(), 14);
    this.side = right.multiplyScalar(roomR >= roomL ? 1 : -1);
    this.fwd = f;
    this.y0 = S.pos.y;
    this.g0 = G.world.groundY(S.pos.x, S.pos.z, S.pos.y);
    this.camY = c.y + 0.6;
    this.k = this.slow ? this.S.kFreeze : 1;
    if (this.S.punch && G.grade) G.grade.uniforms.uRadial.value = 0.05 * this.S.punch; // (the catch lands like a hit)
    if (this.cards && 'catch' in this.cards) { if (this.cards.catch) this.card(...this.cards.catch); } // (catch: null, no card till the slam)
    else if (this.victim) this.card('SKYHOOKED!', `${this.victim.name} dragged you out of the sky`);
    else this.card('SKYHOOK!', rival ? 'Dragged out of the sky' : 'Out of the sky and into the street');
    if (this.sound[0]) G.audio.play(this.sound[0]);
    this.el.root.classList.add('on', 'sky');
    G.hud.el.hud.classList.add('cine');
  }

  // he hit the ground (with whatever he caught)
  // after: what to do as the shot hands back (the piledriven robot's finishing blow)
  slam(rival, after = null) {
    if (!this.active || this.slamT >= 0) { after?.(); return; }
    this.slamT = this.t;
    this.after = after;
    this.slamAt.copy((this.focus || this.subject || this.victim || G.player).pos);
    if (this.sound[1]) G.audio.play(this.sound[1]);
    if (G.grade) G.grade.uniforms.uRadial.value = 0.06; // (a punch of radial blur, easing off)
    // hand back to a level gameplay camera (he was probably looking up, aiming the leap)
    G.camPitch = clamp(G.camPitch, -0.3, 0.2);
    if (this.cards?.slam) this.card(...this.cards.slam);
    else this.card('SKYHOOK SLAM!', this.victim ? 'Driven into the street' : rival ? 'From the top rope' : 'Piledriven from the sky');
  }

  // the title card, slammed onto the screen (restarts its animation)
  card(name, tag) {
    const c = this.el.card;
    this.el.name.textContent = name;
    this.el.tag.textContent = tag;
    c.classList.remove('show');
    void c.offsetWidth;
    c.classList.add('show');
  }

  runAfter() { const f = this.after; this.after = null; f?.(); }

  finish() {
    if (!this.active) return;
    this.runAfter();
    this.active = false;
    this.k = 1;
    this.el.root.classList.remove('on', 'sky');
    this.el.card.classList.remove('show');
    G.hud.el.hud.classList.remove('cine');
    if (G.grade && !G.ult?.active) G.grade.uniforms.uRadial.value = 0;
  }

  // real seconds since the slam (or since the catch, if he never made it down)
  update(rdt) {
    if (!this.active) return;
    const P = G.player, S = this.S;
    this.t += rdt;
    // the catch fell through (knocked out of the form, an ultimate…): straight to the hand-back
    const live = this.live ? this.live() : this.victim ? P.carried : P.skyhook;
    if (this.slamT < 0 && (!live || this.t > 7)) this.slamT = this.t - S.stop - S.after;
    const u = this.slamT >= 0 ? this.t - this.slamT : -1;
    if (u > S.stop + S.after + S.out) { this.finish(); return; }
    let k;
    if (u < 0) k = this.t < S.freeze ? S.kFreeze : lerp(S.kCatch, S.kFall, ss(S.catchT, S.catchT + S.ramp, this.t));
    else if (u < S.stop) k = S.kStop;
    else k = lerp(S.kAfter, 1, ss(S.stop + S.after, S.stop + S.after + S.out, u));
    this.k = this.slow ? k : 1;
    if (u >= S.stop + S.after) this.el.card.classList.remove('show');
    // (the radial blur kicked by the catch and the slam, easing off once time moves again)
    const rad = G.grade?.uniforms.uRadial;
    if (rad && ((u < 0 && this.t > S.freeze) || u > S.stop)) rad.value *= Math.exp(-5 * rdt);
    // the hard-cut style's cut from the catch to the fall: a flash across it
    if (this.styleName === 'cuts' && u < 0 && this.t >= S.catchT && !this.cut) { this.cut = 1; G.hud.flash('#ffffff', 0.25, 0.12); }
  }

  // a direction round him on the ground: a = 0 straight out to the side he's filmed from,
  // +π/2 in front of him, -π/2 behind
  around(a, out) { return out.copy(this.side).multiplyScalar(Math.cos(a)).addScaledVector(this.fwd, Math.sin(a)); }

  // called after the gameplay camera is placed: overrides it, blending back to it at the end
  camera(cam) {
    if (!this.active) return;
    const me = G.player, P = this.focus || this.subject || this.victim || me, H = P.height; // (P: the Quadbrute)
    const S = this.S, St = S.stop + S.after;
    _a.copy(cam.position); _q.copy(cam.quaternion);
    const gameFov = cam.fov;
    const u = this.slamT >= 0 ? this.t - this.slamT : -1;
    const w = u < 0 ? 0 : ss(St, St + S.out, u);
    // him and what he caught, held up over his head; on the impact, the crater
    const c = P.center(_b); c.y += H * 0.3;
    const cx = c.x, cy = c.y, cz = c.z;
    const slamLook = (out) => this.victim ? me.center(out) : out.set(P.pos.x, P.pos.y + H * 0.7, P.pos.z);
    // how far down he's come (0 at the catch, 1 on the ground)
    const fall = clamp((this.y0 - P.pos.y) / Math.max(1, this.y0 - this.g0), 0, 1);
    const low = this.g0 + 0.7;
    // zoom punches: in on the catch, held through the freeze; in on the slam, held through the hit-stop
    const pc = S.punch * ss(0, 0.05, this.t) * (1 - ss(S.freeze, S.freeze + 0.45, this.t)) * (u < 0 ? 1 : 0);
    const ps = u < 0 ? 0 : S.punch * ss(0, 0.04, u) * (1 - ss(S.stop, S.stop + 0.6, u));
    let fov, roll = 0;
    const dir = _d;
    switch (this.styleName) {
      case 'impact': {
        if (u < 0) {
          this.look.set(cx, cy, cz);
          // in tight on the catch, pulling out wide as time starts again
          const dist = lerp(lerp(7, 12, ss(S.freeze, S.freeze + 0.7, this.t)), 11, fall);
          this.around(lerp(0.55, 0.2, ss(0, S.catchT + 0.9, this.t)), dir);
          this.camPos.set(P.pos.x + dir.x * dist, Math.max(lerp(this.camY, low, ss(0.05, 0.6, fall)), low), P.pos.z + dir.z * dist);
          fov = lerp(54, 60, fall);
        } else {
          slamLook(this.look);
          const dist = lerp(10, 8.5, ss(0, St, u));
          this.around(0.35, dir);
          this.camPos.set(P.pos.x + dir.x * dist, low, P.pos.z + dir.z * dist);
          fov = 62;
          roll = 0.13 * ss(0, 0.05, u); // (a Dutch tilt on the impact)
        }
        break;
      }
      case 'orbit': {
        // one continuous pan: over his shoulder at the catch, round his side, in front for the slam
        const prog = ss(0, 1, 0.3 * ss(0, S.catchT, this.t) + 0.7 * fall);
        if (u < 0) {
          this.look.set(cx, cy, cz);
          this.around(lerp(-2.0, 0.85, prog), dir);
          const dist = lerp(11, 10, fall);
          this.camPos.set(P.pos.x + dir.x * dist, Math.max(lerp(this.camY + 1.5, low + 0.6, ss(0.1, 0.85, fall)), low), P.pos.z + dir.z * dist);
          fov = lerp(56, 60, fall);
        } else {
          slamLook(this.look);
          this.around(0.85 + 0.7 * ss(0, St + S.out, u), dir); // (still circling the crater)
          const dist = lerp(9, 7.5, ss(0, St, u)) * (this.subject?.far || 1); // (far: a subject that wants a wider shot)
          this.camPos.set(P.pos.x + dir.x * dist, low + (this.subject?.far ? 1.5 : 0), P.pos.z + dir.z * dist);
          fov = 62;
        }
        break;
      }
      case 'cuts': {
        if (u < 0 && this.t < S.catchT) {
          // 1: from below, looking up at the catch (pushing in)
          this.look.set(cx, cy, cz);
          this.around(0.45, dir);
          const dist = lerp(10, 8, this.t / S.catchT);
          this.camPos.set(P.pos.x + dir.x * dist, Math.max(low, cy - 6), P.pos.z + dir.z * dist);
          fov = 50;
        } else if (u < 0) {
          // 2: from high off his shoulder, the street rushing up at him
          this.look.set(cx + this.fwd.x * 1.2, cy - 2.5, cz + this.fwd.z * 1.2);
          this.around(-0.45, dir);
          this.camPos.set(cx + dir.x * 6.5, cy + 4, cz + dir.z * 6.5);
          fov = 66;
        } else {
          // 3: wide at street level, the camera drifting along past the crater
          slamLook(this.look); this.look.y -= 0.4;
          this.around(0.1, dir);
          const drift = lerp(-1.2, 1.2, ss(0, St + S.out, u));
          const at = this.slamAt;
          this.camPos.set(at.x + dir.x * 9.5 + this.fwd.x * drift, this.g0 + 0.5, at.z + dir.z * 9.5 + this.fwd.z * drift);
          fov = 58;
          roll = -0.1;
        }
        break;
      }
      case 'side': {
        // level with it, off to its side and a little behind, tracking it in; after the blast, held
        // on the fireball, easing in a touch
        if (u < 0) this.look.set(cx, cy, cz);
        else this.look.copy(this.slamAt).setY(this.slamAt.y + 0.8);
        this.around(-0.35, dir);
        // (pulled well back from the blast: in slow motion the fireball would fill the screen)
        const at = u < 0 ? P.pos : this.slamAt, dist = u < 0 ? 11 : lerp(18, 16, ss(0, St + S.out, u));
        this.camPos.set(at.x + dir.x * dist, Math.max(this.camY + 0.6, low + 0.8) + (u < 0 ? 0 : 2), at.z + dir.z * dist);
        fov = 56;
        break;
      }
      default: { // classic
        if (u < 0) this.look.set(cx, cy, cz);
        else slamLook(this.look);
        // side-on, swinging round from three-quarters in front of him; down to the street ahead of him
        this.around(lerp(0.7, 0.15, ss(0, S.catchT + 0.9, this.t)), dir);
        // (wide enough for him and what he holds up over his head; in close and low for the impact)
        const dist = u < 0 ? lerp(13, 11, fall) : lerp(9, 7.5, ss(0, St, u));
        const camY = lerp(this.camY, low, ss(0.05, 0.6, fall));
        this.camPos.set(P.pos.x + dir.x * dist, Math.max(camY, low), P.pos.z + dir.z * dist);
        fov = u < 0 ? lerp(54, 60, fall) : 62;
      }
    }
    fov -= 16 * pc + 12 * ps;
    // keep the shot out of walls
    const d = _b.subVectors(this.camPos, this.look);
    const len = d.length(); d.divideScalar(len);
    const hit = G.world.raycast(this.look, d, len);
    if (hit < len) this.camPos.copy(this.look).addScaledVector(d, Math.max(P.radius + 0.8, hit - 0.3));
    if (G.shake > 0) {
      const s = G.shake * 0.3;
      this.camPos.x += (Math.random() - 0.5) * s; this.camPos.y += (Math.random() - 0.5) * s; this.camPos.z += (Math.random() - 0.5) * s;
    }
    cam.position.copy(this.camPos);
    cam.lookAt(this.look);
    if (roll) cam.rotateZ(roll);
    if (w > 0) {
      const e = w * w;
      _q2.copy(cam.quaternion);
      cam.position.lerp(_a, e);
      cam.quaternion.slerpQuaternions(_q2, _q, e);
    }
    cam.fov = lerp(fov, gameFov, w);
    cam.updateProjectionMatrix();
  }
}
