// Tiny WebAudio synth: every sound in the game is generated, no assets — unless sounds/custom.json
// names an audio file (in sounds/) to play in place of one of them, e.g.
//   { "skyFanfare": "my-fanfare.mp3", "skySlam": "my-slam.mp3" }
// (an empty name, or a file that won't load, keeps the generated sound).
let ctx = null, master = null, noiseBuf = null;
const last = {};
const custom = {}; // sound name → decoded AudioBuffer
const playing = {}; // sound name → the custom file's source now playing

async function loadCustom() {
  try {
    const res = await fetch('sounds/custom.json', { cache: 'no-cache' });
    if (!res.ok) return;
    const map = await res.json();
    for (const [name, file] of Object.entries(map)) {
      if (name.startsWith('_') || typeof file !== 'string' || !file) continue;
      try {
        const r = await fetch('sounds/' + encodeURIComponent(file));
        if (!r.ok) { console.warn(`sounds/custom.json: couldn't load sounds/${file} for "${name}"`); continue; }
        custom[name] = await ctx.decodeAudioData(await r.arrayBuffer());
      } catch (e) { console.warn(`sounds/custom.json: sounds/${file} for "${name}" isn't audio this browser can play`); }
    }
  } catch (_) { /* no custom sounds */ }
}

function env(g, t, vol, attack, dur) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(vol, 0.0002), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}

