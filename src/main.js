import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { Sky } from 'three/addons/objects/Sky.js';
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
import { Cutscene } from './cutscene.js';
import { Ultimate } from './ultimate.js';
import { SkyhookCut } from './skyhook.js';
import { Combo } from './combo.js';
import { Minimap } from './minimap.js';
import { DIFFS, loadDifficulty, saveDifficulty } from './difficulty.js';
import { Net } from './net.js';
import { Multiplayer, KO_GOAL, SLOT_COLORS } from './mp.js';
import { V3, clamp, damp, dirFromYaw } from './util.js';

const canvas = document.getElementById('game');
// MSAA happens in the composer's render target, so the default framebuffer needs none.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
const PR_MAX = Math.min(devicePixelRatio, 1.25);
renderer.setPixelRatio(PR_MAX);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.1, 900);
G.scene = scene; G.camera = camera; G.renderer = renderer;

// ------------------------------------------------------------------ atmosphere
// Physical sky with a low golden-hour sun. The same sky (plus a dark ground) is
// prefiltered into the scene environment so every PBR surface reflects it.
const SUN_DIR = new V3(0.55, 0.56, -0.72).normalize();
const SUN_OFF = SUN_DIR.clone().multiplyScalar(140);
function makeSky(gain = 1) {
  const s = new Sky();
  if (gain !== 1) s.material.fragmentShader = s.material.fragmentShader.replace('gl_FragColor = vec4( retColor, 1.0 );', `gl_FragColor = vec4( retColor * ${gain.toFixed(3)}, 1.0 );`);
  s.scale.setScalar(800);
  const u = s.material.uniforms;
  u.turbidity.value = 5; u.rayleigh.value = 1.4; u.mieCoefficient.value = 0.0055; u.mieDirectionalG.value = 0.86;
  u.sunPosition.value.copy(SUN_DIR);
  return s;
}
const sky = makeSky();
scene.add(sky);
const pmrem = new THREE.PMREMGenerator(renderer);
{
  const envScene = new THREE.Scene();
  envScene.add(makeSky(0.5)); // dimmer sky light so sun/shade contrast reads
  const ground = new THREE.Mesh(new THREE.CircleGeometry(400, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2c2724 }));
  ground.position.y = -2;
  envScene.add(ground);
  G.envMap = pmrem.fromScene(envScene, 0, 0.1, 1000).texture;
  scene.environment = G.envMap;
}
// haze matched to the horizon
const HAZE = new THREE.Color(0xb59a8c);
// (thin enough that the far side of the city still reads; the skyline ring past it melts away)
scene.fog = new THREE.FogExp2(HAZE, 0.0036);

const hemi = new THREE.HemisphereLight(0x9fb4e0, 0x3a3028, 0.15);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffcf9e, 4.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const sc = sun.shadow.camera;
sc.left = -48; sc.right = 48; sc.top = 48; sc.bottom = -48; sc.near = 1; sc.far = 320;
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.03;
sun.shadow.radius = 2;
scene.add(sun, sun.target);

