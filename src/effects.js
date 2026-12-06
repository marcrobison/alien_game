import * as THREE from 'three';
import { G } from './state.js';
import { rand, canvasTex, V3, clamp } from './util.js';

// ---------------- Particles (GPU points, CPU sim) ----------------
// Big particles (smoke, flame, steam, dust) use rotating billowy noise puffs from a
// 2x2 atlas; small ones (sparks, embers) stay crisp round dots.
const PVERT = `
attribute float psize; attribute float palpha; attribute vec3 pcolor; attribute float pseed;
varying float vA; varying vec3 vC; varying float vSeed; varying float vSize;
uniform float uScale;
void main(){
  vA = palpha; vC = pcolor; vSeed = pseed; vSize = psize;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = psize * uScale / max(-mv.z, 0.1);
  gl_Position = projectionMatrix * mv;
}`;
const PFRAG = `
uniform sampler2D uPuff; uniform float uTime; uniform float uAdd;
varying float vA; varying vec3 vC; varying float vSeed; varying float vSize;
void main(){
  vec2 p = gl_PointCoord - 0.5;
  float ang = vSeed * 6.2831 + uTime * (vSeed - 0.5) * 1.4;
  float c = cos(ang), s = sin(ang);
  p = mat2(c, -s, s, c) * p;
  float r = length(p);
  if (r > 0.5) discard;
  float idx = floor(vSeed * 3.999);
  vec2 cell = vec2(mod(idx, 2.0), floor(idx / 2.0));
  vec4 t = texture2D(uPuff, (clamp(p, -0.49, 0.49) + 0.5) * 0.5 + cell * 0.5);
  float dotA = smoothstep(0.5, 0.0, r);
  float k = smoothstep(0.12, 0.45, vSize);
  float a = mix(dotA, t.a, k);
  // normal-blended smoke gets self-shadowing from the puff's baked shading
  vec3 col = vC * mix(vec3(1.0), mix(t.rgb, vec3(1.0), uAdd), k);
  gl_FragColor = vec4(col, a * vA);
}`;
let _puff = null;
function puffAtlas() {
  if (_puff) return _puff;
  const S = 256, H = S / 2;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  const img = g.createImageData(S, S);
  // value-noise billows, lit from the top-left so smoke reads as a volume
  const grid = (n, seed) => { const a = new Float32Array((n + 1) * (n + 1)); let x = seed * 9301 + 49297; for (let i = 0; i < a.length; i++) { x = (x * 9301 + 49297) % 233280; a[i] = x / 233280; } return a; };
  const nz = (gr, n, u, v) => { const x = u * n, y = v * n, xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi; const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf); const at = (i, j) => gr[Math.min(j, n) * (n + 1) + Math.min(i, n)]; return (at(xi, yi) * (1 - sx) + at(xi + 1, yi) * sx) * (1 - sy) + (at(xi, yi + 1) * (1 - sx) + at(xi + 1, yi + 1) * sx) * sy; };
  for (let q = 0; q < 4; q++) {
    const grs = [grid(4, q * 7 + 1), grid(8, q * 7 + 2), grid(16, q * 7 + 3), grid(32, q * 7 + 4)];
    const ox = (q % 2) * H, oy = Math.floor(q / 2) * H;
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
      const u = x / H, v = y / H;
      let n = 0, amp = 0.5;
      for (let o = 0; o < 4; o++) { n += Math.abs(nz(grs[o], 4 << o, u, v) * 2 - 1) * amp; amp *= 0.5; }
      n = 1 - n; // billowy
      const dx = u - 0.5, dy = v - 0.5, r = Math.sqrt(dx * dx + dy * dy) * 2;
      const fall = Math.max(0, 1 - r * r) ** 1.4;
      const a = Math.max(0, Math.min(1, (n * 1.35 - 0.38) * fall * 1.6));
      const light = Math.max(0.35, Math.min(1, 0.75 - dx * 0.6 - dy * 0.6 + (n - 0.5) * 0.5));
      const k = ((oy + y) * S + ox + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = light * 255;
      img.data[k + 3] = a * 255;
    }
  }
  g.putImageData(img, 0, 0);
  _puff = new THREE.CanvasTexture(c);
  _puff.colorSpace = THREE.NoColorSpace;
  return _puff;
}