export const Sfx = {
  // ?mute in the URL (or setMuted(true)) silences everything, e.g. for automated tests. (?nolock,
  // the automated-playtest switch, implies it: a test shouldn't make noise at the person working.)
  muted: ['mute', 'nolock'].some((k) => new URLSearchParams(location.search).has(k)),
  setMuted(m) {
    this.muted = !!m;
    if (master) master.gain.value = this.muted ? 0 : 0.5;
  },

  init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.5;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 6;
    master.connect(comp); comp.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    loadCustom();
  },

  tone(f, { type = 'sine', dur = 0.15, vol = 0.2, f2 = null, delay = 0, attack = 0.005 } = {}) {
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const g = ctx.createGain();
    env(g, t, vol, attack, dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.05);
  },

  noise({ dur = 0.3, vol = 0.25, type = 'lowpass', f = 1200, f2 = null, q = 0.8, delay = 0, attack = 0.005 } = {}) {
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf; s.loop = true;
    const fl = ctx.createBiquadFilter();
    fl.type = type; fl.Q.value = q;
    fl.frequency.setValueAtTime(f, t);
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const g = ctx.createGain();
    env(g, t, vol, attack, dur);
    s.connect(fl); fl.connect(g); g.connect(master);
    s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
  },

  // A brass note: three detuned saws through a lowpass that blares open on the attack (and a
  // little scoop up into the pitch), held, then released.
  brass(f, { dur = 0.3, vol = 0.1, delay = 0, bright = 3200 } = {}) {
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const fl = ctx.createBiquadFilter();
    fl.type = 'lowpass'; fl.Q.value = 1.4;
    fl.frequency.setValueAtTime(f * 1.5, t);
    fl.frequency.exponentialRampToValueAtTime(bright, t + 0.05);
    fl.frequency.exponentialRampToValueAtTime(Math.max(f * 2.5, 900), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.03);
    g.gain.linearRampToValueAtTime(vol * 0.7, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.15);
    for (const det of [-8, 0, 7]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth'; o.detune.value = det;
      o.frequency.setValueAtTime(f * 0.97, t);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.05);
      o.connect(fl); o.start(t); o.stop(t + dur + 0.2);
    }
    fl.connect(g); g.connect(master);
  },

  // A continuous filtered-noise bed (jets, wind). Returns a handle.
  loop({ type = 'bandpass', f = 600, q = 1 } = {}) {
    if (!ctx) return { set() {}, stop() {} };
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf; s.loop = true;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0;
    s.connect(fl); fl.connect(g); g.connect(master); s.start();
    return {
      set(vol, freq) {
        const t = ctx.currentTime;
        g.gain.setTargetAtTime(vol, t, 0.06);
        if (freq) fl.frequency.setTargetAtTime(freq, t, 0.08);
      },
      stop() { try { g.gain.setTargetAtTime(0, ctx.currentTime, 0.05); s.stop(ctx.currentTime + 0.3); } catch (e) {} },
    };
  },

  play(name, minGap = 0.035) {
    if (!ctx) return;
    const now = ctx.currentTime;
    if (last[name] && now - last[name] < minGap) return;
    last[name] = now;
    if (custom[name]) { // (a file named in sounds/custom.json, in place of the generated one)
      try { playing[name]?.stop(); } catch (_) {} // (never two of the same file over each other)
      const s = ctx.createBufferSource();
      s.buffer = custom[name]; s.connect(master); s.start();
      playing[name] = s;
      s.onended = () => { if (playing[name] === s) playing[name] = null; };
      return;
    }
    const T = this.tone.bind(this), N = this.noise.bind(this);
    switch (name) {
      case 'click': T(1900, { type: 'square', dur: 0.035, vol: 0.12 }); T(950, { type: 'square', dur: 0.03, vol: 0.08, delay: 0.02 }); break;
      case 'dialUp': T(1900, { type: 'square', dur: 0.035, vol: 0.12 }); T(500, { f2: 1300, dur: 0.18, vol: 0.12, delay: 0.03 }); N({ type: 'highpass', f: 5000, dur: 0.08, vol: 0.06 }); break;
      case 'dialDown': T(1300, { f2: 500, dur: 0.12, vol: 0.1 }); break;
      case 'turn': T(1500, { type: 'triangle', dur: 0.035, vol: 0.12 }); T(2300, { dur: 0.03, vol: 0.05 }); break;
      case 'slam':
        N({ f: 380, dur: 0.35, vol: 0.55 }); T(130, { f2: 50, dur: 0.35, vol: 0.45 });
        [523, 659, 784, 1046].forEach((f, i) => T(f, { dur: 0.7, vol: 0.07, delay: 0.06 + i * 0.03 }));
        break;
      case 'transform': N({ type: 'bandpass', f: 250, f2: 3500, dur: 0.8, vol: 0.32, q: 1.4 }); T(180, { type: 'sawtooth', f2: 900, dur: 0.6, vol: 0.06 }); break;
      case 'revert': T(900, { type: 'sawtooth', f2: 140, dur: 0.8, vol: 0.09 }); N({ type: 'bandpass', f: 3000, f2: 200, dur: 0.7, vol: 0.25 }); break;
      case 'beep': T(1750, { type: 'square', dur: 0.06, vol: 0.1 }); break;
      case 'buzz': T(110, { type: 'sawtooth', dur: 0.28, vol: 0.14 }); T(116, { type: 'sawtooth', dur: 0.28, vol: 0.1 }); break;
      case 'malfunction': T(300, { type: 'square', f2: 900, dur: 0.12, vol: 0.08 }); T(900, { type: 'square', f2: 250, dur: 0.18, vol: 0.08, delay: 0.12 }); break;
      case 'fireball': N({ f: 1100, f2: 180, dur: 0.38, vol: 0.32 }); T(220, { f2: 80, dur: 0.25, vol: 0.12 }); break;
      case 'explode': N({ f: 700, f2: 60, dur: 1.1, vol: 0.6 }); T(95, { f2: 28, dur: 0.9, vol: 0.4 }); break;
      case 'punch': N({ f: 600, dur: 0.12, vol: 0.4 }); T(150, { f2: 55, dur: 0.14, vol: 0.32 }); break;
      case 'clap': N({ f: 3000, f2: 90, dur: 1.3, vol: 0.85 }); T(70, { f2: 24, dur: 1.1, vol: 0.6 }); N({ type: 'highpass', f: 4000, dur: 0.6, vol: 0.15, delay: 0.15 }); break;
      case 'land': N({ f: 320, dur: 0.7, vol: 0.75 }); T(75, { f2: 26, dur: 0.6, vol: 0.55 }); break;
      case 'step': T(60, { f2: 35, dur: 0.18, vol: 0.25 }); N({ f: 200, dur: 0.15, vol: 0.15 }); break;
      case 'whoosh': N({ type: 'bandpass', f: 400, f2: 2600, dur: 0.32, vol: 0.22, q: 1.2 }); break;
      case 'skid': N({ type: 'highpass', f: 1800, dur: 0.45, vol: 0.14 }); T(1200, { type: 'sawtooth', f2: 700, dur: 0.35, vol: 0.03 }); break;
      case 'shard': T(2500, { type: 'triangle', f2: 1700, dur: 0.12, vol: 0.09 }); T(3400, { dur: 0.1, vol: 0.04 }); break;
      case 'crystal': [880, 1320, 1760, 2350].forEach((f, i) => T(f, { type: 'triangle', dur: 0.4, vol: 0.06, delay: i * 0.05 })); N({ type: 'highpass', f: 3000, dur: 0.3, vol: 0.08 }); break;
      case 'shatter': N({ type: 'highpass', f: 2500, dur: 0.5, vol: 0.3 }); [2900, 3700, 2200].forEach((f, i) => T(f, { type: 'triangle', dur: 0.15, vol: 0.05, delay: i * 0.04 })); break;
      case 'laserCharge': T(250, { type: 'sawtooth', f2: 1200, dur: 0.85, vol: 0.035 }); break;
      case 'laser': T(1600, { type: 'sawtooth', f2: 300, dur: 0.28, vol: 0.1 }); N({ type: 'highpass', f: 3000, dur: 0.2, vol: 0.08 }); break;
      case 'reflect': T(2200, { type: 'sawtooth', f2: 3800, dur: 0.2, vol: 0.08 }); T(1100, { type: 'triangle', dur: 0.3, vol: 0.06 }); break;
      case 'sonic': T(410, { type: 'square', dur: 0.55, vol: 0.06 }); T(436, { type: 'square', dur: 0.55, vol: 0.06 }); T(820, { type: 'sine', f2: 1600, dur: 0.5, vol: 0.05 }); break;
      case 'splash': N({ type: 'highpass', f: 1400, dur: 0.28, vol: 0.18 }); break;
      case 'hiss': N({ type: 'highpass', f: 4500, dur: 0.5, vol: 0.12 }); break;
      case 'bullet': T(950, { type: 'square', f2: 300, dur: 0.06, vol: 0.04 }); break;
      case 'ricochet': T(2600, { f2: 1100, dur: 0.16, vol: 0.07 }); break;
      case 'hurt': T(320, { type: 'square', f2: 120, dur: 0.15, vol: 0.1 }); break;
      case 'enemyDie': N({ f: 1400, f2: 120, dur: 0.5, vol: 0.32 }); T(420, { type: 'sawtooth', f2: 50, dur: 0.45, vol: 0.08 }); break;
      case 'hit': N({ type: 'bandpass', f: 1200, dur: 0.06, vol: 0.18 }); break;
      case 'melt': N({ f: 500, dur: 0.9, vol: 0.2 }); T(200, { f2: 80, dur: 0.8, vol: 0.06 }); break;
      case 'ignite': N({ f: 900, f2: 300, dur: 0.5, vol: 0.2 }); break;
      case 'drain': T(700, { f2: 220, dur: 0.35, vol: 0.06 }); break;
      case 'grab': T(140, { dur: 0.1, vol: 0.2 }); N({ f: 400, dur: 0.12, vol: 0.2 }); break;
      case 'throw': N({ type: 'bandpass', f: 300, f2: 1600, dur: 0.4, vol: 0.3 }); break;
      case 'crack': N({ type: 'highpass', f: 3200, dur: 0.16, vol: 0.25 }); T(2100, { f2: 900, dur: 0.1, vol: 0.06 }); break;
      case 'pickup': [660, 990, 1320].forEach((f, i) => T(f, { dur: 0.15, vol: 0.08, delay: i * 0.05 })); break;
      case 'glass': for (let i = 0; i < 5; i++) T(2500 + Math.random() * 2500, { type: 'triangle', dur: 0.12, vol: 0.03, delay: i * 0.04 + Math.random() * 0.05 }); break;
      case 'wave': [392, 523, 659, 784].forEach((f, i) => T(f, { type: 'triangle', dur: 0.3, vol: 0.09, delay: i * 0.09 })); break;
      case 'victory': [523, 659, 784, 1046, 784, 1046].forEach((f, i) => T(f, { type: 'triangle', dur: 0.35, vol: 0.1, delay: i * 0.12 })); break;
      case 'tie': T(1000, { type: 'triangle', f2: 2000, dur: 0.25, vol: 0.07 }); break;
      // transformation cutscene
      case 'charge': T(220, { type: 'sawtooth', f2: 1400, dur: 0.6, vol: 0.06, attack: 0.05 }); N({ type: 'bandpass', f: 600, f2: 4000, dur: 0.6, vol: 0.12, q: 2, attack: 0.05 }); break;
      case 'roarCinder':
        N({ f: 300, f2: 1200, dur: 1.3, vol: 0.55, attack: 0.12 });
        T(95, { type: 'sawtooth', f2: 62, dur: 1.2, vol: 0.14, attack: 0.08 }); T(142, { type: 'sawtooth', f2: 90, dur: 1.1, vol: 0.08, attack: 0.08 });
        N({ type: 'highpass', f: 2500, dur: 1.0, vol: 0.08, delay: 0.1 });
        break;
      case 'roarQuad':
        T(70, { type: 'sawtooth', f2: 48, dur: 1.4, vol: 0.2, attack: 0.1 }); T(105, { type: 'square', f2: 72, dur: 1.3, vol: 0.06, attack: 0.1 });
        N({ f: 260, f2: 520, dur: 1.4, vol: 0.6, attack: 0.15 });
        break;
      case 'screech':
        T(1100, { type: 'sawtooth', f2: 2600, dur: 0.45, vol: 0.06, attack: 0.02 }); T(1650, { type: 'square', f2: 3300, dur: 0.38, vol: 0.03 });
        N({ type: 'bandpass', f: 2400, f2: 5200, dur: 0.5, vol: 0.18, q: 3 });
        break;
      case 'roarShard':
        [1760, 1320, 990, 660].forEach((f, i) => T(f, { type: 'triangle', f2: f * 0.7, dur: 0.9, vol: 0.05, delay: i * 0.04 }));
        T(110, { type: 'sawtooth', f2: 75, dur: 1.1, vol: 0.1, attack: 0.08 });
        N({ type: 'bandpass', f: 1800, f2: 600, dur: 1.0, vol: 0.2, q: 1.5 });
        break;
      // ultimates
      case 'ultReady': [523, 784, 1046, 1568].forEach((f, i) => T(f, { type: 'triangle', dur: 0.4, vol: 0.08, delay: i * 0.07 })); T(2093, { dur: 0.6, vol: 0.05, delay: 0.3 }); break;
      case 'ultCharge':
        T(110, { type: 'sawtooth', f2: 880, dur: 1.0, vol: 0.07, attack: 0.3 }); T(165, { type: 'sawtooth', f2: 1320, dur: 1.0, vol: 0.04, attack: 0.3 });
        N({ type: 'bandpass', f: 300, f2: 5000, dur: 1.0, vol: 0.15, q: 2, attack: 0.3 });
        break;
      case 'sunHum': T(55, { type: 'sawtooth', f2: 110, dur: 1.0, vol: 0.18, attack: 0.3 }); T(82, { type: 'square', f2: 165, dur: 1.0, vol: 0.05, attack: 0.3 }); N({ f: 200, f2: 2400, dur: 1.0, vol: 0.3, attack: 0.4 }); break;
      case 'supernova':
        N({ f: 3000, f2: 50, dur: 2.6, vol: 0.95 }); T(60, { f2: 20, dur: 2.4, vol: 0.7 }); T(90, { type: 'sawtooth', f2: 30, dur: 1.8, vol: 0.15 });
        N({ type: 'highpass', f: 3000, dur: 1.2, vol: 0.2, delay: 0.1 });
        break;
      case 'earthbreak':
        N({ f: 500, f2: 40, dur: 2.2, vol: 0.95 }); T(48, { f2: 18, dur: 2.0, vol: 0.75 }); T(72, { type: 'square', f2: 25, dur: 1.2, vol: 0.12 });
        for (let i = 0; i < 6; i++) N({ f: 900, f2: 200, dur: 0.25, vol: 0.25, delay: 0.1 + i * 0.07 });
        break;
      case 'tick': T(3200, { type: 'square', dur: 0.02, vol: 0.1 }); T(1600, { type: 'square', dur: 0.03, vol: 0.06, delay: 0.015 }); break;
      case 'timeStop':
        T(1760, { type: 'triangle', f2: 220, dur: 0.9, vol: 0.1 }); T(2640, { type: 'sine', dur: 1.4, vol: 0.06 }); T(3520, { type: 'sine', dur: 1.6, vol: 0.04, delay: 0.05 });
        N({ type: 'bandpass', f: 6000, f2: 300, dur: 0.7, vol: 0.2, q: 1.5 });
        break;
      case 'timeResume':
        T(220, { type: 'triangle', f2: 1760, dur: 0.35, vol: 0.12 }); N({ type: 'bandpass', f: 300, f2: 6000, dur: 0.35, vol: 0.3, q: 1.2 });
        N({ f: 1200, f2: 80, dur: 0.9, vol: 0.5, delay: 0.3 });
        break;
      case 'prismRise': [660, 990, 1320, 1980].forEach((f, i) => T(f, { type: 'triangle', f2: f * 1.5, dur: 0.9, vol: 0.05, delay: i * 0.06, attack: 0.2 })); break;
      case 'prismFire':
        T(2200, { type: 'sawtooth', f2: 400, dur: 0.6, vol: 0.12 }); T(3300, { type: 'triangle', f2: 1100, dur: 0.8, vol: 0.08 });
        N({ type: 'highpass', f: 2500, dur: 0.7, vol: 0.3 }); N({ f: 600, f2: 60, dur: 1.2, vol: 0.4, delay: 0.05 });
        break;
      // Quadbrute's Skyhook, wrestling-show style: a brass entrance fanfare on the catch (with the
      // crowd starting to rise), then on the slam a big brass hit, the ring bell and the crowd going off
      case 'skyFanfare': {
        const B = this.brass.bind(this);
        const C4 = 261.6, F4 = 349.2, G4 = 392, A4 = 440, C5 = 523.3;
        [[C4, 0.09, 0], [C4, 0.09, 0.13], [F4, 0.34, 0.26], [A4, 0.1, 0.68], [G4, 0.1, 0.81], [C5, 0.75, 0.95]]
          .forEach(([f, d, at]) => B(f, { dur: d, vol: 0.09, delay: at }));
        B(F4, { dur: 0.75, vol: 0.05, delay: 0.95 }); B(A4, { dur: 0.75, vol: 0.05, delay: 0.95 });
        T(70, { f2: 52, dur: 0.45, vol: 0.3 }); T(70, { f2: 52, dur: 0.6, vol: 0.32, delay: 0.95 }); // (timpani)
        N({ type: 'bandpass', f: 900, q: 0.6, dur: 2.2, vol: 0.14, attack: 1.0 }); // (the crowd, rising)
        break;
      }
      case 'skySlam': {
        const B = this.brass.bind(this);
        // (the brass hit only goes with the generated fanfare: over a custom track it would clash)
        if (!custom.skyFanfare) [174.6, 261.6, 349.2, 440, 523.3].forEach((f) => B(f, { dur: 0.85, vol: 0.06, bright: 4200 }));
        for (let i = 0; i < 3; i++) { // (the ring bell: ding ding ding)
          const at = 0.12 + i * 0.16;
          T(1180, { dur: 1.1, vol: 0.07, delay: at }); T(2950, { dur: 0.7, vol: 0.035, delay: at }); T(3930, { type: 'triangle', dur: 0.4, vol: 0.025, delay: at });
        }
        N({ type: 'bandpass', f: 1100, q: 0.5, dur: 2.8, vol: 0.32, attack: 0.06 }); // (the crowd pops)
        N({ type: 'highpass', f: 3000, dur: 1.6, vol: 0.07, delay: 0.1 });
        for (let i = 0; i < 4; i++) T(1400 + Math.random() * 600, { f2: 2300 + Math.random() * 500, dur: 0.35, vol: 0.025, delay: 0.25 + Math.random() * 1.2 }); // (whistles)
        break;
      }
      // Shardjaw's Spire Launch: the street splitting and the spike screaming up out of it; at the
      // top a glassy chord swelling over a drone as the ring of shards closes in; on the landing a
      // shattering boom and a cascade of falling glass
      case 'spireRise':
        N({ f: 280, dur: 0.6, vol: 0.6 }); T(62, { f2: 28, dur: 0.55, vol: 0.45 });
        T(320, { type: 'triangle', f2: 2600, dur: 0.42, vol: 0.09 }); T(480, { type: 'sawtooth', f2: 3800, dur: 0.38, vol: 0.025 });
        N({ type: 'bandpass', f: 900, f2: 5200, dur: 0.4, vol: 0.22, q: 2 });
        N({ type: 'highpass', f: 3600, dur: 0.3, vol: 0.18, delay: 0.08 });
        break;
      case 'spireRing': {
        const E5 = 659.3, G5 = 784, B5 = 987.8, E6 = 1318.5, G6 = 1568;
        [E5, G5, B5, E6, G6].forEach((f, i) => { T(f, { type: 'triangle', dur: 1.8, vol: 0.05, delay: i * 0.06, attack: 0.04 }); T(f * 2.01, { dur: 1.2, vol: 0.015, delay: i * 0.06 }); });
        T(82.4, { type: 'sawtooth', f2: 77.8, dur: 2.0, vol: 0.09, attack: 0.25 }); T(123.5, { type: 'square', dur: 1.8, vol: 0.025, attack: 0.3 }); // (the drone)
        T(70, { f2: 50, dur: 0.5, vol: 0.32 }); // (timpani)
        N({ type: 'bandpass', f: 2500, f2: 7000, dur: 1.4, vol: 0.12, q: 3, attack: 0.9 }); // (the shards closing in)
        break;
      }
      case 'spireSlam':
        N({ f: 900, f2: 60, dur: 1.2, vol: 0.7 }); T(68, { f2: 22, dur: 1.0, vol: 0.55 });
        N({ type: 'highpass', f: 2800, dur: 0.9, vol: 0.32 });
        for (let i = 0; i < 10; i++) T(2200 + Math.random() * 2600, { type: 'triangle', f2: 1400 + Math.random() * 800, dur: 0.2, vol: 0.035, delay: 0.04 + i * 0.05 + Math.random() * 0.03 });
        [329.6, 493.9, 659.3, 784].forEach((f) => T(f, { type: 'triangle', dur: 1.5, vol: 0.045, delay: 0.12 }));
        break;
      // Velocirazor's Cyclone Lift. The cutscene's (each player plays his own): on the catch, the
      // wind howling up into a whistle over whooshes that come faster and faster (him going round)
      // with a synth arpeggio climbing on each; on the fling, a whoosh straight up, a thunderclap,
      // a bright synth stab and a zing rising out of hearing
      case 'cycloneRise': {
        N({ type: 'bandpass', f: 220, f2: 2400, q: 3, dur: 2.3, vol: 0.28, attack: 0.5 });
        N({ type: 'bandpass', f: 600, f2: 4200, q: 9, dur: 2.1, vol: 0.12, attack: 1.0, delay: 0.2 });
        T(160, { f2: 1250, dur: 2.2, vol: 0.045, attack: 0.9 });
        T(90, { f2: 50, dur: 0.45, vol: 0.28 }); // (the catch: a low thump)
        const at = [0, 0.4, 0.74, 1.02, 1.26, 1.46, 1.63, 1.77, 1.89, 1.99, 2.08];
        const notes = [220, 261.6, 329.6, 392, 440, 523.3, 659.3, 784, 880, 1046.5, 1318.5];
        at.forEach((d, i) => {
          N({ type: 'bandpass', f: 500 + i * 120, f2: 2600 + i * 200, q: 1.4, dur: 0.16, vol: 0.08 + i * 0.012, delay: d });
          T(notes[i], { type: 'sawtooth', dur: 0.13, vol: 0.022 + i * 0.002, delay: d + 0.02 });
          T(notes[i] * 2, { type: 'triangle', dur: 0.1, vol: 0.02, delay: d + 0.02 });
        });
        break;
      }
      case 'cycloneFling': {
        N({ type: 'bandpass', f: 200, f2: 6000, q: 1.5, dur: 0.6, vol: 0.5 });
        N({ type: 'highpass', f: 2500, dur: 0.15, vol: 0.35, delay: 0.04 }); // (the thunderclap's crack...)
        N({ f: 700, f2: 60, dur: 1.7, vol: 0.6, delay: 0.06 });          // (...and its rumble)
        T(82, { f2: 30, dur: 0.9, vol: 0.42 });
        T(420, { type: 'sawtooth', f2: 3400, dur: 0.55, vol: 0.05 }); T(840, { f2: 5200, dur: 0.75, vol: 0.05 });
        const B = this.brass.bind(this);
        [440, 554.4, 659.3, 880].forEach((f) => B(f, { dur: 0.6, vol: 0.045, delay: 0.07, bright: 5200 }));
        [1760, 2217.5, 2637, 3520].forEach((f, i) => T(f, { type: 'triangle', dur: 0.3, vol: 0.03, delay: 0.18 + i * 0.06 }));
        N({ type: 'bandpass', f: 1600, f2: 380, q: 2, dur: 1.6, vol: 0.15, delay: 0.25 }); // (the wind dying away)
        break;
      }
      // ...and everyone's (the world hears them, the cutscene's sounds are the players' own)
      case 'cyclone': N({ type: 'bandpass', f: 300, f2: 1900, q: 2, dur: 0.9, vol: 0.3, attack: 0.15 }); N({ type: 'bandpass', f: 400, f2: 2600, dur: 0.32, vol: 0.2, q: 1.2 }); break;
      case 'cycloneLaunch': N({ type: 'bandpass', f: 250, f2: 5000, q: 1.3, dur: 0.5, vol: 0.35 }); N({ f: 500, f2: 60, dur: 0.9, vol: 0.4, delay: 0.04 }); T(70, { f2: 30, dur: 0.6, vol: 0.3 }); break;
      // Cinderskull's Hellfire Tackle blast: plain effects, no music
      case 'hellfire': N({ f: 1000, f2: 45, dur: 1.4, vol: 0.85 }); T(60, { f2: 20, dur: 1.2, vol: 0.6 }); for (let i = 0; i < 5; i++) N({ type: 'highpass', f: 2200 + Math.random() * 2000, dur: 0.12, vol: 0.1, delay: 0.25 + i * 0.12 }); break;
      case 'bossRoar': T(55, { type: 'sawtooth', f2: 40, dur: 1.4, vol: 0.18, attack: 0.1 }); T(110, { type: 'square', f2: 70, dur: 1.2, vol: 0.06 }); N({ f: 300, f2: 120, dur: 1.4, vol: 0.4, attack: 0.1 }); [392, 523, 659].forEach((f, i) => T(f, { type: 'triangle', dur: 0.35, vol: 0.08, delay: 0.2 + i * 0.1 })); break;
    }
  },
};
