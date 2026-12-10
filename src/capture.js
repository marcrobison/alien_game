// Dev tool: records every alien's transformation cutscene, its ultimate, or a scripted combo demo
// as an animated GIF, e.g. for PR descriptions. Open the game with ?capture (add &mute to keep it quiet) and click a
// button: it plays each one in turn and saves cutscene-<alien>.gif / ultimate-<alien>.gif into
// ./captures when served by tools/devserver.py (otherwise it downloads them; add &nodownload to
// only preview them). Ultimates are staged with the robots each one is best against.
// Loaded by main.js only when ?capture is in the URL.
import { GIFEncoder, quantize, applyPalette } from 'https://cdn.jsdelivr.net/npm/gifenc@1.0.3/dist/gifenc.esm.js';
import { G } from './state.js';
import { FORM_ORDER } from './watch.js';
import { Input } from './input.js';
import { POND } from './world.js';

const W = 480;         // GIF width; height follows the window's aspect ratio
const FPS = 15;
const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const panel = document.createElement('div');
panel.style.cssText = 'position:fixed;left:12px;top:12px;z-index:50;width:300px;padding:12px;background:rgba(8,12,10,.9);border:1px solid rgba(57,255,122,.5);border-radius:10px;font-size:12px;pointer-events:auto';
panel.innerHTML = '<button id="capBtn" style="margin:0;padding:10px;font-size:13px">RECORD CUTSCENE GIFS</button>' +
  '<button id="capUlt" style="margin:8px 0 0;padding:10px;font-size:13px">RECORD ULTIMATE GIFS</button>' +
  '<button id="capCombo" style="margin:8px 0 0;padding:10px;font-size:13px">RECORD COMBO GIFS</button>' +
  '<div id="capStatus" style="margin-top:8px;line-height:1.4">Plays each alien\'s transformation and saves cutscene-&lt;alien&gt;.gif</div>' +
  '<div id="capOut" style="max-height:70vh;overflow:auto"></div>';
document.body.appendChild(panel);
const status = (s) => { $('capStatus').textContent = s; };

let H = 270, cvs, ctx, rec = null, lastGrab = 0;
// Combo demos are timed by game time, not wall time: on a slow GPU the game runs in slow motion
// (each frame's step is capped), and game-time frame delays still play the GIF back at true speed.
// gameClock 'real': frames timed by the game's real-time clock (G.rtime: steps still capped, so
// a slow GPU plays back at true speed, but slow motion shows as slow motion)
let gameClock = false;
const clock = () => (gameClock === 'real' ? G.rtime * 1000 : gameClock ? G.time * 1000 : performance.now());

