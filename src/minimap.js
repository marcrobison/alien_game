import { G } from './state.js';
// (a namespace import: the city's layout is read at run time, so a bigger map or a missing
// landmark export can't break this module)
import * as W from './world.js';

// HUD minimap. Camera-up: forward on screen is up on the map, so WASD (which moves relative to the
// camera) always matches the map, and the player stays in the middle. M flips to the whole city,
// north-up (north = -z), for planning a route. The streets and buildings are drawn once to an
// offscreen canvas in world metres; each draw is one transformed drawImage plus the markers.
const VIEW = 140;     // metres across the local view
const TAU = Math.PI * 2;
const list = (v) => (v == null ? [] : [].concat(v));
const FONT = '"Segoe UI", system-ui, -apple-system, Roboto, sans-serif';

export const Minimap = {
  init() {
    this.root = document.getElementById('minimap');
    this.cv = document.getElementById('mmCanvas');
    this.ctx = this.cv.getContext('2d');
    this.big = false; this.tick = 0; this.off = false;
    addEventListener('keydown', (e) => {
      if (e.code !== 'KeyM' || e.repeat || !G.running || G.paused || G.over) return;
      this.big = !this.big;
      this.root.classList.toggle('big', this.big);
      this.tick = 0;
    });
    this.build();
    return this;
  },

  // the static layer: ground, streets, park, plaza, pond, buildings (rebuilt if the building list
  // changes size)
  build() {
    const wd = G.world;
    if (!wd) return;
    const E = W.EDGE, S = Math.min(3, 2048 / (2 * E)); // px per metre, capped for a huge city
    const c = this.layer || (this.layer = document.createElement('canvas'));
    c.width = c.height = Math.ceil(2 * E * S);
    const x = c.getContext('2d');
    x.setTransform(S, 0, 0, S, E * S, E * S); // world metres, the origin in the middle, +z down
    x.fillStyle = '#1b211d'; x.fillRect(-E, -E, 2 * E, 2 * E);
    const H = W.ROAD_HALF ?? 7;
    x.fillStyle = '#3d4440';
    for (const r of list(W.ROADS)) { x.fillRect(r - H, -E, 2 * H, 2 * E); x.fillRect(-E, r - H, 2 * E, 2 * H); }
    const rect = (q) => x.fillRect(q.minX, q.minZ, q.maxX - q.minX, q.maxZ - q.minZ);
    x.fillStyle = '#2a2b24'; list(W.PLAZA).forEach(rect);
    x.fillStyle = '#1f5130'; list(W.PARK).forEach(rect);
    x.fillStyle = '#2d77b0';
    for (const p of list(W.POND)) { x.beginPath(); x.arc(p.x, p.z, p.r, 0, TAU); x.fill(); }
    // buildings: taller reads lighter, drawn low to high so towers sit on top
    x.lineWidth = 0.6; x.strokeStyle = 'rgba(0,0,0,.55)';
    for (const b of [...wd.buildings].sort((p, q) => p.h - q.h)) {
      if (b.maxX - b.minX < 3 && b.maxZ - b.minZ < 3) continue; // (small props: specks at this scale)
      const t = Math.min(1, Math.max(0, (b.h - 8) / 50));
      x.fillStyle = `hsl(145, ${8 + t * 6}%, ${30 + t * 24}%)`;
      x.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
      x.strokeRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
    }
    this.built = wd.buildings.length;
  },

  // every frame (main loop): draws at 30 Hz
  update() {
    if (!G.running || !this.layer) return;
    if (this.tick ^= 1) return;
    if (G.world.buildings.length !== this.built) this.build();
    this.draw();
  },

  draw() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const px = Math.round((this.root.clientWidth || 180) * dpr);
    if (!px) return;
    const cv = this.cv, x = this.ctx, big = this.big;
    if (cv.width !== px) cv.width = cv.height = px;
    const me = G.me || G.player, E = W.EDGE, R = px / 2, t = G.rtime || G.time || 0;
    // world (x, z) -> canvas: rotate so the view direction points up, scale, centre
    const yaw = big ? Math.PI : G.camYaw || 0;
    const k = big ? px / (2 * E * 1.04) : px / VIEW;
    const ox = big ? 0 : me.pos.x, oz = big ? 0 : me.pos.z;
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const a = -k * cs, b = -k * sn, c = k * sn, d = -k * cs;
    const tx = R - (a * ox + c * oz), ty = R - (b * ox + d * oz);
    const at = (p) => [a * p.x + c * p.z + tx, b * p.x + d * p.z + ty];
    // pull a marker that's off the map in to its edge (bosses and players stay findable)
    const pin = (q, m) => {
      if (big) return [Math.min(px - m, Math.max(m, q[0])), Math.min(px - m, Math.max(m, q[1])), q[0] < m || q[1] < m || q[0] > px - m || q[1] > px - m];
      const dx = q[0] - R, dy = q[1] - R, l = Math.hypot(dx, dy), lim = R - m;
      return l <= lim ? [q[0], q[1], false] : [R + dx / l * lim, R + dy / l * lim, true];
    };
    const inside = (q) => q[0] > -4 && q[1] > -4 && q[0] < px + 4 && q[1] < px + 4;
    const s = dpr;

    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, px, px);
    x.save();
    x.beginPath();
    if (big) x.rect(0, 0, px, px); else x.arc(R, R, R, 0, TAU);
    x.clip();
    x.fillStyle = '#0a0d0b'; x.fillRect(0, 0, px, px);
    x.setTransform(a, b, c, d, tx, ty);
    x.drawImage(this.layer, -E, -E, 2 * E, 2 * E);
    x.setTransform(1, 0, 0, 1, 0, 0);

    const mp = at(me.pos);
    if (!big) {
      // range ring, and the camera's view as a soft wedge straight up
      x.strokeStyle = 'rgba(57,255,122,.13)'; x.lineWidth = s;
      x.beginPath(); x.arc(R, R, R / 2, 0, TAU); x.stroke();
      const g = x.createRadialGradient(R, R, 0, R, R, R * 0.85);
      g.addColorStop(0, 'rgba(57,255,122,.22)'); g.addColorStop(1, 'rgba(57,255,122,0)');
      x.fillStyle = g;
      x.beginPath(); x.moveTo(R, R); x.arc(R, R, R * 0.85, -Math.PI / 2 - 0.6, -Math.PI / 2 + 0.6); x.closePath(); x.fill();
    }

    // health orbs
    x.fillStyle = '#5dff9a';
    for (const o of G.enemies.orbs) {
      if (o.life <= 0) continue;
      const q = at(o.pos);
      if (inside(q)) { x.beginPath(); x.arc(q[0], q[1], 2 * s, 0, TAU); x.fill(); }
    }
    // robots (bosses after, on top)
    const bosses = [];
    for (const e of G.enemies.list) {
      if (e.dead || e.rival != null) continue;
      if (e.bossName) { bosses.push(e); continue; }
      const q = at(e.pos);
      if (!inside(q)) continue;
      x.fillStyle = e.armored ? '#ffb04a' : '#ff3b3b';
      x.beginPath(); x.arc(q[0], q[1], (e.armored ? 3 : 2.4) * s, 0, TAU); x.fill();
    }
    const pulse = 0.5 + 0.5 * Math.sin(t * 6);
    for (const e of bosses) {
      const [bx, by, edge] = pin(at(e.pos), 10 * s);
      const sz = (edge ? 3.5 : 5) * s;
      if (e.under) {
        // burrowed: just a faint rumble where it is
        x.setLineDash([3 * s, 3 * s]); x.lineWidth = 1.5 * s;
        x.strokeStyle = `rgba(255,160,90,${0.3 + 0.3 * pulse})`;
        x.beginPath(); x.arc(bx, by, sz + (2 + 4 * pulse) * s, 0, TAU); x.stroke();
        x.setLineDash([]);
        x.fillStyle = 'rgba(255,160,90,.35)';
        x.beginPath(); x.arc(bx, by, 2 * s, 0, TAU); x.fill();
        continue;
      }
      // pulsing halo, a diamond, and its health as a ring
      x.fillStyle = `rgba(255,59,59,${0.15 + 0.2 * pulse})`;
      x.beginPath(); x.arc(bx, by, sz + (4 + 3 * pulse) * s, 0, TAU); x.fill();
      x.fillStyle = '#ff3b3b'; x.strokeStyle = '#fff'; x.lineWidth = 1.2 * s;
      x.beginPath(); x.moveTo(bx, by - sz); x.lineTo(bx + sz, by); x.lineTo(bx, by + sz); x.lineTo(bx - sz, by); x.closePath();
      x.fill(); x.stroke();
      const f = Math.max(0, Math.min(1, e.hp / (e.maxHp || 1)));
      x.lineWidth = 2 * s;
      x.strokeStyle = 'rgba(0,0,0,.6)'; x.beginPath(); x.arc(bx, by, sz + 3 * s, 0, TAU); x.stroke();
      x.strokeStyle = '#ffd27a'; x.beginPath(); x.arc(bx, by, sz + 3 * s, -Math.PI / 2, -Math.PI / 2 + f * TAU); x.stroke();
    }

    // players: an arrow along their facing
    const arrow = (px0, py0, facing, fill, sc = 1) => {
      x.save();
      x.translate(px0, py0); x.rotate(yaw - facing); x.scale(s * sc, s * sc);
      x.beginPath(); x.moveTo(0, -7); x.lineTo(5, 5); x.lineTo(0, 2.5); x.lineTo(-5, 5); x.closePath();
      x.fillStyle = fill; x.fill();
      x.lineWidth = 1.4; x.strokeStyle = 'rgba(0,0,0,.8)'; x.stroke();
      x.restore();
    };
    for (const r of G.mp?.remotes?.values?.() || []) {
      if (r.seen === false) continue;
      const [rx, ry, edge] = pin(at(r.pos), 8 * s);
      x.globalAlpha = r.down ? 0.45 : 1;
      arrow(rx, ry, r.facing, r.color, edge ? 0.75 : 0.9);
      x.globalAlpha = 1;
    }
    arrow(mp[0], mp[1], me.facing, '#ffffff');

    // north on the rim
    const nr = R - 9 * s;
    const nx = R - sn * nr, ny = R + cs * nr;
    x.font = `800 ${10 * s}px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = 3 * s; x.strokeStyle = 'rgba(0,0,0,.8)'; x.strokeText('N', nx, ny);
    x.fillStyle = '#39ff7a'; x.fillText('N', nx, ny);
    x.restore();
  },
};