class Particles {
  constructor(max, blending) {
    this.max = max; this.n = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.seed = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.s0 = new Float32Array(max);
    this.s1 = new Float32Array(max);
    this.a0 = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    this.aAlpha = new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos);
    geo.setAttribute('pcolor', this.aCol);
    geo.setAttribute('psize', this.aSize);
    geo.setAttribute('palpha', this.aAlpha);
    this.aSeed = new THREE.BufferAttribute(this.seed, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('pseed', this.aSeed);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: PVERT, fragmentShader: PFRAG,
      uniforms: { uScale: { value: innerHeight * 0.9 }, uPuff: { value: puffAtlas() }, uTime: { value: 0 }, uAdd: { value: blending === THREE.AdditiveBlending ? 1 : 0 } },
      transparent: true, depthWrite: false, blending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.geo = geo;
  }
  spawn(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, grav, drag) {
    let i = this.n;
    if (i >= this.max) i = (Math.random() * this.max) | 0; else this.n++;
    const i3 = i * 3;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b;
    this.life[i] = life; this.maxLife[i] = life;
    this.s0[i] = s0; this.s1[i] = s1; this.a0[i] = a;
    this.grav[i] = grav; this.drag[i] = drag;
    this.size[i] = s0; this.alpha[i] = a;
    this.seed[i] = Math.random();
  }
  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const j = --this.n;
        if (i !== j) this.copy(j, i);
        continue;
      }
      const i3 = i * 3;
      const dr = Math.exp(-this.drag[i] * dt);
      this.vel[i3] *= dr; this.vel[i3 + 1] = this.vel[i3 + 1] * dr + this.grav[i] * dt; this.vel[i3 + 2] *= dr;
      this.pos[i3] += this.vel[i3] * dt; this.pos[i3 + 1] += this.vel[i3 + 1] * dt; this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      const t = 1 - this.life[i] / this.maxLife[i];
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      this.alpha[i] = this.a0[i] * (t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85);
      i++;
    }
    this.geo.setDrawRange(0, this.n);
    this.mat.uniforms.uTime.value += dt;
    for (const a of [this.aPos, this.aCol, this.aSize, this.aAlpha, this.aSeed]) a.needsUpdate = true;
  }
  copy(from, to) {
    const f3 = from * 3, t3 = to * 3;
    for (let k = 0; k < 3; k++) {
      this.pos[t3 + k] = this.pos[f3 + k]; this.vel[t3 + k] = this.vel[f3 + k]; this.col[t3 + k] = this.col[f3 + k];
    }
    this.life[to] = this.life[from]; this.maxLife[to] = this.maxLife[from];
    this.s0[to] = this.s0[from]; this.s1[to] = this.s1[from]; this.a0[to] = this.a0[from];
    this.grav[to] = this.grav[from]; this.drag[to] = this.drag[from];
    this.size[to] = this.size[from]; this.alpha[to] = this.alpha[from];
    this.seed[to] = this.seed[from];
  }
}