// paint a DOM text element over the frame (the GIF only sees the WebGL canvas)
function paintText(el, alpha, glow) {
  if (alpha < 0.01 || !el.textContent) return;
  const sx = W / innerWidth, sy = H / innerHeight;
  const cs = getComputedStyle(el), r = el.getBoundingClientRect();
  ctx.save();
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.font = `${cs.fontWeight} ${parseFloat(cs.fontSize) * sy}px ${cs.fontFamily}`;
  ctx.letterSpacing = `${(parseFloat(cs.letterSpacing) || 0) * sy}px`;
  ctx.textBaseline = 'top';
  ctx.fillStyle = cs.color;
  ctx.shadowColor = glow ? cs.color : '#000';
  ctx.shadowBlur = glow ? 10 : 4;
  // (centred text, e.g. the banner, is drawn about its box's middle)
  const mid = cs.textAlign === 'center';
  ctx.textAlign = mid ? 'center' : 'left';
  ctx.fillText(cs.textTransform === 'uppercase' ? el.textContent.toUpperCase() : el.textContent, (mid ? r.left + r.width / 2 : r.left) * sx, r.top * sy);
  ctx.restore();
}
// the combo panel: hit count, rank, multiplier, timer bar and the finisher callout
function paintCombo() {
  const box = $('combo'), op = parseFloat(getComputedStyle(box).opacity);
  if (op > 0.01) {
    paintText($('comboN'), op, true);
    paintText($('comboRank'), op);
    paintText($('comboMult'), op);
    const bar = $('comboFill').getBoundingClientRect(), sx = W / innerWidth, sy = H / innerHeight;
    ctx.save(); ctx.globalAlpha = op; ctx.fillStyle = getComputedStyle($('comboFill')).backgroundColor;
    ctx.fillRect(bar.left * sx, bar.top * sy, bar.width * sx, Math.max(2, bar.height * sy)); ctx.restore();
  }
  paintText($('comboCall'), parseFloat(getComputedStyle($('comboCall')).opacity), true);
  paintText($('toast'), parseFloat(getComputedStyle($('toast')).opacity));
  // the banner (SKYHOOK!), Quadbrute's leap bar and his Skyhook reticle
  const bo = parseFloat($('banner').style.opacity || getComputedStyle($('banner')).opacity);
  paintText($('bannerMain'), bo, true);
  paintText($('bannerSub'), bo);
  const sx = W / innerWidth, sy = H / innerHeight;
  const lb = $('leapBar');
  if (lb.classList.contains('on')) {
    const tr = lb.querySelector('.lbTrack').getBoundingClientRect(), fr = $('leapFill').getBoundingClientRect();
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(tr.left * sx, tr.top * sy, tr.width * sx, tr.height * sy);
    ctx.fillStyle = lb.classList.contains('hook') || lb.classList.contains('full') ? '#ffd27a' : lb.classList.contains('reach') ? '#ffa860' : '#ff7a3d';
    ctx.fillRect(fr.left * sx, fr.top * sy, fr.width * sx, fr.height * sy);
    ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.strokeRect(tr.left * sx, tr.top * sy, tr.width * sx, tr.height * sy);
    ctx.restore();
    paintText(lb.querySelector('.lbLbl'), 1);
  }
  const hm = $('hookMark');
  if (hm.classList.contains('on')) {
    const r = hm.querySelector('.hkRing').getBoundingClientRect(), lock = hm.classList.contains('lock');
    ctx.save();
    ctx.strokeStyle = lock ? '#ffd27a' : 'rgba(255,255,255,.6)'; ctx.lineWidth = lock ? 3 : 1.5;
    if (!lock) ctx.setLineDash([4, 3]);
    if (lock) { ctx.shadowColor = '#ffb04a'; ctx.shadowBlur = 10; }
    ctx.beginPath(); ctx.arc((r.left + r.width / 2) * sx, (r.top + r.height / 2) * sy, (r.width / 2) * sx, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    paintText($('hookLbl'), 1, lock);
  }
}

// Grab a frame straight after the composer renders (the WebGL buffer is only valid then),
// then paint the DOM overlays the cutscene uses: the flash, the letterbox bars and the title card.
function grab() {
  const now = clock();
  if (now - lastGrab < 1000 / FPS - 2) return;
  lastGrab = now;
  const sx = W / innerWidth, sy = H / innerHeight;
  ctx.drawImage(G.renderer.domElement, 0, 0, W, H);
  const flash = $('flash'), fo = parseFloat(flash.style.opacity || 0);
  if (fo > 0.01) {
    ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = Math.min(1, fo);
    ctx.fillStyle = flash.style.backgroundColor || '#39ff7a'; ctx.fillRect(0, 0, W, H); ctx.restore();
  }
  ctx.fillStyle = '#000';
  for (const bar of document.querySelectorAll('#cine .lb')) {
    const r = bar.getBoundingClientRect(), top = Math.max(0, r.top), bot = Math.min(innerHeight, r.bottom);
    if (bot > top) ctx.fillRect(0, top * sy, W, (bot - top) * sy + 1);
  }
  const op = parseFloat(getComputedStyle($('cineCard')).opacity);
  if (op > 0.01) {
    for (const el of [$('cineName'), $('cineTag')]) {
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      ctx.save();
      ctx.globalAlpha = op;
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${parseFloat(cs.fontSize) * sy}px ${cs.fontFamily}`;
      ctx.letterSpacing = `${(parseFloat(cs.letterSpacing) || 0) * sy}px`;
      ctx.textBaseline = 'top';
      ctx.fillStyle = cs.color;
      ctx.shadowColor = el.id === 'cineName' ? cs.color : '#000';
      ctx.shadowBlur = el.id === 'cineName' ? 10 : 4;
      const mid = cs.textAlign === 'center'; // (the Skyhook's card is centred)
      ctx.textAlign = mid ? 'center' : 'left';
      ctx.fillText(cs.textTransform === 'uppercase' ? el.textContent.toUpperCase() : el.textContent, (mid ? r.left + r.width / 2 : r.left) * sx, r.top * sy);
      ctx.restore();
    }
  }
  // (the HUD is hidden while a cutscene plays)
  if (gameClock && !G.hud.el.hud.classList.contains('cine')) paintCombo();
  rec.push({ data: ctx.getImageData(0, 0, W, H).data, t: now });
}

async function encode(frames) {
  const gif = GIFEncoder();
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const palette = quantize(f.data, 256);
    const index = applyPalette(f.data, palette);
    const delay = i < frames.length - 1 ? frames[i + 1].t - f.t : 800;
    gif.writeFrame(index, W, H, { palette, delay: Math.round(delay) });
    if (i % 6 === 0) await sleep(0);
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}

async function recordForm(form) {
  const P = G.player;
  // reset to the kid on a clean patch of street, camera behind him
  if (P.form !== 'boy') P.revert('manual');
  for (const d of G.fx.decals) { d.life = 0; d.mesh.visible = false; }
  P.pos.set(0, 0, 22); P.vel.set(0, 0, 0); P.speed = 0; P.facing = P.moveYaw = Math.PI;
  G.camYaw = Math.PI; G.camPitch = -0.18;
  G.watch.state = 'ready'; G.watch.recharge = 0; G.watch.malf = 0;
  await sleep(1400);

  // record from the dial popping up (with the alien's hologram) through the whole cutscene
  G.watch.sel = FORM_ORDER.indexOf(form);
  rec = []; lastGrab = 0;
  G.watch.open();
  await sleep(900);
  G.watch.slam();
  G.watch.pending = form; G.watch.pendingToast = null; G.watch.malf = 0; // no random malfunction
  while (!G.cine.active) await sleep(5);
  while (G.cine.active) await sleep(10);
  await sleep(350);
  const frames = rec; rec = null;
  status(`Encoding ${form} (${frames.length} frames)…`);
  return encode(frames);
}

// ---------------------------------------------------------------- ultimates
// A clean stage for each ultimate: the right robots in front of the alien to show off what
// it's best against, then the ultimate from its first frame through the hand-back.
const STAGE = {
  cinder: { robots: [['soaker', -2.5, 11], ['soaker', -6, 15], ['soaker', 5, 9], ['trooper', -4, 13], ['trooper', 6, 15], ['trooper', 2.5, 18]], puddles: true, rain: true },
  quad: { robots: [['boss', 0, 22], ['trooper', -5, 14], ['trooper', 5, 14], ['trooper', 0, 11]] },
  velo: { robots: [['skitter', -4, 8], ['skitter', 4, 9], ['skitter', -2, 13], ['skitter', 3, 15], ['soaker', -6, 18], ['soaker', 6, 20], ['trooper', 0, 20], ['trooper', -5, 24], ['trooper', 5, 25]] },
  shard: { robots: [['lancer', -6, 20], ['lancer', 6, 22], ['lancer', 0, 27], ['trooper', -3, 14], ['trooper', 3, 15], ['howler', 0, 18]] },
};
function clearStage() {
  const E = G.enemies;
  for (const e of E.list) G.scene.remove(e.root);
  E.list.length = 0; E.sonics.length = 0;
  for (const o of E.orbs) G.scene.remove(o.mesh);
  E.orbs.length = 0;
  for (let i = G.proj.list.length - 1; i >= 0; i--) G.proj.remove(i);
  for (const c of G.crystals.list) c.life = Math.min(c.life, 0);
  for (const z of G.world.zones) { z.life = 0; z.decal.life = 0; }
  for (const d of G.fx.decals) { d.life = 0; d.mesh.visible = false; }
  G.ult.lingers.length = 0; G.ult.rainHold = 0;
  G.world.setRain(false);
}
async function recordUlt(form) {
  const P = G.player, st = STAGE[form];
  if (P.form !== 'boy') P.revert('manual');
  clearStage();
  P.pos.set(0, 0, 22); P.vel.set(0, 0, 0); P.speed = 0; P.facing = P.moveYaw = Math.PI;
  G.camYaw = Math.PI; G.camPitch = -0.16;
  await sleep(700);
  // transform straight away (no transformation cutscene) and arm the meter
  P.transform(form);
  G.hud.banner('', '', 0.01);
  G.watch.state = 'active'; G.watch.timeLeft = 60; G.watch.malf = 0;
  P.invuln = 99;
  // the robots stand in the road ahead (the camera looks down -z)
  for (const [type, x, d] of st.robots) {
    const e = G.enemies.spawn(type, x, 22 - d);
    e.yaw = Math.atan2(P.pos.x - e.pos.x, P.pos.z - e.pos.z);
    e.cd = 99; // hold fire for the shot
  }
  if (st.puddles) for (let k = 0; k < 7; k++) G.world.addZone('puddle', (Math.random() - 0.5) * 12, 22 - 4 - k * 2.5, 2.2, 60);
  if (st.rain) G.world.setRain(true);
  await sleep(1300);
  G.camYaw = Math.PI; G.camPitch = -0.16;
  rec = []; lastGrab = 0;
  G.ult.charge = 1;
  G.ult.tryStart();
  while (G.ult.active) await sleep(10);
  await sleep(500);
  const frames = rec; rec = null;
  P.invuln = 0;
  status(`Encoding ${form} ultimate (${frames.length} frames)…`);
  return encode(frames);
}

// ---------------------------------------------------------------- combos
// Scripted demos of the combo finishers and Quadbrute's tree. Inputs are fed straight into
// Input, and every wait is in game seconds so the script stays in step at any frame rate.
const waitG = async (s) => { const t = G.time + s; while (G.time < t) await sleep(5); };
const tap = async (gap) => { Input.mouse[0] = true; Input.mousePressed[0] = true; const t = G.time; while (G.time === t) await sleep(5); await waitG(0.06); Input.mouse[0] = false; await waitG(gap); };
const key = async (code, gap) => { Input.pressed.add(code); await waitG(gap); };
// a tree out in the open: no building within 12 m, the pond and its fountain out of the shot,
// and no other canopy behind it for the chase camera to get stuck in
function treeSpot() {
  const ts = G.world.trees.filter((t) => t.prop === 'tree');
  const open = (t) => [[0, 10], [-8, 4], [8, 4], [-10, -6], [10, -6], [0, -12], [-6, 12], [6, 12]].every(([dx, dz]) => !G.world.pointInBuilding({ x: t.x + dx, y: 1, z: t.z + dz }));
  const ok = ts.filter((t) => Math.abs(t.x) < 70 && Math.abs(t.z) < 70 && open(t) && Math.hypot(t.x - POND.x, t.z + 6 - POND.z) > POND.r + 10 &&
    !ts.some((o) => o !== t && Math.abs(o.x - t.x) < 5 && o.z > t.z - 1 && o.z < t.z + 16));
  ok.sort((a, b) => Math.hypot(a.x, a.z - 22) - Math.hypot(b.x, b.z - 22));
  return [ok[0].x, ok[0].z + 3.3];
}
const row = (type, n, d, gap = 1.7) => Array.from({ length: n }, (_, i) => [type, (i - (n - 1) / 2) * gap, d - (i % 2) * 0.8]);
const DEMOS = {
  tree: {
    at: treeSpot, robots: [...row('trooper', 3, -5.5), ...row('trooper', 3, -15, 2.4)],
    async play() {
      await key('KeyE', 0.7);                          // uproot
      for (let i = 0; i < 3; i++) await tap(i < 2 ? 0.75 : 1.1); // swing, swing, TIMBER!
      await key('KeyE', 2.2);                          // hurl it at the second group
    },
  },
  quad: {
    robots: [...row('trooper', 3, -3.4, 1.5), ['lancer', 0, -9]],
    async play() {
      for (let i = 0; i < 4; i++) await tap(i < 3 ? 0.42 : 1.1); // fist, fist, fist, QUAD SLAM
      const P = G.player, e = G.enemies.list.find((r) => r.type === 'lancer');
      if (e) { e.pos.set(P.pos.x, 0, P.pos.z - 3.2); e.hp = 500; }
      await waitG(0.3);
      await key('KeyE', 0.5);                          // grab the lancer…
      for (let i = 0; i < 4; i++) await tap(i < 3 ? 0.42 : 1.4); // …and PILEDRIVE it
    },
  },
  boy: { robots: [['trooper', 0, -1.7]], async play() { for (let i = 0; i < 3; i++) await tap(i < 2 ? 0.5 : 1.2); } },
  cinder: {
    robots: [...row('trooper', 5, -14, 1.6)],
    // a fireball every ~0.42 s while held (0.12 s charge + 0.3 s cooldown): four is the METEOR
    async play() { G.player._toldAsphalt = true; Input.mouse[0] = true; await waitG(1.55); Input.mouse[0] = false; await waitG(1.6); },
  },
  velo: { robots: [...row('trooper', 5, -8, 1.5)], async play() { for (let i = 0; i < 3; i++) await tap(i < 2 ? 0.55 : 1.4); } },
  shard: { robots: [...row('lancer', 5, -12, 1.8)], async play() { for (let i = 0; i < 3; i++) await tap(i < 2 ? 0.5 : 1.4); } },
};
async function recordCombo(name) {
  const P = G.player, demo = DEMOS[name], form = name === 'tree' ? 'quad' : name;
  if (P.form !== 'boy') P.revert('manual');
  clearStage();
  const [x, z] = demo.at ? demo.at() : [0, 22];
  P.pos.set(x, 0, z); P.vel.set(0, 0, 0); P.speed = 0; P.facing = P.moveYaw = Math.PI;
  G.camYaw = Math.PI; G.camPitch = -0.14;
  if (form !== 'boy') { P.transform(form); G.hud.banner('', '', 0.01); G.watch.state = 'active'; G.watch.timeLeft = 60; G.watch.malf = 0; }
  P.invuln = 99;
  // the robots stand dazed in a line ahead, beefed up so the whole chain has something to hit
  for (const [type, dx, dz] of demo.robots) {
    const e = G.enemies.spawn(type, x + dx, z + dz);
    e.pos.set(x + dx, 0, z + dz); e.yaw = 0; e.cd = 99; e.stun = 99; e.hp *= 2.5;
  }
  G.combo.drop(); G.combo.best = 0;
  await waitG(1.0);
  G.hud.toast('', 0.01); // e.g. the adaptive-quality notice
  G.camYaw = Math.PI; G.camPitch = -0.14;
  // film grain is noise in every pixel of every frame: it would triple the GIF's size
  const grain = G.grade.uniforms.uGrain.value;
  G.grade.uniforms.uGrain.value = 0;
  gameClock = true; rec = []; lastGrab = 0;
  await waitG(0.3);
  await demo.play();
  const frames = rec; rec = null; gameClock = false;
  G.grade.uniforms.uGrain.value = grain;
  P.invuln = 0;
  status(`Encoding ${name} combo (${frames.length} frames)…`);
  return encode(frames);
}

function hook() {
  H = Math.round(W * innerHeight / innerWidth / 2) * 2;
  cvs = document.createElement('canvas'); cvs.width = W; cvs.height = H;
  ctx = cvs.getContext('2d', { willReadFrequently: true });
  if (!G.composer._capHook) {
    const render = G.composer.render.bind(G.composer);
    G.composer.render = (...a) => { render(...a); if (rec) grab(); };
    G.composer._capHook = true;
  }
}

function setup() {
  hook();
  // start the game without the robot waves
  $('title').classList.add('hidden');
  G.hud.show(true);
  G.running = true;
}

async function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const item = document.createElement('div');
  item.style.marginTop = '10px';
  item.innerHTML = `<div>${name} · ${(blob.size / 1e6).toFixed(1)} MB · <a href="${url}" download="${name}" style="color:#39ff7a">download</a></div><img src="${url}" style="width:100%;margin-top:4px">`;
  $('capOut').appendChild(item);
  // tools/devserver.py stores it in ./captures; under a plain static server, fall back to a download
  const saved = await fetch(`captures/${name}`, { method: 'PUT', body: blob }).then((r) => r.ok, () => false);
  item.firstChild.append(saved ? ' · saved to captures/' : '');
  if (!saved && !params.has('nodownload')) item.querySelector('a').click();
  window.__captures = (window.__captures || []).concat({ name, bytes: blob.size, saved });
}

async function run(kind, forms) {
  forms = forms || (kind === 'combo' ? Object.keys(DEMOS) : FORM_ORDER);
  $('capBtn').disabled = $('capUlt').disabled = $('capCombo').disabled = true;
  setup();
  for (const form of forms) {
    status(`Recording ${form}${kind === 'ult' ? ' ultimate' : kind === 'combo' ? ' combo' : ''}…`);
    const blob = kind === 'ult' ? await recordUlt(form) : kind === 'combo' ? await recordCombo(form) : await recordForm(form);
    await save(blob, `${kind === 'ult' ? 'ultimate' : kind === 'combo' ? 'combo' : 'cutscene'}-${form}.gif`);
  }
  if (G.player.form !== 'boy') G.player.revert('manual');
  if (kind !== 'cutscene') clearStage();
  status('Done. The GIFs are in the captures/ folder (or your downloads).');
  $('capBtn').disabled = $('capUlt').disabled = $('capCombo').disabled = false;
}

$('capBtn').addEventListener('click', () => run('cutscene'));
$('capUlt').addEventListener('click', () => run('ult'));
$('capCombo').addEventListener('click', () => run('combo'));
// for scripted runs: __capture('ult', ['quad']) records just one; __capture('combo', ['tree']) the tree demo
window.__capture = (kind, forms) => run(kind, forms);
// step through an ultimate: __ult('quad') stages and fires it, __at(t) pauses at t seconds in, __go() resumes
window.__at = async (t) => { while (!(G.ult.active && G.ult.t >= t)) await sleep(4); G.paused = true; return G.ult.t; };
window.__go = () => { G.paused = false; };
window.__ult = async (form) => { await window.__stage(form); await sleep(1500); G.ult.charge = 1; G.ult.tryStart(); };
window.__stage = async (form) => { setup(); const P = G.player, st = STAGE[form]; if (P.form !== 'boy') P.revert('manual'); clearStage(); P.pos.set(0, 0, 22); P.facing = P.moveYaw = Math.PI; G.camYaw = Math.PI; P.transform(form); G.watch.state = 'active'; G.watch.timeLeft = 60; P.invuln = 99; for (const [type, x, d] of st.robots) { const e = G.enemies.spawn(type, x, 22 - d); e.cd = 99; } };

// Multiplayer: records whatever this player sees for `seconds` of game time (the game keeps
// running, other players act as they like), e.g. await __recordMp('coop', 12) on the host's tab.
// Pass { real: true } to time it in real seconds, so slow motion (a Skyhook) plays back slowed.
window.__recordMp = async (name, seconds = 10, { real = false } = {}) => {
  hook();
  gameClock = real ? 'real' : true; lastGrab = 0; rec = [];
  const now = () => (real ? G.rtime : G.time), end = now() + seconds;
  while (now() < end) await sleep(100);
  const frames = rec; rec = null;
  status(`Encoding ${name}…`);
  await save(await encode(frames), `${name}.gif`);
  gameClock = false;
  status('Done.');
  return frames.length;
};