// systems
G.audio = Sfx;
G.hud = Hud.init();
G.fx = new Effects(scene);
// The city is built from a fixed seed, so every player in a multiplayer game walks the same
// streets and the same trees and cars have the same ids. (Everything after the build stays random.)
{
  const random = Math.random;
  let a = 0x51a7e;
  Math.random = () => { // mulberry32
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  try { G.world = new World(scene); } finally { Math.random = random; }
}
G.proj = new Projectiles(scene);
G.crystals = new Crystals(scene);
G.enemies = new Enemies(scene);
G.player = G.me = new Player(scene);
G.watch = new Watch();
G.cine = new Cutscene();
G.ult = new Ultimate();
G.skycut = new SkyhookCut();
G.combo = Combo.init();
G.minimap = Minimap.init(); // (after the world: it pre-renders the streets)
G.diff = DIFFS[loadDifficulty()];
Input.init(canvas);
G.hud.setForm('Kid', FORMS.boy.color);
G.hud.setAbilities([{ key: 'LMB', name: 'Punch', id: 'punch' }, { key: 'SHIFT', name: 'Sprint', id: 'sprint' }, { key: 'Q', name: 'Pop the dial', id: 'dial' }]);

// ------------------------------------------------------------------ post
// HDR + MSAA render target -> GTAO -> bloom -> tone map -> film grade
const rt = new THREE.WebGLRenderTarget(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio(), { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
// AO ignores particles, transparent FX, alpha-cut foliage and the sky
GTAOPass.prototype.overrideVisibility = function () {
  const cache = this._visibilityCache;
  this.scene.traverse((o) => {
    cache.set(o, o.visible);
    const m = o.material;
    if (o.isPoints || o.isLine || o === sky || (m && !Array.isArray(m) && (m.transparent || m.alphaTest > 0))) o.visible = false;
  });
};
// AO at half resolution: the denoise pass hides it and it costs a quarter as much
const gtao = new GTAOPass(scene, camera, innerWidth >> 1, innerHeight >> 1);
gtao.setSize = (w, h) => GTAOPass.prototype.setSize.call(gtao, Math.max(1, w >> 1), Math.max(1, h >> 1));
gtao.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1.6, thickness: 2.5, scale: 1.25, samples: 8, distanceFallOff: 1 });
gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, rings: 2, samples: 8 });
gtao.blendIntensity = 0.9;
composer.addPass(gtao);
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.55, 0.5, 0.95);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  // uDesat / uTint / uExpo / uRadial are driven by the ultimate cutscenes (frozen time goes
  // grey-blue, the supernova darkens the sky, impacts kick a radial blur)
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(innerWidth, innerHeight) }, uCA: { value: 0.0012 }, uGrain: { value: 0.035 }, uVig: { value: 0.32 },
    uDesat: { value: 0 }, uTint: { value: new THREE.Vector3(1, 1, 1) }, uExpo: { value: 1 }, uRadial: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uCA, uGrain, uVig, uDesat, uExpo, uRadial; uniform vec3 uTint; uniform vec2 uRes; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
    vec3 samp(vec2 uv){
      vec2 d = uv - 0.5; vec2 o = d * uCA * (0.4 + dot(d, d) * 4.0);
      return vec3(texture2D(tDiffuse, uv + o).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - o).b);
    }
    void main(){
      vec2 d = vUv - 0.5; float r2 = dot(d, d);
      vec3 c = samp(vUv);
      if (uRadial > 0.0005) {
        vec3 acc = c;
        for (int i = 1; i < 8; i++) acc += samp(vUv - d * uRadial * float(i) / 7.0);
        c = acc / 8.0;
      }
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, 1.08);
      c = mix(c, vec3(l), uDesat) * uTint * uExpo;
      c += vec3(0.012, 0.004, -0.006) * smoothstep(0.4, 1.0, l) - vec3(0.004, -0.002, -0.01) * (1.0 - smoothstep(0.0, 0.35, l));
      c = c * 0.985 + 0.012;
      c *= 1.0 - uVig * smoothstep(0.12, 0.75, r2 * 1.6);
      c += (h(vUv * uRes + fract(uTime) * 91.7) - 0.5) * uGrain;
      gl_FragColor = vec4(c, 1.0);
    }`,
});
composer.addPass(grade);

// Quality toggle for weaker GPUs: O switches High / Low
let quality = 'high';
function setQuality(q) {
  quality = q;
  gtao.enabled = q === 'high';
  const n = q === 'high' ? 2048 : 1024;
  sun.shadow.mapSize.set(n, n);
  sun.shadow.map?.dispose(); sun.shadow.map = null;
  G.hud?.toast?.(`Graphics: ${q.toUpperCase()}`, 1.2);
}
addEventListener('keydown', (e) => { if (e.code === 'KeyO') setQuality(quality === 'high' ? 'low' : 'high'); });

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  grade.uniforms.uRes.value.set(innerWidth, innerHeight);
  G.fx.add.mat.uniforms.uScale.value = innerHeight * 0.9;
  G.fx.norm.mat.uniforms.uScale.value = innerHeight * 0.9;
});

// ------------------------------------------------------------------ flow
const $ = (id) => document.getElementById(id);
let hadLock = false;
// difficulty slider on the title screen
const diffIn = $('diff');
function showDiff() {
  const i = +diffIn.value, d = DIFFS[i];
  G.diff = d;
  $('diffName').textContent = d.name;
  $('diffBlurb').textContent = d.blurb;
  diffIn.style.setProperty('--pct', `${(i / (DIFFS.length - 1)) * 100}%`);
  saveDifficulty(i);
}
diffIn.max = String(DIFFS.length - 1);
diffIn.value = String(loadDifficulty());
diffIn.addEventListener('input', showDiff);
showDiff();

function start() {
  Sfx.init();
  $('title').classList.add('hidden');
  G.hud.show(true);
  G.running = true;
  Input.lock();
  const mp = G.mp;
  if (!mp) {
    G.enemies.waves.start();
    G.hud.toast('Robots inbound! Press Q to pop up the watch dial.', 3.5);
    return;
  }
  if (mp.coop) {
    if (mp.host) G.enemies.waves.start(); // the host runs the waves; guests see them
    G.hud.toast('Co-op: robots inbound! Stick together. (Click the game to grab the mouse.)', 4);
  } else {
    document.querySelector('#topright .sub').textContent = 'KNOCKOUTS';
    G.hud.setWave('VERSUS', `First to ${KO_GOAL} knockouts wins`);
    G.hud.toast('Versus: knock the others out! (Click the game to grab the mouse.)', 4);
  }
}
$('startBtn').addEventListener('click', start);
function resume() {
  if (G.mpMenu) { G.mpMenu = false; G.mp.menu = false; $('pause').classList.add('hidden'); Input.lock(); return; }
  if (!G.paused) return;
  G.paused = false;
  $('pause').classList.add('hidden');
  Input.lock();
}
$('pause').addEventListener('click', resume);
canvas.addEventListener('click', () => { if (G.running && !G.paused && !G.over && !Input.locked) Input.lock(); });
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) hadLock = true;
  else if (hadLock && G.running && !G.over && !G.paused && !G.mpMenu) {
    // Esc while Quadbrute aims a leap calls the leap off rather than pausing (the browser takes
    // the mouse back either way; a click on the game grabs it again)
    const P = G.player;
    if (P.cancelLeap('Leap called off · click to grab the mouse again') || performance.now() - (P._cancelAt || 0) < 400) return;
    if (G.ult.cancelAim('Ultimate held back · click to grab the mouse again')) return; // (likewise aiming an ultimate)
    pause();
  }
});
// multiplayer can't stop the clock for everyone: the menu just lets go of the controls
function pause() {
  if (G.mp) {
    G.mpMenu = true; G.mp.menu = true;
    $('pauseTitle').textContent = 'MENU';
    $('pauseSub').textContent = 'The game keeps running for everyone else. Click to jump back in.';
  } else G.paused = true;
  $('pause').classList.remove('hidden');
}
addEventListener('keydown', (e) => {
  if (e.code === 'KeyP' && G.running && !G.over) { if (G.paused || G.mpMenu) resume(); else { pause(); document.exitPointerLock?.(); } }
});
// info (multiplayer): {winner} in versus, {lost: reason} when the connection or host is gone
G.gameOver = (won, info = {}) => {
  if (G.overShown) return;
  G.overShown = true;
  G.over = true;
  if (G.ult.active) G.ult.finish(); // (multiplayer: the match can end mid-ultimate)
  document.exitPointerLock?.();
  $('over').classList.remove('hidden');
  $('pause').classList.add('hidden');
  let title = won ? 'CITY SAVED' : 'GAME OVER';
  let sub = won ? `Every boss is scrap on ${G.diff.name}. Final score: ${G.score.toLocaleString()}` : `The kid got knocked out on wave ${G.enemies.waves.i + 1} (${G.diff.name}). Score: ${G.score.toLocaleString()}`;
  if (G.mp) {
    if (info.lost) { title = 'DISCONNECTED'; sub = info.lost; }
    else {
      G.mp.over(won, info);
      ({ title, sub } = G.mp.overText(won, info));
    }
  }
  $('overTitle').textContent = title;
  $('overTitle').style.color = won ? '#39ff7a' : '#ff4a4a';
  $('overSub').textContent = sub;
  if (G.combo.best >= 5) $('overSub').textContent += ` · Best combo: ${G.combo.best} hits`;
  if (won) Sfx.play('victory');
};
$('restartBtn').addEventListener('click', () => location.reload());

// ------------------------------------------------------------------ multiplayer lobby
const lobby = { name: $('mpName'), code: $('mpCode'), box: $('mpLobby'), room: $('mpRoom'), mode: $('mpMode'), list: $('mpPlayers'), start: $('mpStart'), note: $('mpNote') };
lobby.name.value = localStorage.getItem('hourglass.name') || '';
lobby.name.addEventListener('change', () => localStorage.setItem('hourglass.name', lobby.name.value.trim()));
const note = (msg, bad = false) => { lobby.note.textContent = msg; lobby.note.classList.toggle('bad', bad); };
function showLobby() {
  const inRoom = !!Net.room;
  lobby.box.classList.toggle('hidden', !inRoom);
  $('mpJoinRow').classList.toggle('hidden', inRoom);
  $('startBtn').disabled = inRoom;
  if (!inRoom) return;
  lobby.room.textContent = Net.room;
  lobby.mode.textContent = Net.mode === 'versus' ? `VERSUS · first to ${KO_GOAL} knockouts` : 'CO-OP · the robot waves, together';
  lobby.list.replaceChildren(...Net.players.map((p) => {
    const li = document.createElement('li');
    li.textContent = p.name + (p.id === Net.hostId ? ' (host)' : '') + (p.id === Net.id ? ' (you)' : '');
    li.style.color = SLOT_COLORS[p.id % 4];
    return li;
  }));
  const ready = Net.players.length >= 2;
  lobby.start.classList.toggle('hidden', !Net.isHost);
  lobby.start.disabled = !ready;
  note(Net.isHost ? (ready ? 'Everyone in? Start when ready (the difficulty slider applies to everyone).' : 'Share the code: friends open this page and join with it.') : 'Waiting for the host to start…');
}
async function connectThen(msg) {
  const name = lobby.name.value.trim();
  localStorage.setItem('hourglass.name', name);
  try {
    await Net.connect();
  } catch (err) { note(err.message, true); return; }
  Net.send({ ...msg, name });
}
$('mpHostCoop').addEventListener('click', () => connectThen({ t: 'host', mode: 'coop' }));
$('mpHostVs').addEventListener('click', () => connectThen({ t: 'host', mode: 'versus' }));
$('mpJoin').addEventListener('click', () => {
  const code = lobby.code.value.trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) { note('Room codes are four letters.', true); return; }
  connectThen({ t: 'join', room: code });
});
lobby.code.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('mpJoin').click(); });
lobby.start.addEventListener('click', () => Net.send({ t: 'start', opts: { diff: +diffIn.value } }));
Net.on.room = showLobby;
Net.on.players = showLobby;
Net.on.left = showLobby;
Net.on.err = (m) => note(m.msg, true);
Net.on.closed = (m) => { showLobby(); note(m.why, true); };
Net.on.drop = () => { showLobby(); note('Lost the connection to the game server.', true); };
Net.on.start = (m) => {
  const d = DIFFS[m.opts?.diff] ?? G.diff;
  G.diff = d;
  G.mp = new Multiplayer(m);
  G.mp.placeLocal();
  startTicker();
  start();
};

// A background tab gets no animation frames (some browsers stop them for windows that are
// covered or embedded, too, while still calling the page visible). In multiplayer the game has to
// keep going anyway (the host's tab runs the robots for everyone), so whenever frames stop
// arriving a worker's timer steps it, without rendering.
let ticker = null, lastRaf = 0;
function startTicker() {
  if (ticker) return;
  ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 50);'], { type: 'text/javascript' })));
  ticker.onmessage = () => {
    if (performance.now() - lastRaf < 250) return;
    const raw = Math.min(clock.getDelta(), 0.25);
    const n = Math.max(1, Math.ceil(raw / 0.05));
    for (let i = 0; i < n; i++) simulate(raw / n);
    Input.endFrame();
  };
}

// ------------------------------------------------------------------ camera
const camState = { pivot: new V3(0, 2, 22), dist: 5.5, h: 1.5, fov: 65 };
function updateCamera(rdt) {
  const P = G.player;
  if (G.running && !G.paused && !G.over) {
    const sens = 0.0024;
    G.camYaw -= Input.dx * sens;
    G.camPitch = clamp(G.camPitch - Input.dy * sens, -1.25, 1.55); // (up to ~89°: straight up)
  }
  const F = FORMS[P.form];
  let dist = F.cam[0], h = F.cam[1];
  // looking up, the camera swings in closer (so it can look nearly straight up without diving
  // underground, and the crosshair can reach high up a wall right across a narrow gap)
  const lookUp = clamp((G.camPitch - 0.5) / 1.05, 0, 1);
  dist *= 1 - 0.55 * lookUp * lookUp * (3 - 2 * lookUp);
  const selecting = G.watch.state === 'selecting' || G.watch.state === 'slamming';
  if (selecting) { dist = 3.4; h = 1.9; }
  if (P.form === 'velo') dist += clamp(P.speed / 42, 0, 1) * 2;
  dist *= 1 - 0.4 * (G.slowmoW || 0); // (slow motion: in close on the action)
  camState.dist = damp(camState.dist, dist, 5, rdt);
  camState.h = damp(camState.h, h, 5, rdt);
  const target = new V3(P.pos.x, P.pos.y + camState.h, P.pos.z);
  if (P.cling) {
    // hanging on a wall and looking away from it (to aim a leap): there's no room behind him,
    // so lift the camera out and over his head
    const k = clamp((Math.sin(G.camYaw) * P.cling.nx + Math.cos(G.camYaw) * P.cling.nz) * 1.5, 0, 1);
    target.x += P.cling.nx * 2.5 * k; target.z += P.cling.nz * 2.5 * k; target.y += 2.2 * k;
  }
  const k = P.form === 'velo' || P.dash ? 18 : 12;
  camState.pivot.x = damp(camState.pivot.x, target.x, k, rdt);
  camState.pivot.z = damp(camState.pivot.z, target.z, k, rdt);
  camState.pivot.y = damp(camState.pivot.y, target.y, 8, rdt);
  if (camState.pivot.distanceTo(target) > 6) camState.pivot.copy(target);

  // slow motion: the shot levels out, side-on to the action (not up into the glare of the sky)
  camState.sw = damp(camState.sw || 0, G.slowmoW || 0, 6, rdt);
  const pitch = G.camPitch + (0.12 - G.camPitch) * camState.sw * 0.85;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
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
  const fov = 65 + (P.form === 'velo' ? clamp((P.speed - 15) / 27, 0, 1) * 14 : 0) - (selecting ? 8 : 0) - 12 * (G.slowmoW || 0);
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
let adaptGrace = 4; // ignore shader-compile hitches right after load
function adapt(raw) {
  if (document.hidden || raw > 0.25) return;
  if ((adaptGrace -= raw) > 0) return;
  emaDt = emaDt * 0.95 + raw * 0.05;
  adaptT += raw;
  if (adaptT < 2) return;
  adaptT = 0;
  // Keep headroom: if the capped 60 fps isn't met comfortably, shed AO first, then resolution.
  if (emaDt > 1 / 50 && quality === 'high') { setQuality('low'); return; }
  let next = pr;
  if (emaDt > 1 / 45 && pr > 0.6) next = Math.max(0.6, pr - 0.15);
  else if (emaDt < 1 / 57 && pr < PR_MAX) next = Math.min(PR_MAX, pr + 0.05);
  if (next !== pr) { pr = next; renderer.setPixelRatio(pr); composer.setPixelRatio(pr); }
}
// 60 fps cap: high-refresh monitors would otherwise run the GPU flat out for frames nobody needs.
const FRAME_MS = 1000 / 60;
let lastFrame = 0;
const hudEl = document.getElementById('hud');
let hudPicking = false;
// A moment of slow motion (Quadbrute's Skyhook): G.slowmo = { k, hold, ease } runs the game at k
// for hold real seconds, then eases back to full speed over ease. Its strength, 1 while held
// down to 0 as it ends, also pushes the camera in (updateCamera).
function slowmoK(rdt) {
  if (G.skycut.active) { G.slowmo = null; G.slowmoW = 0; return G.skycut.k; } // (its cutscene sets the pace)
  const s = G.slowmo;
  if (!s) return (G.slowmoW = 0, 1);
  s.t = (s.t || 0) + rdt;
  if (s.t >= s.hold + s.ease) { G.slowmo = null; G.slowmoW = 0; return 1; }
  const w = s.t < s.hold ? 1 : 1 - (s.t - s.hold) / s.ease;
  G.slowmoW = w;
  return 1 - (1 - s.k) * w;
}
function simulate(rdt) {
  if (G.running && !G.paused) {
    G.rtime = (G.rtime || 0) + rdt; // (time as the player lives it: slow motion doesn't slow it)
    G.skycut.update(rdt);
    const dt = rdt * G.timeScale * slowmoK(rdt);
    G.time += dt;
    if (G.skycut.active) Input.dx = Input.dy = 0; // (the Skyhook's shot holds the camera)
    if (G.mp) {
      G.mp.step(dt, rdt);
      if (G.ult.active) Input.dx = Input.dy = 0; // the ultimate's shot holds the camera
      updateCamera(rdt);
      G.ult.camera(camera);
      G.skycut.camera(camera);
      return;
    }
    if (!G.over) G.watch.update(dt, rdt);
    if (G.ult.active) {
      // ultimate cutscene: robots stop thinking but still get flung; time itself may slow or
      // stop (Stopwatch freezes robots, particles and rain while the alien keeps moving)
      G.ult.update(rdt);
      const ws = G.ult.worldScale, fs = G.ult.fxScale;
      // (skipped entirely while frozen: their emitters would pile up particles in place)
      if (ws > 0) G.enemies.update(rdt * ws, { noAI: true });
      G.crystals.update(rdt);
      if (fs > 0) G.world.update(rdt * fs);
      G.fx.update(rdt * fs);
      G.hud.setScore(G.score);
      G.hud.update(rdt);
      Input.dx = Input.dy = 0;
      updateCamera(rdt);
      G.ult.camera(camera);
    } else if (G.cine.active) {
      // transformation cutscene: robots and projectiles hold still, effects keep playing
      G.cine.update(rdt);
      G.crystals.update(rdt);
      G.world.update(rdt);
      G.fx.update(rdt);
      G.hud.update(rdt);
      Input.dx = Input.dy = 0;
      updateCamera(rdt);
      G.cine.camera(camera);
    } else {
      G.player.update(dt);
      G.enemies.update(dt);
      G.proj.update(dt);
      G.crystals.update(dt);
      G.world.update(dt);
      G.fx.update(dt);
      G.ult.tick(dt);
      G.combo.update(dt);
      G.hud.setScore(G.score);
      G.hud.update(rdt);
      updateCamera(rdt);
      G.skycut.camera(camera);
    }
  } else if (!G.running) {
    attractT += rdt;
    G.time += rdt;
    G.world.update(rdt);
    G.fx.update(rdt);
    G.player.models.boy.anim(G.player.st, rdt);
    attractCamera(attractT);
  }
}
function frame(now = performance.now()) {
  requestAnimationFrame(frame);
  lastRaf = performance.now();
  if (now - lastFrame < FRAME_MS - 1.5) return;
  lastFrame = now;
  const raw = clock.getDelta();
  adapt(raw);
  simulate(Math.min(raw, 0.05));
  G.minimap.update();
  // the watch's dial rises over the ability chips beside it: they step back while it's up
  const picking = G.watch.state === 'selecting' || G.watch.state === 'slamming';
  if (picking !== hudPicking) { hudPicking = picking; hudEl.classList.toggle('picking', picking); }
  const pp = G.player.pos;
  sun.position.copy(pp).add(SUN_OFF);
  sun.target.position.copy(pp);
  sky.position.copy(camera.position);
  grade.uniforms.uTime.value = G.time;
  composer.render();
  Input.endFrame();
}
G.ult.warm(renderer, camera, rt);
frame();

// dev tool: ?capture records each alien's transformation cutscene as a GIF
if (new URLSearchParams(location.search).has('capture')) import('./capture.js');

// debug handle
window.G = G;
G.composer = composer; G.bloom = bloom; G.gtao = gtao; G.grade = grade; G.sun = sun; G.sky = sky; G.hemi = hemi;