// ---------------- Decal textures ----------------
function radial(stops, size = 128, extra) {
  return canvasTex(size, size, (g, w, h) => {
    const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    for (const [o, c] of stops) gr.addColorStop(o, c);
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    if (extra) extra(g, w, h);
  });
}
function makeDecalTextures() {
  const T = {};
  T.scorch = radial([[0, 'rgba(12,6,3,0.92)'], [0.55, 'rgba(25,12,6,0.6)'], [1, 'rgba(25,12,6,0)']], 128, (g, w) => {
    for (let i = 0; i < 40; i++) { g.fillStyle = 'rgba(0,0,0,0.25)'; const a = Math.random() * 6.28, r = Math.random() * w * 0.4; g.beginPath(); g.arc(w / 2 + Math.cos(a) * r, w / 2 + Math.sin(a) * r, 3 + Math.random() * 8, 0, 6.28); g.fill(); }
  });
  T.glow = radial([[0, 'rgba(255,170,60,1)'], [0.4, 'rgba(255,90,20,0.6)'], [1, 'rgba(255,60,0,0)']]);
  T.crater = canvasTex(256, 256, (g, w) => {
    const c = w / 2;
    let gr = g.createRadialGradient(c, c, 0, c, c, c);
    gr.addColorStop(0, 'rgba(10,9,8,0.95)'); gr.addColorStop(0.55, 'rgba(30,28,25,0.85)'); gr.addColorStop(0.7, 'rgba(70,65,60,0.7)'); gr.addColorStop(1, 'rgba(60,55,50,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, w);
    g.strokeStyle = 'rgba(0,0,0,0.85)';
    for (let i = 0; i < 14; i++) {
      let a = Math.random() * 6.28, r = w * 0.18; g.lineWidth = 2 + Math.random() * 3;
      g.beginPath(); g.moveTo(c + Math.cos(a) * r, c + Math.sin(a) * r);
      for (let k = 0; k < 5; k++) { r += w * 0.06; a += rand(-0.25, 0.25); g.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r); }
      g.stroke();
    }
  });
  T.puddle = canvasTex(128, 128, (g, w) => {
    g.fillStyle = 'rgba(90,150,220,0.55)';
    for (let i = 0; i < 9; i++) { g.beginPath(); g.arc(w / 2 + rand(-20, 20), w / 2 + rand(-20, 20), rand(18, 34), 0, 6.28); g.fill(); }
    g.fillStyle = 'rgba(220,240,255,0.25)';
    g.beginPath(); g.ellipse(w / 2 - 10, w / 2 - 10, 18, 6, 0.6, 0, 6.28); g.fill();
  });
  T.oil = canvasTex(128, 128, (g, w) => {
    g.fillStyle = 'rgba(6,6,10,0.92)';
    for (let i = 0; i < 9; i++) { g.beginPath(); g.arc(w / 2 + rand(-18, 18), w / 2 + rand(-18, 18), rand(18, 34), 0, 6.28); g.fill(); }
    const cols = ['rgba(180,60,255,0.25)', 'rgba(40,200,255,0.25)', 'rgba(255,220,60,0.2)'];
    cols.forEach((c, i) => { g.strokeStyle = c; g.lineWidth = 4; g.beginPath(); g.ellipse(w / 2, w / 2, 26 - i * 6, 18 - i * 4, i, 0, 6.28); g.stroke(); });
  });
  T.skid = canvasTex(64, 256, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.25, 'rgba(10,10,14,0.85)'); gr.addColorStop(1, 'rgba(10,10,14,0.85)');
    g.fillStyle = gr; g.fillRect(8, 0, 18, h); g.fillRect(38, 0, 18, h);
  });
  T.metal = radial([[0, 'rgba(255,200,120,1)'], [0.35, 'rgba(200,120,60,0.95)'], [0.7, 'rgba(110,110,115,0.9)'], [1, 'rgba(90,90,95,0)']]);
  T.ash = radial([[0, 'rgba(40,40,40,0.8)'], [1, 'rgba(40,40,40,0)']]);
  T.footprint = radial([[0, 'rgba(30,45,20,0.6)'], [1, 'rgba(30,45,20,0)']], 64);
  return T;
}

// ---------------- Ribbon trail ----------------
export class Ribbon {
  constructor(color, n = 28, width = 0.5) {
    this.n = n; this.width = width; this.color = new THREE.Color(color);
    this.pts = []; this.alive = 0;
    const geo = new THREE.BufferGeometry();
    this.posArr = new Float32Array(n * 2 * 3);
    this.colArr = new Float32Array(n * 2 * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colArr, 3).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let i = 0; i < n - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.mesh.frustumCulled = false;
    this.geo = geo;
    G.scene.add(this.mesh);
  }
  // p: centre point, up: vector for ribbon width direction, intensity 0..1
  push(p, up, intensity) {
    this.pts.unshift({ p: p.clone(), up: up.clone(), i: intensity });
    if (this.pts.length > this.n) this.pts.pop();
  }
  fade(dt) { for (const q of this.pts) q.i *= Math.exp(-dt * 6); }
  update() {
    const P = this.posArr, C = this.colArr;
    for (let k = 0; k < this.n; k++) {
      const q = this.pts[Math.min(k, this.pts.length - 1)];
      const o = k * 6;
      if (!q) { P.fill(0); C.fill(0); break; }
      const w = this.width * (1 - k / this.n);
      P[o] = q.p.x + q.up.x * w; P[o + 1] = q.p.y + q.up.y * w; P[o + 2] = q.p.z + q.up.z * w;
      P[o + 3] = q.p.x - q.up.x * w; P[o + 4] = q.p.y - q.up.y * w; P[o + 5] = q.p.z - q.up.z * w;
      const f = q.i * Math.pow(1 - k / this.n, 1.3) * (k >= this.pts.length ? 0 : 1);
      C[o] = this.color.r * f; C[o + 1] = this.color.g * f; C[o + 2] = this.color.b * f;
      C[o + 3] = C[o]; C[o + 4] = C[o + 1]; C[o + 5] = C[o + 2];
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }
  clear() { this.pts.length = 0; this.update(); }
}

// ---------------- Effects manager ----------------
const _c = new THREE.Color();
export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.add = new Particles(5000, THREE.AdditiveBlending);
    this.norm = new Particles(3500, THREE.NormalBlending);
    scene.add(this.norm.points, this.add.points);

