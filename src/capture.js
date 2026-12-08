// Dev tool: records every alien's transformation cutscene, or its ultimate, as an animated GIF,
// e.g. for PR descriptions. Open the game with ?capture (add &mute to keep it quiet) and click a
// button: it plays each one in turn and saves cutscene-<alien>.gif / ultimate-<alien>.gif into
// ./captures when served by tools/devserver.py (otherwise it downloads them; add &nodownload to
// only preview them). Ultimates are staged with the robots each one is best against.
// Loaded by main.js only when ?capture is in the URL.
import { GIFEncoder, quantize, applyPalette } from 'https://cdn.jsdelivr.net/npm/gifenc@1.0.3/dist/gifenc.esm.js';
import { G } from './state.js';
import { FORM_ORDER } from './watch.js';

const W = 480;         // GIF width; height follows the window's aspect ratio
const FPS = 15;
const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const panel = document.createElement('div');
panel.style.cssText = 'position:fixed;left:12px;top:12px;z-index:50;width:300px;padding:12px;background:rgba(8,12,10,.9);border:1px solid rgba(57,255,122,.5);border-radius:10px;font-size:12px;pointer-events:auto';
panel.innerHTML = '<button id="capBtn" style="margin:0;padding:10px;font-size:13px">RECORD CUTSCENE GIFS</button>' +
  '<button id="capUlt" style="margin:8px 0 0;padding:10px;font-size:13px">RECORD ULTIMATE GIFS</button>' +
  '<div id="capStatus" style="margin-top:8px;line-height:1.4">Plays each alien\'s transformation and saves cutscene-&lt;alien&gt;.gif</div>' +
  '<div id="capOut" style="max-height:70vh;overflow:auto"></div>';
document.body.appendChild(panel);
const status = (s) => { $('capStatus').textContent = s; };

let H = 270, cvs, ctx, rec = null, lastGrab = 0;

// Grab a frame straight after the composer renders (the WebGL buffer is only valid then),
// then paint the DOM overlays the cutscene uses: the flash, the letterbox bars and the title card.
function grab() {
  const now = performance.now();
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
      ctx.font = `${cs.fontWeight} ${parseFloat(cs.fontSize) * sy}px ${cs.fontFamily}`;
      ctx.letterSpacing = `${(parseFloat(cs.letterSpacing) || 0) * sy}px`;
      ctx.textBaseline = 'top';
      ctx.fillStyle = cs.color;
      ctx.shadowColor = el.id === 'cineName' ? cs.color : '#000';
      ctx.shadowBlur = el.id === 'cineName' ? 10 : 4;
      ctx.fillText(cs.textTransform === 'uppercase' ? el.textContent.toUpperCase() : el.textContent, r.left * sx, r.top * sy);
      ctx.restore();
    }
  }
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

function setup() {
  H = Math.round(W * innerHeight / innerWidth / 2) * 2;
  cvs = document.createElement('canvas'); cvs.width = W; cvs.height = H;
  ctx = cvs.getContext('2d', { willReadFrequently: true });
  if (!G.composer._capHook) {
    const render = G.composer.render.bind(G.composer);
    G.composer.render = (...a) => { render(...a); if (rec) grab(); };
    G.composer._capHook = true;
  }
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

async function run(kind, forms = FORM_ORDER) {
  $('capBtn').disabled = $('capUlt').disabled = true;
  setup();
  for (const form of forms) {
    status(`Recording ${form}${kind === 'ult' ? ' ultimate' : ''}…`);
    const blob = kind === 'ult' ? await recordUlt(form) : await recordForm(form);
    await save(blob, kind === 'ult' ? `ultimate-${form}.gif` : `cutscene-${form}.gif`);
  }
  if (G.player.form !== 'boy') G.player.revert('manual');
  if (kind === 'ult') clearStage();
  status('Done. The GIFs are in the captures/ folder (or your downloads).');
  $('capBtn').disabled = $('capUlt').disabled = false;
}

$('capBtn').addEventListener('click', () => run('cutscene'));
$('capUlt').addEventListener('click', () => run('ult'));
// for scripted runs: __capture('ult', ['quad']) records just one
window.__capture = (kind, forms) => run(kind, forms);
// step through an ultimate: __ult('quad') stages and fires it, __at(t) pauses at t seconds in, __go() resumes
window.__at = async (t) => { while (!(G.ult.active && G.ult.t >= t)) await sleep(4); G.paused = true; return G.ult.t; };
window.__go = () => { G.paused = false; };
window.__ult = async (form) => { await window.__stage(form); await sleep(1500); G.ult.charge = 1; G.ult.tryStart(); };
window.__stage = async (form) => { setup(); const P = G.player, st = STAGE[form]; if (P.form !== 'boy') P.revert('manual'); clearStage(); P.pos.set(0, 0, 22); P.facing = P.moveYaw = Math.PI; G.camYaw = Math.PI; P.transform(form); G.watch.state = 'active'; G.watch.timeLeft = 60; P.invuln = 99; for (const [type, x, d] of st.robots) { const e = G.enemies.spawn(type, x, 22 - d); e.cd = 99; } };
