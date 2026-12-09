import * as THREE from 'three';
import { G } from './state.js';
import { V3, clamp, lerp } from './util.js';

// Velocirazor's Cyclone Lift: tuning, where the funnel holds what it lifts, and the funnel itself.
// (The move is Player.startCyclone; this is what's shared by everyone who sees it.)
//   reach: how far off (m) the crosshair's target can be; near: the nearest one, if not
//   dash: seconds blurring over to it; lift: seconds spinning it up the funnel (game time)
//   height: how high its feet go (m); turns: how many times it spins on the way
//   vy: the fling's launch speed (about 16 m more up, ~2 s in the air: time for a Skyhook)
//   dmg: on the catch (never the last of a robot's health); perM/max: the fall, per metre past
//   3 m (players: Player.throwUp; robots: robotPerM/robotMax); fade: seconds the funnel takes
//   to lift off and blow away after the fling
//   charge: seconds of hold-RMB spinning up before the tornado catches; radius: how far from its
//   foot it reaches (m)
export const CYC = {
  charge: 1, radius: 10, lift: 0.85, height: 3.5, turns: 3, vy: 31,
  dmg: 12, perM: 3, max: 60, robotPerM: 4, robotMax: 90, fade: 0.9,
};

const ss = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const TAU = Math.PI * 2;

// Where the funnel has what it lifts, k (0..1) of the way up: swept in from where it stood (from)
// to the middle over c (the funnel's foot), rising to CYC.height, spinning faster and faster and
// tipped over a little, wobbling. Fills out (cycSlot()): p its feet, spin (added to its yaw),
// pitch, roll.
export const cycSlot = () => ({ p: new V3(), spin: 0, pitch: 0, roll: 0 });
export function cycHoldAt(c, from, k, out, o) {
  const sw = ss(0, 0.3, k), spin = CYC.turns * TAU * k * k, wob = 0.35 * k;
  // (o: where round the middle it rides, so a crowd doesn't pile into one spot)
  out.p.set(lerp(from.x, c.x, sw) + Math.cos(spin * 0.6) * wob + (o ? o.x * sw : 0), c.y + CYC.height * ss(0, 1, k), lerp(from.z, c.z, sw) + Math.sin(spin * 0.6) * wob + (o ? o.z * sw : 0));
  out.spin = spin;
  out.pitch = 0.22 * k * Math.sin(spin * 0.45);
  out.roll = 0.45 * k * Math.cos(spin * 0.3);
  return out;
}

// ======================================================================== the funnel
// Three layers of the same lathed cone (narrow at the street, wide at the top), all drawn with
// streaks that spiral up it and slide round as it spins: dust (normal blending, outermost), a
// blue-white glow, and a bright thin core. The upper part snakes about.
const VERT = `
  uniform float uTime, uSway;
  varying vec2 vUv; varying vec3 vN; varying vec3 vW;
  void main() {
    vUv = uv;
    vec3 p = position;
    float s = uv.y * uv.y * uSway;
    p.x += sin(uTime * 1.7 + uv.y * 2.5) * s;
    p.z += cos(uTime * 1.3 + uv.y * 2.1) * s;
    vec4 w = modelMatrix * vec4(p, 1.0);
    vW = w.xyz;
    vN = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;
const FRAG = `
  uniform float uTime, uK, uSpin, uBands, uHard;
  uniform vec3 uColor;
  varying vec2 vUv; varying vec3 vN; varying vec3 vW;
  void main() {
    float u = vUv.x, v = vUv.y;
    float a = u + v * 0.35 - uTime * uSpin;
    float s1 = sin(6.2832 * a * uBands + sin(v * 9.0 + uTime * 3.0) * 1.2);
    float s2 = sin(6.2832 * (a * uBands * 1.8 + v * 1.7) - uTime * 4.0);
    float s3 = sin(6.2832 * (a * 2.0 - v * 0.6) + 2.0);
    float n = 0.5 + 0.25 * s1 + 0.15 * s2 + 0.1 * s3;
    float streak = smoothstep(uHard, 0.97, n);
    float edge = 1.0 - abs(dot(normalize(vN), normalize(cameraPosition - vW)));
    float fade = smoothstep(0.0, 0.12, v) * (1.0 - smoothstep(0.6, 1.0, v));
    float al = streak * fade * mix(0.3, 1.0, edge * edge) * uK;
    gl_FragColor = vec4(uColor, clamp(al, 0.0, 1.0));
  }`;

function funnelGeo() {
  const pts = [];
  for (let i = 0; i <= 24; i++) { const v = i / 24; pts.push(new THREE.Vector2(0.28 + 0.72 * Math.pow(v, 1.6), v)); }
  return new THREE.LatheGeometry(pts, 48);
}
// [color, blending, opacity, spin (turns a second), streak bands, streak hardness, radius]
const LAYERS = [
  [new THREE.Color(0.5, 0.47, 0.42), THREE.NormalBlending, 0.55, 0.55, 3, 0.5, 1.08],
  [new THREE.Color(0.75, 1.05, 1.9), THREE.AdditiveBlending, 0.8, 0.9, 5, 0.55, 0.92],
  [new THREE.Color(1.4, 1.7, 2.4), THREE.AdditiveBlending, 0.7, 1.5, 4, 0.62, 0.45],
];

class Funnels {
  constructor(scene) {
    this.scene = scene;
    this.map = new Map();
    this.geo = funnelGeo();
  }
  get(key) {
    let F = this.map.get(key);
    if (F) return F;
    const group = new THREE.Group();
    F = { group, last: 0, mats: [] };
    for (const [color, blending, op, spin, bands, hard, r] of LAYERS) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uSway: { value: 0.12 }, uK: { value: 0 }, uSpin: { value: spin }, uBands: { value: bands }, uHard: { value: hard }, uColor: { value: color } },
        vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending,
      });
      mat.userData.op = op;
      const m = new THREE.Mesh(this.geo, mat);
      m.scale.set(r, 1, r);
      m.frustumCulled = false;
      m.renderOrder = 7;
      // (not drawn again this frame by whoever owns it: gone, without anyone having to clean up)
      m.onBeforeRender = () => { if (performance.now() - F.last > 150) group.visible = false; };
      group.add(m);
      F.mats.push(mat);
    }
    group.visible = false;
    this.scene.add(group);
    this.map.set(key, F);
    return F;
  }
  // Draw key's funnel this frame: its foot at (x, y, z), f how far it has built up (0..1), u how
  // far it has lifted off and blown away after the fling (0..1), t its clock.
  show(key, x, y, z, f, u, t) {
    const F = this.get(key);
    F.last = performance.now();
    const k = clamp(f, 0, 1) * (1 - ss(0, 1, u));
    F.group.visible = k > 0.01;
    if (!F.group.visible) return;
    const h = (4 + 12 * f) * (1 + 0.5 * u), r = (1.6 + 3.8 * f) * (1 - 0.45 * u);
    F.group.position.set(x, y + 6 * u * u, z);
    F.group.scale.set(r, h, r);
    for (const m of F.mats) { m.uniforms.uTime.value = t; m.uniforms.uK.value = k * m.userData.op; }
  }
}
let funnels = null;
export const Funnel = { show: (...a) => (funnels || (funnels = new Funnels(G.scene))).show(...a) };