    this.decalTex = makeDecalTextures();
    this.decals = [];
    this.decalGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.decalLayer = 0;

    this.rings = [];
    this.ringGeo = new THREE.RingGeometry(0.86, 1, 64).rotateX(-Math.PI / 2);
    this.vRingGeo = new THREE.TorusGeometry(1, 0.06, 6, 48);
    this.beams = [];
    this.beamGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2);
    this.bursts = [];
    this.burstGeo = new THREE.SphereGeometry(1, 24, 16);

    this.lights = [];
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 20, 2);
      l.userData = { life: 0, max: 1, peak: 0 };
      scene.add(l); this.lights.push(l);
    }
  }

  // Generic emitter
  emit(sys, pos, o = {}) {
    const S = o.add === false ? this.norm : (sys === 'norm' ? this.norm : this.add);
    const count = o.count ?? 10;
    _c.set(o.color ?? 0xffffff);
    const mult = o.intensity ?? 1;
    for (let i = 0; i < count; i++) {
      const sp = o.spread ?? 3;
      let vx = (Math.random() * 2 - 1) * sp, vy = (Math.random() * 2 - 1) * sp, vz = (Math.random() * 2 - 1) * sp;
      if (o.vel) { vx += o.vel.x; vy += o.vel.y; vz += o.vel.z; }
      if (o.up) vy += o.up * Math.random();
      const j = o.jitter ?? 0;
      const life = rand(o.life?.[0] ?? 0.4, o.life?.[1] ?? 0.9);
      const s = rand(o.size?.[0] ?? 0.3, o.size?.[1] ?? 0.6);
      const cv = o.colorVar ?? 0;
      const k = mult * (1 - Math.random() * cv);
      S.spawn(pos.x + rand(-j, j), pos.y + rand(-j, j) * (o.flatJitter ? 0.2 : 1), pos.z + rand(-j, j),
        vx, vy, vz, life, s, s * (o.grow ?? 1.5), _c.r * k, _c.g * k, _c.b * k, o.alpha ?? 1, o.grav ?? 0, o.drag ?? 1.5);
    }
  }
  sparks(pos, color = 0xffb040, count = 14, speed = 8) {
    this.emit('add', pos, { count, color, spread: speed, life: [0.2, 0.5], size: [0.08, 0.16], grow: 0.4, grav: -14, drag: 1, intensity: 3 });
  }
  smoke(pos, count = 6, color = 0x3a3634, size = 1.2) {
    this.emit('norm', pos, { add: false, count, color, spread: 1, up: 2.5, life: [1, 2], size: [size * 0.6, size], grow: 2.2, alpha: 0.55, grav: 1.2, drag: 1.2, jitter: 0.4 });
  }
  fire(pos, scale = 1, count = 2) {
    this.emit('add', pos, { count, color: 0xff7a20, spread: 0.5 * scale, up: 3 * scale, vel: { x: 0, y: 1.5 * scale, z: 0 }, life: [0.3, 0.7], size: [0.4 * scale, 0.8 * scale], grow: 0.3, intensity: 2.2, colorVar: 0.4, jitter: 0.3 * scale, drag: 1 });
    if (Math.random() < 0.5) this.emit('add', pos, { count: 1, color: 0xffe080, spread: 0.3, up: 2 * scale, life: [0.2, 0.4], size: [0.3 * scale, 0.5 * scale], grow: 0.2, intensity: 2.5, jitter: 0.15 });
  }
  water(pos, count = 8, vel = null, spread = 3) {
    this.emit('norm', pos, { add: false, count, color: 0x9cc8ff, spread, vel, life: [0.4, 0.9], size: [0.12, 0.3], grow: 1.2, grav: -14, drag: 0.6, alpha: 0.85 });
  }
  steam(pos, count = 4) {
    this.emit('norm', pos, { add: false, count, color: 0xe8eef2, spread: 1.2, up: 3, life: [0.6, 1.2], size: [0.4, 0.8], grow: 2.6, alpha: 0.45, grav: 2, drag: 1.5, jitter: 0.3 });
  }
  dust(pos, count = 10, radius = 1, color = 0x8a7f70) {
    this.emit('norm', pos, { add: false, count, color, spread: 4 * radius, up: 2, life: [0.6, 1.4], size: [0.6 * radius, 1.2 * radius], grow: 2.2, alpha: 0.5, grav: 0.5, drag: 2.5, jitter: radius * 0.5, flatJitter: true });
  }
  debris(pos, color = 0x2a2c33, count = 10, speed = 9) {
    this.emit('norm', pos, { add: false, count, color, spread: speed, up: 6, life: [0.6, 1.2], size: [0.15, 0.35], grow: 1, grav: -22, drag: 0.4, alpha: 1 });
  }
  explosion(pos, scale = 1) {
    this.emit('add', pos, { count: Math.floor(30 * scale), color: 0xff8a30, spread: 9 * scale, life: [0.3, 0.7], size: [0.8 * scale, 1.6 * scale], grow: 1.8, intensity: 2.5, colorVar: 0.5, drag: 3 });
    this.emit('add', pos, { count: Math.floor(12 * scale), color: 0xfff0b0, spread: 5 * scale, life: [0.15, 0.3], size: [1 * scale, 2 * scale], grow: 1.5, intensity: 3, drag: 3 });
    this.smoke(pos, Math.floor(10 * scale), 0x2a2624, 2 * scale);
    this.sparks(pos, 0xffc060, Math.floor(20 * scale), 14 * scale);
    this.light(pos, 0xff8a30, 30 * scale, 18 * scale, 0.35);
    this.burst(pos, 0xffa040, 0.5, 3.2 * scale, 0.25, 0.7);
  }

  decal(type, x, z, size = 2, life = 20, rot = Math.random() * 6.28, stretch = 1, opts = {}) {
    let d;
    if (this.decals.length >= 140) { d = this.decals.shift(); }
    else {
      const m = new THREE.Mesh(this.decalGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      m.renderOrder = 1;
      this.scene.add(m);
      d = { mesh: m };
    }
    const m = d.mesh;
    m.material.map = this.decalTex[type];
    m.material.blending = (type === 'glow') ? THREE.AdditiveBlending : THREE.NormalBlending;
    m.material.color.setScalar(type === 'glow' ? 1.6 : 1);
    m.material.needsUpdate = true;
    this.decalLayer = (this.decalLayer + 1) % 40;
    m.position.set(x, (opts.y ?? 0) + 0.07 + this.decalLayer * 0.0015, z);
    m.rotation.y = rot;
    m.scale.set(size, 1, size * stretch);
    m.visible = true;
    d.life = life; d.max = life; d.alpha = opts.alpha ?? 1; d.grow = opts.grow ?? 0; d.size = size; d.stretch = stretch; d.type = type;
    m.material.opacity = d.alpha;
    this.decals.push(d);
    return d;
  }

  ring(pos, color, r0, r1, dur, o = {}) {
    let r = this.rings.find((q) => q.life <= 0);
    if (!r) {
      const m = new THREE.Mesh(o.vertical ? this.vRingGeo : this.ringGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      this.scene.add(m);
      r = { mesh: m, vertical: !!o.vertical };
      this.rings.push(r);
    }
    if (r.vertical !== !!o.vertical) { r.mesh.geometry = o.vertical ? this.vRingGeo : this.ringGeo; r.vertical = !!o.vertical; }
    const m = r.mesh;
    m.material.color.set(color).multiplyScalar(o.intensity ?? 2);
    m.material.blending = o.normal ? THREE.NormalBlending : THREE.AdditiveBlending;
    m.position.copy(pos);
    m.rotation.set(0, 0, 0);
    if (o.lookAt) m.lookAt(o.lookAt);
    m.visible = true;
    Object.assign(r, { life: dur, max: dur, r0, r1, alpha: o.alpha ?? 1 });
    m.scale.setScalar(r0);
    return r;
  }

  beam(a, b, color, width = 0.15, dur = 0.15, intensity = 3) {
    let bm = this.beams.find((q) => q.life <= 0);
    if (!bm) {
      const m = new THREE.Mesh(this.beamGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      this.scene.add(m);
      bm = { mesh: m };
      this.beams.push(bm);
    }
    const m = bm.mesh;
    m.material.color.set(color).multiplyScalar(intensity);
    m.position.copy(a);
    m.lookAt(b);
    const len = a.distanceTo(b);
    m.scale.set(width, width, len);
    m.visible = true;
    Object.assign(bm, { life: dur, max: dur, w: width });
    return bm;
  }

  burst(pos, color, r0, r1, dur, alpha = 0.8, follow = null) {
    let b = this.bursts.find((q) => q.life <= 0);
    if (!b) {
      const m = new THREE.Mesh(this.burstGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      this.scene.add(m);
      b = { mesh: m };
      this.bursts.push(b);
    }
    b.mesh.material.color.set(color).multiplyScalar(2);
    b.mesh.position.copy(pos);
    b.mesh.visible = true;
    Object.assign(b, { life: dur, max: dur, r0, r1, alpha, follow });
    b.mesh.scale.setScalar(r0);
    return b;
  }

  light(pos, color, intensity, distance, dur) {
    let l = this.lights.reduce((a, b) => (a.userData.life < b.userData.life ? a : b));
    l.position.copy(pos);
    l.color.set(color);
    l.distance = distance;
    l.userData.life = dur; l.userData.max = dur; l.userData.peak = intensity;
    l.intensity = intensity;
  }

  shake(a) { G.shake = Math.min(G.shake + a, 1.6); }

  update(dt) {
    this.add.update(dt);
    this.norm.update(dt);
    for (const d of this.decals) {
      if (!d.mesh.visible) continue;
      d.life -= dt;
      if (d.grow) { d.size += d.grow * dt; d.mesh.scale.set(d.size, 1, d.size * d.stretch); }
      const f = d.life < 3 ? Math.max(d.life / 3, 0) : 1;
      d.mesh.material.opacity = d.alpha * f;
      if (d.life <= 0) d.mesh.visible = false;
    }
    for (const r of this.rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      const t = 1 - Math.max(r.life, 0) / r.max;
      r.mesh.scale.setScalar(r.r0 + (r.r1 - r.r0) * (1 - Math.pow(1 - t, 2)));
      r.mesh.material.opacity = r.alpha * (1 - t);
      if (r.life <= 0) r.mesh.visible = false;
    }
    for (const b of this.beams) {
      if (b.life <= 0) continue;
      b.life -= dt;
      const t = Math.max(b.life, 0) / b.max;
      b.mesh.material.opacity = t;
      b.mesh.scale.x = b.mesh.scale.y = b.w * (0.4 + 0.6 * t);
      if (b.life <= 0) b.mesh.visible = false;
    }
    for (const b of this.bursts) {
      if (b.life <= 0) continue;
      b.life -= dt;
      const t = 1 - Math.max(b.life, 0) / b.max;
      if (b.follow) b.mesh.position.copy(b.follow());
      b.mesh.scale.setScalar(b.r0 + (b.r1 - b.r0) * (1 - Math.pow(1 - t, 3)));
      b.mesh.material.opacity = b.alpha * (1 - t * t);
      if (b.life <= 0) b.mesh.visible = false;
    }
    for (const l of this.lights) {
      const u = l.userData;
      if (u.life > 0) { u.life -= dt; l.intensity = u.peak * clamp(u.life / u.max, 0, 1); }
      else l.intensity = 0;
    }
  }
}
