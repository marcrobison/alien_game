import * as THREE from 'three';
import { G } from './state.js';
import { Input } from './input.js';
import { pick } from './util.js';

export const FORM_ORDER = ['cinder', 'quad', 'velo', 'shard'];
// the transformation cutscene freezes the world, so multiplayer transforms on the spot instead
const cutscenes = () => (G.mp ? null : G.cine);
const GREEN = new THREE.Color(0x39ff7a), RED = new THREE.Color(0xff3030), YELLOW = new THREE.Color(0xffb020);

// The device's state machine: ready → selecting (dial up) → slam → cutscene → active → warning → recharge → ready
export class Watch {
  constructor() {
    this.state = 'ready';
    this.sel = 0;
    this.duration = 60;
    this.timeLeft = 0;
    this.recharge = 0;
    this.rechargeMax = 1;
    this.malf = 0;
    this.beepT = 0;
    this.dialUp = 0;
    this.slamT = 0;
    this.color = GREEN.clone();
    this.css = '#39ff7a';
  }

  get active() { return this.state === 'active'; }

  open() {
    const P = G.player;
    if (this.state === 'recharge') {
      G.audio.play('buzz');
      G.hud.toast('The dial won\'t respond — still recharging.', 1.6);
      return;
    }
    if (this.state !== 'ready' || P.form !== 'boy') return;
    this.state = 'selecting';
    G.audio.play('dialUp');
    G.hud.showSelector(true);
    G.hud.setSel(this.sel);
  }
  close() {
    this.state = 'ready';
    G.audio.play('dialDown');
    G.hud.showSelector(false);
  }
  turn(d) {
    this.sel = (this.sel + d + FORM_ORDER.length) % FORM_ORDER.length;
    G.audio.play('turn', 0.01);
    G.hud.setSel(this.sel);
  }
  slam() {
    this.state = 'slamming';
    this.slamT = 0;
    if (!cutscenes()) G.audio.play('slam'); // the cutscene plays it when his palm hits the dial
    G.hud.showSelector(false);
    let form = FORM_ORDER[this.sel];
    if (Math.random() < 0.08) {
      form = pick(FORM_ORDER.filter((f) => f !== form));
      this.malf = 2.5;
      G.audio.play('malfunction');
      this.pendingToast = `Malfunction! Wanted ${G.player.formName(FORM_ORDER[this.sel])}, got ${G.player.formName(form)}.`;
    }
    this.pending = form;
  }

  // called by the player when a transformation ends
  ended(reason) {
    this.state = 'recharge';
    this.rechargeMax = this.recharge = reason === 'ko' ? 18 : reason === 'manual' ? 7 : 12;
  }

  update(dt, rdt) {
    const P = G.player;
    if (this.malf > 0) this.malf -= rdt;

    switch (this.state) {
      case 'ready':
        if (Input.hit('KeyQ')) this.open();
        break;
      case 'selecting': {
        if (Input.hit('KeyQ') || Input.hit('Escape')) { this.close(); break; }
        if (Input.wheel) this.turn(Input.wheel > 0 ? 1 : -1);
        if (Input.hit('ArrowRight') || Input.hit('KeyE')) this.turn(1);
        if (Input.hit('ArrowLeft')) this.turn(-1);
        for (let i = 0; i < 4; i++) if (Input.hit('Digit' + (i + 1)) && i !== this.sel) { this.sel = i; G.audio.play('turn'); G.hud.setSel(i); }
        if (Input.mousePressed[0] || Input.hit('Space') || Input.hit('Enter') || Input.hit('KeyF')) this.slam();
        break;
      }
      case 'slamming':
        this.slamT += rdt;
        // with the cutscene, the slam itself is shown in it, so it starts straight away
        const cine = cutscenes();
        if ((cine || this.slamT >= 0.16) && this.pending) {
          const f = this.pending; this.pending = null;
          const begin = () => {
            this.state = 'active';
            this.timeLeft = this.duration;
            if (this.pendingToast) { G.hud.toast(this.pendingToast, 2.6); this.pendingToast = null; }
          };
          // the transformation cutscene swaps the model itself and hands control back when it ends;
          // the timer doesn't start until then
          if (cine) { this.state = 'cutscene'; cine.start(f, begin); }
          else { P.transform(f); begin(); }
        }
        break;
      case 'active':
        if (G.ult?.active) break; // the clock holds while an ultimate plays
        this.timeLeft -= dt;
        if (this.timeLeft <= 10) {
          this.beepT -= dt;
          if (this.beepT <= 0) {
            G.audio.play('beep');
            this.beepT = 0.12 + (this.timeLeft / 10) * 0.5;
          }
        }
        if (Input.hit('KeyT')) { G.hud.toast('Tapped the emblem — changing back.', 1.4); P.revert('manual'); break; }
        if (Input.hit('KeyQ')) G.hud.toast('Tap the emblem (T) to change back early.', 1.4);
        if (this.timeLeft <= 0) P.revert('timeout');
        break;
      case 'recharge':
        this.recharge -= dt;
        if (Input.hit('KeyQ')) this.open();
        if (this.recharge <= 0) {
          this.state = 'ready';
          G.audio.play('click');
          G.audio.tone(1320, { dur: 0.12, vol: 0.08, delay: 0.05 });
          G.hud.toast('Watch recharged — ready.', 1.4);
        }
        break;
    }

    // dial animation (pops up on a spring)
    const up = this.state === 'selecting' ? 1 : 0;
    this.dialUp += (up - this.dialUp) * (1 - Math.exp(-rdt * 22));
    // (multiplayer: time can't slow down for one player)
    G.timeScale = this.state === 'selecting' && !G.mp ? 0.25 : 1;

    // colour: green ready, red timing-out/recharging, yellow malfunction
    let label = 'READY', frac = 1;
    const flashOn = Math.sin(G.time * (this.timeLeft < 4 ? 40 : 24)) > 0;
    if (this.malf > 0) { this.color.copy(YELLOW); label = 'MALFUNCTION'; }
    else if (this.state === 'active' && this.timeLeft <= 10) { this.color.copy(flashOn ? RED : GREEN); label = 'TIMING OUT'; }
    else if (this.state === 'recharge') { this.color.copy(RED); label = 'RECHARGING'; }
    else this.color.copy(GREEN);
    if (this.state === 'selecting') { label = 'SELECT'; this.color.copy(GREEN).multiplyScalar(1 + Math.sin(G.time * 30) * 0.08); }
    if (this.state === 'active') { frac = Math.max(this.timeLeft, 0) / this.duration; if (this.malf <= 0 && this.timeLeft > 10) label = Math.ceil(this.timeLeft) + 's'; }
    if (this.state === 'recharge') frac = 1 - this.recharge / this.rechargeMax;
    this.css = '#' + this.color.getHexString();
    G.hud.setWatch(this.css, frac, label, this.state === 'selecting');

    // push colour into every emblem / the wrist device
    const glow = this.state === 'ready' ? 1.3 : this.state === 'selecting' ? 2.4 : 2.2;
    for (const k in P.models) {
      const m = P.models[k];
      for (const mat of m.emblems) mat.color.copy(this.color).multiplyScalar(glow);
      if (m.watch) m.watch.seamMat.color.copy(this.color).multiplyScalar(this.state === 'recharge' ? 1.2 : 1.6);
    }
  }
}
