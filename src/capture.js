// Dev tool: records every alien's transformation cutscene as an animated GIF, e.g. for PR
// descriptions. Open the game with ?capture (add &mute to keep it quiet) and click the button:
// it plays each cutscene in turn and saves cutscene-<alien>.gif into ./captures when served by
// tools/devserver.py (otherwise it downloads them; add &nodownload to only preview them).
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

async function run() {
  $('capBtn').disabled = true;
  H = Math.round(W * innerHeight / innerWidth / 2) * 2;
  cvs = document.createElement('canvas'); cvs.width = W; cvs.height = H;
  ctx = cvs.getContext('2d', { willReadFrequently: true });
  const render = G.composer.render.bind(G.composer);
  G.composer.render = (...a) => { render(...a); if (rec) grab(); };

  // start the game without the robot waves
  $('title').classList.add('hidden');
  G.hud.show(true);
  G.running = true;

  for (const form of FORM_ORDER) {
    status(`Recording ${form}…`);
    const blob = await recordForm(form);
    const url = URL.createObjectURL(blob);
    const name = `cutscene-${form}.gif`;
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
  if (G.player.form !== 'boy') G.player.revert('manual');
  status('Done. The GIFs are in the captures/ folder (or your downloads).');
  $('capBtn').disabled = false;
}

$('capBtn').addEventListener('click', run);
