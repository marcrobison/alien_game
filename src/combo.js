import { G } from './state.js';

// Hit-chain combo, shared by every form. Each hit the alien lands within WINDOW seconds of the
// last one extends the chain; a longer chain raises the score multiplier on kills. Waiting too
// long or taking a real hit drops it. The chain survives a transformation, so swapping aliens
// mid-fight keeps it going. Basic-attack finishers (the third punch, fourth fireball…) live in
// player.js; they call callout() to name the move on the combo panel.
const WINDOW = 3;
const RANKS = [[50, 'UNSTOPPABLE'], [35, 'RAMPAGE'], [20, 'SAVAGE'], [10, 'BRUTAL'], [5, 'NICE']];

const $ = (id) => document.getElementById(id);

export const Combo = {
  n: 0, t: 0, best: 0, mult: 1, calloutT: 0,

  init() {
    this.el = { box: $('combo'), n: $('comboN'), rank: $('comboRank'), mult: $('comboMult'), bar: $('comboFill'), call: $('comboCall') };
    return this;
  },

  // multiplier steps up every 10 hits: x1, x1.5, x2, x2.5, capped at x3
  multFor(n) { return Math.min(3, 1 + Math.floor(n / 10) * 0.5); },

  hit(k = 1) {
    const before = this.mult;
    this.n += k;
    this.t = WINDOW;
    this.best = Math.max(this.best, this.n);
    this.mult = this.multFor(this.n);
    if (this.mult > before) { G.audio.play('pickup'); this.bump = 0.35; }
    this.pop = 0.15;
    this.render();
  },

  drop() {
    if (this.n >= 5) this.el.box.classList.add('broken');
    this.n = 0; this.t = 0; this.mult = 1;
    this.render();
  },

  callout(name) {
    this.el.call.textContent = name;
    this.el.call.classList.remove('show');
    void this.el.call.offsetWidth; // restart the pop animation
    this.el.call.classList.add('show');
    this.calloutT = 1.1;
  },

  render() {
    const on = this.n >= 2;
    this.el.box.classList.toggle('on', on);
    if (on) this.el.box.classList.remove('broken');
    this.el.n.textContent = this.n;
    const rank = RANKS.find(([m]) => this.n >= m);
    this.el.rank.textContent = rank ? rank[1] : 'HITS';
    this.el.mult.textContent = this.mult > 1 ? `x${this.mult} SCORE` : '';
  },

  update(dt) {
    if (this.t > 0) {
      this.t -= dt;
      this.el.bar.style.width = `${Math.max(0, this.t / WINDOW) * 100}%`;
      if (this.t <= 0) this.drop();
    }
    if (this.pop > 0) { this.pop -= dt; }
    if (this.bump > 0) { this.bump -= dt; }
    const s = 1 + Math.max(0, this.pop || 0) * 1.6 + Math.max(0, this.bump || 0) * 0.8;
    this.el.n.style.transform = `scale(${s.toFixed(3)})`;
    if (this.calloutT > 0 && (this.calloutT -= dt) <= 0) this.el.call.classList.remove('show');
  },
};
