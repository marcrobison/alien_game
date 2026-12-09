import { FORM_ORDER } from './watch.js';

const $ = (id) => document.getElementById(id);

// Alien silhouettes, shared by the dial selector and the watch's hologram
export const SIL = {
  cinder: `<svg viewBox="0 0 100 124"><path d="M50 2 C44 12 37 16 39 26 C35 22 35 16 37 12 C30 20 31 34 40 40 L60 40 C69 34 70 20 63 12 C65 16 65 22 61 26 C63 16 56 12 50 2Z"/><path d="M33 44 L67 44 L78 50 L86 80 L77 82 L70 60 L67 86 L72 120 L59 120 L52 90 L48 90 L41 120 L28 120 L33 86 L30 60 L23 82 L14 80 L22 50 Z"/></svg>`,
  quad: `<svg viewBox="0 0 100 124"><circle cx="50" cy="12" r="7"/><path d="M26 20 L74 20 L64 64 L36 64 Z"/><path d="M27 20 L11 24 L3 58 L12 60 L19 33 L30 30Z M73 20 L89 24 L97 58 L88 60 L81 33 L70 30Z"/><path d="M31 38 L19 44 L15 72 L23 74 L27 50 L34 46Z M69 38 L81 44 L85 72 L77 74 L73 50 L66 46Z"/><path d="M35 64 L65 64 L68 120 L55 120 L50 86 L45 120 L32 120 Z"/></svg>`,
  velo: `<svg viewBox="0 0 100 124"><path d="M66 32 C76 28 92 32 96 40 C90 45 78 45 68 44 Z"/><path d="M70 40 L60 66 L46 74 L40 68 L54 54 L64 36Z"/><path d="M46 70 L2 62 L4 57 L44 63Z"/><path d="M50 72 L60 90 L54 106 L49 104 L53 90 L44 77Z M54 70 L72 84 L70 100 L65 99 L66 87 L50 76Z"/><circle cx="52" cy="111" r="7"/><circle cx="68" cy="106" r="7"/><path d="M62 50 L78 60 L76 64 L60 56Z"/></svg>`,
  shard: `<svg viewBox="0 0 100 124"><path d="M40 20 L32 2 L45 13 L50 0 L55 13 L68 2 L60 20Z"/><path d="M41 16 L59 16 L61 29 L50 37 L39 29Z"/><path d="M28 40 L72 40 L63 74 L37 74Z"/><path d="M28 40 L13 30 L22 48Z M72 40 L87 30 L78 48Z"/><path d="M22 48 L12 84 L19 86 L31 54Z M78 48 L88 84 L81 86 L69 54Z"/><path d="M37 74 L48 74 L46 120 L35 120Z M52 74 L63 74 L65 120 L54 120Z"/></svg>`,
};
const NAMES = { cinder: 'CINDERSKULL', quad: 'QUADBRUTE', velo: 'VELOCIRAZOR', shard: 'SHARDJAW' };

