import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { G } from './state.js';
import { Input } from './input.js';
import { Sfx } from './audio.js';
import { Effects } from './effects.js';
import { World } from './world.js';
import { Hud } from './hud.js';
import { Projectiles } from './projectiles.js';
import { Enemies } from './enemies.js';
import { Player, Crystals, FORMS } from './player.js';
import { Watch } from './watch.js';
import { V3, clamp, damp, dirFromYaw } from './util.js';

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.1, 900);
G.scene = scene; G.camera = camera; G.renderer = renderer;

// environment map for crystal & metal reflections
const pmrem = new THREE.PMREMGenerator(renderer);
G.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

// dusk sky
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color(0x1a2a52) }, mid: { value: new THREE.Color(0xd77a55) }, bot: { value: new THREE.Color(0x3a2a35) } },
  vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 bot; varying vec3 vP;
    void main(){ float h = vP.y; vec3 c = h > 0.0 ? mix(mid, top, pow(clamp(h*1.6,0.0,1.0), 0.6)) : mix(mid, bot, clamp(-h*4.0,0.0,1.0));
    float sun = pow(max(dot(normalize(vP), normalize(vec3(0.6,0.12,-0.75))), 0.0), 220.0);
    gl_FragColor = vec4(c + vec3(1.6,1.0,0.6)*sun*2.0, 1.0); }`,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(700, 32, 16), skyMat);
scene.add(sky);
scene.fog = new THREE.Fog(0x8a6670, 70, 300);

const hemi = new THREE.HemisphereLight(0xa8b8ff, 0x4a3a30, 1.1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffc49a, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const sc = sun.shadow.camera;
sc.left = -55; sc.right = 55; sc.top = 55; sc.bottom = -55; sc.near = 1; sc.far = 300;
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);
const SUN_OFF = new V3(70, 60, -85);

// systems
G.audio = Sfx;
G.hud = Hud.init();
G.fx = new Effects(scene);
G.world = new World(scene);
G.proj = new Projectiles(scene);
G.crystals = new Crystals(scene);
G.enemies = new Enemies(scene);
G.player = new Player(scene);
G.watch = new Watch();
Input.init(canvas);
G.hud.setForm('Kid', FORMS.boy.color);
G.hud.setAbilities([{ key: 'LMB', name: 'Punch', id: 'punch' }, { key: 'SHIFT', name: 'Sprint', id: 'sprint' }, { key: 'Q', name: 'Pop the dial', id: 'dial' }]);

// post
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.75, 0.45, 0.92);
composer.addPass(bloom);
composer.addPass(new OutputPass());

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  G.fx.add.mat.uniforms.uScale.value = innerHeight * 0.9;
  G.fx.norm.mat.uniforms.uScale.value = innerHeight * 0.9;
});

// ------------------------------------------------------------------ flow
const $ = (id) => document.getElementById(id);
let hadLock = false;
function start() {
  Sfx.init();
  $('title').classList.add('hidden');
  G.hud.show(true);
  G.running = true;
  Input.lock();
  G.enemies.waves.start();
  G.hud.toast('Robots inbound! Press Q to pop up the watch dial.', 3.5);
}
$('startBtn').addEventListener('click', start);
function resume() {
  if (!G.paused) return;
  G.paused = false;
  $('pause').classList.add('hidden');
  Input.lock();
}
$('pause').addEventListener('click', resume);
canvas.addEventListener('click', () => { if (G.running && !G.paused && !G.over && !Input.locked) Input.lock(); });
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) hadLock = true;
  else if (hadLock && G.running && !G.over && !G.paused) pause();
});
function pause() { G.paused = true; $('pause').classList.remove('hidden'); }
addEventListener('keydown', (e) => {
  if (e.code === 'KeyP' && G.running && !G.over) { if (G.paused) resume(); else { pause(); document.exitPointerLock?.(); } }
});
G.gameOver = (won) => {
  if (G.overShown) return;
  G.overShown = true;
  G.over = true;
  document.exitPointerLock?.();
  $('over').classList.remove('hidden');
  $('overTitle').textContent = won ? 'CITY SAVED' : 'GAME OVER';
  $('overTitle').style.color = won ? '#39ff7a' : '#ff4a4a';
  $('overSub').textContent = won ? `The Warden is scrap. Final score: ${G.score.toLocaleString()}` : `The kid got knocked out on wave ${G.enemies.waves.i + 1}. Score: ${G.score.toLocaleString()}`;
  if (won) Sfx.play('victory');
};
$('restartBtn').addEventListener('click', () => location.reload());

// ------------------------------------------------------------------ camera
const camState = { pivot: new V3(0, 2, 22), dist: 5.5, h: 1.5, fov: 65 };
function updateCamera(rdt) {
  const P = G.player;
  if (G.running && !G.paused && !G.over) {
    const sens = 0.0024;
    G.camYaw -= Input.dx * sens;
    G.camPitch = clamp(G.camPitch - Input.dy * sens, -1.25, 0.8);
  }
  const F = FORMS[P.form];
  let dist = F.cam[0], h = F.cam[1];
  const selecting = G.watch.state === 'selecting' || G.watch.state === 'slamming';
  if (selecting) { dist = 3.4; h = 1.9; }
  if (P.form === 'velo') dist += clamp(P.speed / 42, 0, 1) * 2;
  camState.dist = damp(camState.dist, dist, 5, rdt);
  camState.h = damp(camState.h, h, 5, rdt);
  const target = new V3(P.pos.x, P.pos.y + camState.h, P.pos.z);
  const k = P.form === 'velo' || P.dash ? 18 : 12;
  camState.pivot.x = damp(camState.pivot.x, target.x, k, rdt);
  camState.pivot.z = damp(camState.pivot.z, target.z, k, rdt);
  camState.pivot.y = damp(camState.pivot.y, target.y, 8, rdt);
  if (camState.pivot.distanceTo(target) > 6) camState.pivot.copy(target);

  const cp = Math.cos(G.camPitch), sp = Math.sin(G.camPitch);
  const fwd = new V3(Math.sin(G.camYaw) * cp, sp, Math.cos(G.camYaw) * cp);
  const right = new V3(-Math.cos(G.camYaw), 0, Math.sin(G.camYaw));
  const shoulder = selecting ? 0.25 : 0.55 + camState.dist * 0.04;
  const piv = camState.pivot.clone().addScaledVector(right, shoulder);
  const want = piv.clone().addScaledVector(fwd, -camState.dist);
  const d = want.clone().sub(piv);
  const len = d.length(); d.divideScalar(len);
  const t = G.world.raycast(piv, d, len);
  const pos = piv.clone().addScaledVector(d, Math.max(0.3, Math.min(len, t - 0.35)));
  if (pos.y < 0.4) pos.y = 0.4;
  camera.position.copy(pos);
  camera.lookAt(piv.clone().addScaledVector(fwd, 20));
  if (G.shake > 0) {
    const s = G.shake * 0.35;
    camera.position.add(new V3((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s));
    camera.rotation.z += (Math.random() - 0.5) * s * 0.05;
    G.shake = Math.max(0, G.shake - rdt * 2.6);
  }
  const fov = 65 + (P.form === 'velo' ? clamp((P.speed - 15) / 27, 0, 1) * 14 : 0) - (selecting ? 8 : 0);
  camState.fov = damp(camState.fov, fov, 6, rdt);
  camera.fov = camState.fov;
  camera.updateProjectionMatrix();
}

// title-screen attract camera
function attractCamera(t) {
  const a = t * 0.06;
  camera.position.set(Math.sin(a) * 60, 34, Math.cos(a) * 60 + 10);
  camera.lookAt(0, 4, 10);
}

// ------------------------------------------------------------------ loop
const clock = new THREE.Clock();
let attractT = 0;
// adaptive resolution: drop the pixel ratio if the GPU can't keep up
let pr = renderer.getPixelRatio(), emaDt = 1 / 60, adaptT = 0;
function adapt(raw) {
  if (document.hidden || raw > 0.25) return;
  emaDt = emaDt * 0.95 + raw * 0.05;
  adaptT += raw;
  if (adaptT < 2) return;
  adaptT = 0;
  let next = pr;
  if (emaDt > 1 / 38 && pr > 0.6) next = Math.max(0.6, pr - 0.15);
  else if (emaDt < 1 / 58 && pr < Math.min(devicePixelRatio, 1.5)) next = Math.min(Math.min(devicePixelRatio, 1.5), pr + 0.1);
  if (next !== pr) { pr = next; renderer.setPixelRatio(pr); composer.setPixelRatio(pr); }
}
function frame() {
  requestAnimationFrame(frame);
  const raw = clock.getDelta();
  adapt(raw);
  const rdt = Math.min(raw, 0.05);
  if (G.running && !G.paused) {
    const dt = rdt * G.timeScale;
    G.time += dt;
    if (!G.over) G.watch.update(dt, rdt);
    G.player.update(dt);
    G.enemies.update(dt);
    G.proj.update(dt);
    G.crystals.update(dt);
    G.world.update(dt);
    G.fx.update(dt);
    G.hud.setScore(G.score);
    G.hud.update(rdt);
    updateCamera(rdt);
  } else if (!G.running) {
    attractT += rdt;
    G.time += rdt;
    G.world.update(rdt);
    G.fx.update(rdt);
    G.player.models.boy.anim(G.player.st, rdt);
    attractCamera(attractT);
  }
  const pp = G.player.pos;
  sun.position.copy(pp).add(SUN_OFF);
  sun.target.position.copy(pp);
  sky.position.copy(camera.position);
  composer.render();
  Input.endFrame();
}
frame();

// debug handle
window.G = G;
G.composer = composer; G.bloom = bloom;