export const Hud = {
  init() {
    this.el = {
      hud: $('hud'), form: $('formName'), hp: $('hpFill'), status: $('status'), abil: $('abilities'),
      watch: $('watchWidget'), timer: $('watchTimer'), wlabel: $('watchLabel'),
      sel: $('selector'), track: $('selTrack'), selName: $('selName'),
      toast: $('toast'), banner: $('banner'), bMain: $('bannerMain'), bSub: $('bannerSub'),
      wave: $('waveText'), enemies: $('enemyText'), score: $('scoreText'),
      vig: $('vignette'), flash: $('flash'),
      ult: $('ult'), ultFill: $('ultFill'), ultName: $('ultName'), ultPct: $('ultPct'),
      leap: $('leapBar'), leapFill: $('leapFill'), leapTick: $('leapTick'), leapPct: $('leapPct'), leapName: $('leapLbl'),
      hook: $('hookMark'), hookLbl: $('hookLbl'),
    };
    this.sils = FORM_ORDER.map((k) => {
      const d = document.createElement('div');
      d.className = 'sil';
      d.innerHTML = SIL[k];
      this.el.track.appendChild(d);
      return d;
    });
    this.toastT = 0; this.bannerT = 0; this.vigT = 0; this.flashT = 0; this.flashMax = 1;
    this.abChips = [];
    return this;
  },
  show(on) { this.el.hud.classList.toggle('hidden', !on); },

  setForm(name, color) {
    this.el.form.textContent = name.toUpperCase();
    document.documentElement.style.setProperty('--formc', color);
  },
  setHp(f) { this.el.hp.style.width = Math.max(0, f * 100).toFixed(1) + '%'; },
  setStatus(html) { if (html !== this._status) { this.el.status.innerHTML = html; this._status = html; } },

  // Quadbrute's leap charge, under the crosshair: f the charge (0..1, null hides it), reach the
  // charge it takes to land on the crosshair's spot (a tick on the bar; null: nothing to land on)
  setLeap(f, reach = null, hook = false, label = 'LEAP') {
    const e = this.el;
    if (f == null) {
      if (this._leapOn) { e.leap.classList.remove('on'); this._leapOn = false; }
      return;
    }
    if (label !== this._leapLbl) { e.leapName.textContent = label; this._leapLbl = label; }
    if (!this._leapOn) { e.leap.classList.add('on'); this._leapOn = true; }
    e.leapFill.style.width = (f * 100).toFixed(1) + '%';
    e.leapPct.textContent = hook ? 'SKYHOOK!' : f >= 1 ? 'MAX' : Math.round(f * 100) + '%';
    e.leap.classList.toggle('hook', hook);
    e.leap.classList.toggle('full', f >= 1);
    const tick = reach != null && reach <= 1;
    e.leap.classList.toggle('reach', tick && f >= reach);
    e.leap.classList.toggle('far', reach != null && reach > 1);
    e.leapTick.style.display = tick ? 'block' : 'none';
    if (tick) e.leapTick.style.left = (Math.max(0, reach) * 100).toFixed(1) + '%';
  },
  // Cinderskull's Sky Carry grip meter (the same bar under the crosshair): f the grip left (0..1,
  // null hides it), secs the time left
  setGrip(f, secs = 0) {
    this.setLeap(f, null, false, 'GRIP');
    if (f != null) this.el.leapPct.textContent = secs.toFixed(1) + 's';
  },
  // Quadbrute's Skyhook reticle on something in the air: at = { x, y } on screen (null hides it);
  // mode 'lock' (the leap he's aiming will catch it) or 'near' (catchable, not on this arc)
  // (label: another move's own text for the marker)
  setHook(at, mode = null, label = null) {
    const e = this.el.hook;
    if (!at || !mode) { if (this._hookOn) { e.className = ''; this._hookOn = false; } return; }
    this._hookOn = true;
    e.className = 'on ' + mode;
    e.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
    this.el.hookLbl.textContent = label || (mode === 'lock' ? 'SKYHOOK!' : 'AIRBORNE');
  },

  // the ultimate being aimed (name null hides it): info is what it will hit; none colours that a
  // warning (nothing in range); color the alien's
  setUltAim(name, info = '', color = '#ffd27a', none = false) {
    const e = this._ua || (this._ua = { root: document.getElementById('ultAim'), name: document.getElementById('uaName'), info: document.getElementById('uaInfo') });
    if (!name) { if (this._uaOn) { e.root.classList.remove('on'); this._uaOn = false; } return; }
    const key = `${name}|${info}|${color}|${none}`;
    if (key === this._uaKey && this._uaOn) return;
    this._uaKey = key; this._uaOn = true;
    e.name.textContent = name; e.info.textContent = info;
    e.root.style.setProperty('--uac', color);
    e.root.classList.add('on');
    e.root.classList.toggle('none', none);
  },

  setAbilities(list) {
    this.el.abil.innerHTML = '';
    this.abChips = list.map((a) => {
      const d = document.createElement('div');
      d.className = 'ab';
      d.innerHTML = `<div class="k">${a.key}</div><div class="n">${a.name}</div><div class="cd"></div>`;
      this.el.abil.appendChild(d);
      return { d, bar: d.querySelector('.cd'), id: a.id };
    });
  },
  updateAbilities(cdFrac, active) {
    for (const c of this.abChips) {
      const f = cdFrac[c.id] || 0;
      c.bar.style.width = (f > 0 ? (1 - f) * 100 : 0) + '%';
      c.d.classList.toggle('cooling', f > 0);
      c.d.classList.toggle('active', !!active[c.id]);
    }
  },

  setWatch(css, frac, label, up) {
    if (css !== this._wc) { document.documentElement.style.setProperty('--wc', css); this._wc = css; }
    this.el.timer.style.strokeDasharray = `${(frac * 100).toFixed(1)} 100`;
    if (label !== this._wl) { this.el.wlabel.textContent = label; this._wl = label; }
    this.el.watch.classList.toggle('up', up);
  },
  // ultimate meter: fills toward R; glows and pulses when full (and only usable as an alien)
  setUlt(frac, name, alien) {
    const pct = Math.floor(frac * 100);
    const key = `${pct}|${name}|${alien}`;
    if (key === this._ult) return;
    this._ult = key;
    this.el.ultFill.style.width = `${frac * 100}%`;
    this.el.ultName.textContent = name;
    this.el.ultPct.textContent = frac >= 1 ? (alien ? 'READY' : 'TRANSFORM') : `${pct}%`;
    this.el.ult.classList.toggle('ready', frac >= 1);
    this.el.ult.classList.toggle('kid', !alien);
  },
  showSelector(on) { this.el.sel.classList.toggle('hidden', !on); },
  setSel(i) {
    const n = FORM_ORDER.length;
    this.sils.forEach((d, k) => {
      let off = k - i;
      if (off > n / 2) off -= n;
      if (off < -n / 2) off += n;
      const ax = Math.abs(off);
      d.style.transform = `translateX(${off * 120}px) scale(${off === 0 ? 1.1 : 0.6})`;
      d.style.opacity = off === 0 ? 1 : ax === 1 ? 0.45 : 0.12;
    });
    this.el.selName.textContent = NAMES[FORM_ORDER[i]];
  },

  toast(msg, dur = 2.2) {
    this.el.toast.textContent = msg;
    this.el.toast.style.opacity = 1;
    this.toastT = dur;
  },
  banner(main, sub = '', dur = 2.5, color = '#fff') {
    this.el.bMain.textContent = main;
    this.el.bMain.style.color = color;
    this.el.bSub.textContent = sub;
    this.el.banner.style.opacity = 1;
    this.bannerT = dur;
  },
  setWave(t, e) {
    if (t !== this._wt) { this.el.wave.textContent = t; this._wt = t; }
    if (e !== this._et) { this.el.enemies.textContent = e; this._et = e; }
  },
  setScore(n) { if (n !== this._sc) { this.el.score.textContent = n.toLocaleString(); this._sc = n; } },
  hurt(amount) { this.vigT = Math.min(0.6, this.vigT + 0.12 + amount * 0.01); },
  flash(css, strength = 0.8, dur = 0.5) {
    this.el.flash.style.background = css;
    this.flashT = dur; this.flashMax = dur; this.flashStr = strength;
  },
  update(dt) {
    if (this.toastT > 0) { this.toastT -= dt; if (this.toastT <= 0) this.el.toast.style.opacity = 0; }
    if (this.bannerT > 0) { this.bannerT -= dt; if (this.bannerT <= 0) this.el.banner.style.opacity = 0; }
    this.vigT = Math.max(0, this.vigT - dt);
    this.el.vig.style.opacity = Math.min(1, this.vigT * 2.5);
    if (this.flashT > 0) { this.flashT -= dt; this.el.flash.style.opacity = Math.max(0, this.flashT / this.flashMax) * this.flashStr; }
  },
};
