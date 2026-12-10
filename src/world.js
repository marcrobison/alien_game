import * as THREE from 'three';
import { G } from './state.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { V3, rand, randInt, pick, clamp, noiseTex, boxWorldUV, canvasTex, lerp } from './util.js';
import { asphaltSet, sidewalkSet, grassSet, facadeSet, storefrontSet, detailNormal, wornRoughness, leafCard, grassCard, barkSet, waterNormal } from './textures.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { sculpt, rbox, union, sub, inter } from './sculpt.js';

// Car body sculpted as one shell: sloped windshield & rear glass, tumblehome, wheel arches,
// window openings cut through the paint so the inset glass shows through.
function carGeometries() {
  const plane = (nz, ny, z0, y0) => { const l = Math.hypot(nz, ny); return (x, y, z) => (nz * (z - z0) + ny * (y - y0)) / l; };
  const lower = rbox([0, 0.66, 0], [0.98, 0.34, 2.12], 0.2);
  const cabinBox = rbox([0, 1.18, -0.3], [0.86, 0.34, 1.35], 0.22);
  const front = plane(0.55, 0.7, 0.85, 0.95), rear = plane(-0.55, 0.45, -1.55, 0.95);
  const tumble = (x, y, z) => Math.abs(x) - (0.86 - Math.max(0, y - 1.0) * 0.3);
  const cabin = inter(0.06, inter(0.1, inter(0.1, cabinBox, front), rear), tumble);
  let shell = union(0.14, lower, cabin);
  for (const zc of [1.35, -1.35]) shell = sub(0.05, shell, (x, y, z) => Math.hypot(y - 0.38, z - zc) - 0.47);
  const sideMask = (x) => 0.56 - Math.abs(x);
  const cuts = union(0,
    inter(0.02, rbox([0, 1.27, 0.12], [1.3, 0.16, 0.38], 0.04), sideMask),
    inter(0.02, rbox([0, 1.27, -0.78], [1.3, 0.16, 0.34], 0.04), sideMask),
    inter(0.02, rbox([0, 1.24, 0.8], [0.7, 0.19, 0.6], 0.05), (x, y, z) => 0.4 - z),
    inter(0.02, rbox([0, 1.24, -1.5], [0.68, 0.17, 0.5], 0.05), (x, y, z) => z + 1.2));
  const paint = sub(0.02, shell, cuts);
  const glass = (x, y, z) => cabin(x, y, z) + 0.03;
  const B = [[-1.1, 0.2, -2.3], [1.1, 1.65, 2.3]];
  return {
    paint: sculpt(paint, B[0], B[1], 0.075, { uv: 'box', uvScale: 0.5 }),
    glass: sculpt(glass, [-1.0, 0.85, -1.9], [1.0, 1.65, 1.2], 0.075, { uv: 'box' }),
  };
}

// A 5x5 grid of roads 60 m apart; the outermost blocks run 60 m past the last road to the city's
// edge. Everything below (blocks, props, spawns, bounds) derives from these.
export const ROADS = [-120, -60, 0, 60, 120];
export const ROAD_HALF = 7;
const CITY = ROADS[ROADS.length - 1] + 60;   // where the outer blocks end
export const EDGE = CITY - 2;                // how far anything may go
// block extents between (and beyond) the roads, on either axis
export const SPANS = [[-CITY, ROADS[0] - ROAD_HALF], ...ROADS.slice(1).map((r, i) => [ROADS[i] + ROAD_HALF, r - ROAD_HALF]), [ROADS[ROADS.length - 1] + ROAD_HALF, CITY]];
const blk = (i, j) => ({ minX: SPANS[i][0], maxX: SPANS[i][1], minZ: SPANS[j][0], maxZ: SPANS[j][1] });
export const PARK = blk(3, 3);               // the pond park, just off the centre
export const PLAZA = blk(2, 2);
export const PARK2 = blk(1, 4);              // a wooded park with a monument, out west
export const LOT = blk(4, 1);                // a parking lot
export const YARD = blk(1, 1);               // a gravel construction yard
export const PARKS = [PARK, PARK2];
const DOWNTOWN = [blk(4, 3), blk(4, 4)];     // the tall towers
export const POND = { x: 30, z: 30, r: 7.5 };
export const GRAVEL = { minX: -51, maxX: -37, minZ: -25, maxZ: -9 };

// Explicit back faces (instead of DoubleSide, which flips our custom normals and darkens cards)
function twoSided(g) {
  const b = g.clone(), idx = b.index.array;
  for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  return mergeGeometries([g, b]);
}
const inRect = (x, z, r, m = 0) => x >= r.minX - m && x <= r.maxX + m && z >= r.minZ - m && z <= r.maxZ + m;
const inPark = (x, z, m = 0) => PARKS.some((p) => inRect(x, z, p, m));
// a box's faces (from toNonIndexed, so group ranges are vertex ranges) as one geometry
function pickFaces(g, groups) {
  const out = new THREE.BufferGeometry();
  for (const k of ['position', 'normal', 'uv']) {
    const a = g.attributes[k], n = a.itemSize, arr = [];
    for (const q of groups) arr.push(...a.array.subarray(q.start * n, (q.start + q.count) * n));
    out.setAttribute(k, new THREE.Float32BufferAttribute(arr, n));
  }
  return out;
}
const nearRoad = (v) => ROADS.some((r) => Math.abs(v - r) < ROAD_HALF + 2);
const _tv = new V3();
const CAR_COLORS = [0xc0392b, 0x2e86de, 0xf1c40f, 0xecf0f1, 0x27ae60, 0x8e44ad, 0x34495e, 0xe67e22, 0x16a085];

export class World {
  constructor(scene) {
    this.scene = scene;
    this.buildings = [];   // {minX,maxX,minZ,maxZ,h,mesh}
    this.cars = [];
    this.barriers = [];
    this.hydrants = [];
    this.trees = [];       // circle colliders {x,z,r,h}; real trees also carry parts/ranges so Quadbrute can uproot them
    this.loose = [];       // uprooted trees: held, flying or lying felled in the street
    this.fires = [];
    this.zones = [];       // puddles / oil
    this.raining = false;
    this.build();
    // network names for the things players pick up, throw and wreck (the city is built from a
    // fixed seed, so these line up on every machine in a multiplayer game)
    this.treeById = new Map();
    this.trees.forEach((t, i) => { if (t.parts) { t.id = i; t.netRef = ['T', i]; this.treeById.set(i, t); } });
    this.cars.forEach((c, i) => { c.netRef = ['C', i]; });
    this.barriers.forEach((b, i) => { b.netRef = ['B', i]; });
  }

  // ------------------------------------------------------------------ build
  build() {
    const S = this.scene;
    // Ground (asphalt): albedo + normal + roughness with glossy puddles
    const A = asphaltSet();
    // (out past the skyline ring, so the street never ends in view: 20 m per texture tile)
    const GS = 1000;
    for (const t of [A.map, A.normalMap, A.roughnessMap]) t.repeat.set(GS / 20, GS / 20);
    this.asphaltMat = new THREE.MeshStandardMaterial({ map: A.map, normalMap: A.normalMap, roughnessMap: A.roughnessMap, roughness: 1, normalScale: new THREE.Vector2(0.55, 0.55), envMapIntensity: 1.2 });
    this.asphalt = A;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(GS, GS).rotateX(-Math.PI / 2), this.asphaltMat);
    ground.receiveShadow = true;
    S.add(ground);

    // Lane markings + crosswalks
    const dashGeo = new THREE.PlaneGeometry(0.15, 3).rotateX(-Math.PI / 2);
    const paintTex = noiseTex('#d6c25e', ['#a89a50', '#e8d880', '#7a7050'], 900, 64, 0.6);
    const dashMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: paintTex, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -1 });
    const dashes = [];
    for (const r of ROADS) {
      for (let t = -EDGE; t < EDGE; t += 7) {
        if (ROADS.some((q) => Math.abs(t - q) < ROAD_HALF + 1)) continue;
        dashes.push([r, t, 0], [t, r, Math.PI / 2]);
      }
    }
    const dashIM = new THREE.InstancedMesh(dashGeo, dashMat, dashes.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s1 = new V3(1, 1, 1);
    dashes.forEach(([x, z, ry], i) => {
      q.setFromEuler(new THREE.Euler(0, ry, 0));
      dashIM.setMatrixAt(i, m4.compose(new V3(x, 0.012, z), q, s1));
    });
    dashIM.receiveShadow = true;
    S.add(dashIM);
    const zebra = [];
    for (const rx of ROADS) for (const rz of ROADS) {
      for (let k = -5; k <= 5; k += 1.6) {
        zebra.push([rx + k, rz + ROAD_HALF + 1.5, 0], [rx + k, rz - ROAD_HALF - 1.5, 0]);
        zebra.push([rx + ROAD_HALF + 1.5, rz + k, Math.PI / 2], [rx - ROAD_HALF - 1.5, rz + k, Math.PI / 2]);
      }
    }
    const zGeo = new THREE.PlaneGeometry(0.8, 2.6).rotateX(-Math.PI / 2);
    const zIM = new THREE.InstancedMesh(zGeo, new THREE.MeshStandardMaterial({ map: noiseTex('#c9cbcc', ['#8a8c8e', '#e8e8e8', '#6a6a6a'], 900, 64, 0.7), roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -1 }), zebra.length);
    zebra.forEach(([x, z, ry], i) => {
      q.setFromEuler(new THREE.Euler(0, ry, 0));
      zIM.setMatrixAt(i, m4.compose(new V3(x, 0.012, z), q, s1));
    });
    zIM.receiveShadow = true;
    S.add(zIM);

    // Block slabs: tiled concrete sidewalks, a grass park, granite curbs
    const SW = sidewalkSet(), GR = grassSet();
    const slabMat = new THREE.MeshStandardMaterial({ map: SW.map, normalMap: SW.normalMap, roughnessMap: SW.roughnessMap, roughness: 1 });
    const grassMat = new THREE.MeshStandardMaterial({ map: GR.map, normalMap: GR.normalMap, roughness: 0.95, color: 0xdddddd });
    this.curbMat = new THREE.MeshStandardMaterial({ map: SW.map, normalMap: SW.normalMap, roughness: 0.75, color: 0xb8b6b0 });
    const N = SPANS.length;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const [x0, x1] = SPANS[i], [z0, z1] = SPANS[j];
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const isPark = inPark(cx, cz);
      const w = x1 - x0, d = z1 - z0;
      const slab = new THREE.Mesh(boxWorldUV(new THREE.BoxGeometry(w, 0.05, d), w, 0.05, d, isPark ? 6 : 4), isPark ? grassMat : slabMat);
      slab.position.set(cx, 0.025, cz);
      slab.receiveShadow = true;
      this.addStatic(slab);
      this.addCurbs(x0, x1, z0, z1);
      if (isPark || [PLAZA, LOT, YARD].some((r) => inRect(cx, cz, r))) continue;
      // the outer ring frames the city with tall blocks; the four round the middle stay low and
      // open; downtown towers; the rest a mix
      const kind = i === 0 || j === 0 || i === N - 1 || j === N - 1 ? 'outer'
        : DOWNTOWN.some((r) => inRect(cx, cz, r)) ? 'downtown'
        : (i === 2 || i === 3) && (j === 2 || j === 3) ? 'inner' : 'mid';
      this.fillBlock(x0, x1, z0, z1, kind);
    }
    this.addSkyline();
    this.addTrafficLights();

    // Gravel lot in the plaza
    const gravelTex = noiseTex('#7a7064', ['#968a7a', '#5a5248', '#b0a492', '#4a443c'], 9000, 256, 0.9);
    gravelTex.repeat.set(4, 4);
    const gravel = new THREE.Mesh(new THREE.PlaneGeometry(GRAVEL.maxX - GRAVEL.minX, GRAVEL.maxZ - GRAVEL.minZ).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: gravelTex, roughness: 1 }));
    gravel.position.set((GRAVEL.minX + GRAVEL.maxX) / 2, 0.055, (GRAVEL.minZ + GRAVEL.maxZ) / 2);
    gravel.receiveShadow = true;
    S.add(gravel);

    // Plaza monument (cover)
    this.addBuilding(-31, -29, -31, -29, 4, new THREE.MeshStandardMaterial({ color: 0x9a948a, roughness: 0.7 }), true);
    const statue = new THREE.Mesh(new THREE.IcosahedronGeometry(1.4, 0), new THREE.MeshStandardMaterial({ color: 0x5e8a7a, metalness: 0.6, roughness: 0.35, flatShading: true }));
    statue.position.set(-30, 5.4, -30); statue.castShadow = true; S.add(statue);

    this.buildLot();
    this.buildYard();
    this.buildPark();
    this.buildProps();
    this.mergeStatic();
    this.buildPapers();
    this.buildRain();
  }

  addStatic(m) { (this.statics = this.statics || []).push(m); }
  // Bake static props into one mesh per material to save draw calls.
  mergeStatic() {
    const byMat = new Map();
    for (const m of this.statics) {
      m.updateMatrixWorld(true);
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
      g.applyMatrix4(m.matrixWorld);
      const key = m.material.uuid + (m.castShadow ? 's' : '') + (m.receiveShadow ? 'r' : '');
      if (!byMat.has(key)) byMat.set(key, { mat: m.material, cast: m.castShadow, recv: m.receiveShadow, geos: [], owners: [] });
      byMat.get(key).geos.push(g);
      byMat.get(key).owners.push(m.userData.tree ? m : null);
    }
    for (const { mat, cast, recv, geos, owners } of byMat.values()) {
      const merged = mergeGeometries(geos, false);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = cast; mesh.receiveShadow = recv;
      this.scene.add(mesh);
      // every piece is non-indexed, so the merge just concatenates vertices: remember where each
      // tree's vertices landed, so uprooting it can collapse them out of the batch
      let off = 0;
      geos.forEach((g, i) => {
        const n = g.attributes.position.count;
        const o = owners[i];
        if (o) { const t = o.userData.tree; (t.ranges = t.ranges || []).push({ mesh, start: off, count: n, canopy: !!o.userData.canopy }); }
        off += n;
      });
    }
    this.statics = [];
  }

  initFacades() {
    if (this.facades) return;
    const mk = (style, seed, rough = 1) => {
      const T = facadeSet(style, seed);
      return new THREE.MeshStandardMaterial({ map: T.map, normalMap: T.normalMap, roughnessMap: T.roughnessMap, metalnessMap: T.metalnessMap,
        roughness: rough, metalness: 1, emissiveMap: T.emissiveMap, emissive: 0xffd2a0, emissiveIntensity: 0.9 });
    };
    this.facades = [mk('brick', 1), mk('brick', 2), mk('concrete', 3), mk('glass', 4), mk('stone', 5), mk('concrete', 6)];
    const A = this.asphalt;
    const cl = (t, r) => { const c = t.clone(); c.repeat.set(r, r); c.needsUpdate = true; return c; };
    this.roofMat = new THREE.MeshStandardMaterial({ map: cl(A.map, 0.8), normalMap: cl(A.normalMap, 0.8), roughnessMap: cl(A.roughnessMap, 0.8), roughness: 1, color: 0x9a9a9a });
    this.ledgeMat = new THREE.MeshStandardMaterial({ map: this.curbMat.map, normalMap: this.curbMat.normalMap, color: 0x8d8a84, roughness: 0.8 });
    this.shops = [];
    for (let k = 0; k < 8; k++) {
      const T = storefrontSet(k + 1);
      const m = new THREE.MeshStandardMaterial({ map: T.map, normalMap: T.normalMap, roughnessMap: T.roughnessMap, metalnessMap: T.metalnessMap, metalness: 1, roughness: 1,
        emissiveMap: T.emissiveMap, emissive: 0xffffff, emissiveIntensity: 1.3, polygonOffset: true, polygonOffsetFactor: -2 });
      m.userData.hue = T.hue;
      this.shops.push(m);
    }
    this.awnings = [0, 120, 200, 350].map((h) => new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(h / 360, 0.55, 0.3), roughness: 0.85, side: THREE.DoubleSide }));
  }

  // kind: 'outer' (tall, framing the city), 'inner' (low, round the middle), 'mid' (a mix, some
  // rows of narrow low-rises) or 'downtown' (towers)
  fillBlock(x0, x1, z0, z1, kind) {
    this.initFacades();
    const inset = 2.5, gap = 5;
    const ix0 = x0 + inset, ix1 = x1 - inset, iz0 = z0 + inset, iz1 = z1 - inset;
    const mx = (ix0 + ix1) / 2 + rand(-4, 4), mz = (iz0 + iz1) / 2 + rand(-4, 4);
    const one = { inner: 0.25, mid: 0.2, downtown: 0.35, outer: 0 }[kind];
    if (Math.random() < one) {
      this.addSnapped(ix0 + 2, ix1 - 2, iz0 + 2, iz1 - 2, kind === 'downtown' ? rand(56, 76) : rand(30, 48));
      return;
    }
    if (kind === 'mid' && Math.random() < 0.35) {
      // two rows of three narrow low-rises either side of a back alley
      const alongX = Math.random() < 0.5, [a0, a1, b0, b1] = alongX ? [ix0, ix1, iz0, iz1] : [iz0, iz1, ix0, ix1];
      const m = (b0 + b1) / 2, step = (a1 - a0 + gap) / 3;
      for (let k = 0; k < 3; k++) for (const [c0, c1] of [[b0, m - gap / 2], [m + gap / 2, b1]]) {
        const s0 = a0 + k * step, s1 = s0 + step - gap;
        if (alongX) this.addSnapped(s0, s1, c0, c1, rand(8, 20)); else this.addSnapped(c0, c1, s0, s1, rand(8, 20));
      }
      return;
    }
    const lots = [[ix0, mx - gap / 2, iz0, mz - gap / 2], [mx + gap / 2, ix1, iz0, mz - gap / 2], [ix0, mx - gap / 2, mz + gap / 2, iz1], [mx + gap / 2, ix1, mz + gap / 2, iz1]];
    const hr = { outer: [24, 62], inner: [10, 34], mid: [12, 44], downtown: [36, 72] }[kind];
    let empty = 0;
    for (const [a, b, c, d] of lots) {
      if (empty < 1 && kind !== 'downtown' && Math.random() < 0.18) { empty++; this.addAlleyStuff(a, b, c, d); continue; }
      this.addSnapped(a, b, c, d, rand(hr[0], hr[1]));
    }
  }
  // Snap footprint and height to the 4 m facade bay so windows never get cut.
  addSnapped(a, b, c, d, h) {
    const cx = (a + b) / 2, cz = (c + d) / 2;
    const w = Math.max(8, Math.floor((b - a) / 4) * 4), dd = Math.max(8, Math.floor((d - c) / 4) * 4);
    h = Math.max(8, Math.round(h / 4) * 4);
    return this.addBuilding(cx - w / 2, cx + w / 2, cz - dd / 2, cz + dd / 2, h, pick(this.facades));
  }

  addBuilding(minX, maxX, minZ, maxZ, h, sideMat, plain = false) {
    const w = maxX - minX, d = maxZ - minZ;
    const geo = boxWorldUV(new THREE.BoxGeometry(w, h, d), w, h, d, plain ? 4 : 16);
    const mats = plain ? sideMat : [sideMat, sideMat, this.roofMat, this.roofMat, sideMat, sideMat];
    const mesh = new THREE.Mesh(geo, mats);
    mesh.position.set((minX + maxX) / 2, h / 2, (minZ + maxZ) / 2);
    mesh.castShadow = true; mesh.receiveShadow = true;
    // Baked into the static batch (one draw per facade material for the whole city, instead of
    // six per building); b.mesh stays as a placed but unrendered reference.
    if (plain) this.addStatic(mesh);
    else {
      const g = geo.toNonIndexed();
      for (const [m, keep] of [[sideMat, (q) => q.materialIndex !== 2 && q.materialIndex !== 3], [this.roofMat, (q) => q.materialIndex === 2]]) {
        const part = new THREE.Mesh(pickFaces(g, g.groups.filter(keep)), m);
        part.position.copy(mesh.position); part.castShadow = true; part.receiveShadow = true;
        this.addStatic(part);
      }
    }
    const b = { minX, maxX, minZ, maxZ, h, mesh };
    this.buildings.push(b);
    if (!plain) {
      const cx = mesh.position.x, cz = mesh.position.z;
      // parapet: four thin walls rather than a slab
      const pw = 0.35, ph = 1.1;
      for (const [sx, sz, lx, lz] of [[0, -1, w + pw * 2, pw], [0, 1, w + pw * 2, pw], [-1, 0, pw, d], [1, 0, pw, d]]) {
        const lw = new THREE.Mesh(boxWorldUV(new THREE.BoxGeometry(lx, ph, lz), lx, ph, lz, 4), this.ledgeMat);
        lw.position.set(cx + sx * (w / 2 + pw / 2), h + ph / 2, cz + sz * (d / 2 + pw / 2));
        lw.castShadow = true; lw.receiveShadow = true;
        this.addStatic(lw);
      }
      // cornice band between ground floor and the rest
      const cb = new THREE.Mesh(boxWorldUV(new THREE.BoxGeometry(w + 0.3, 0.35, d + 0.3), w, 0.35, d, 4), this.ledgeMat);
      cb.position.set(cx, 4.7, cz); cb.castShadow = true; cb.receiveShadow = true;
      this.addStatic(cb);
      this.acMat = this.acMat || new THREE.MeshStandardMaterial({ color: 0x9a9ca0, metalness: 0.7, roughness: 0.45, normalMap: detailNormal('metal'), roughnessMap: wornRoughness(256, 0.5) });
      for (let k = 0; k < randInt(1, 4); k++) {
        const ac = new THREE.Mesh(new THREE.BoxGeometry(rand(1.5, 3), rand(1, 2), rand(1.5, 3)), this.acMat);
        ac.position.set(rand(minX + 2, maxX - 2), h + 0.6, rand(minZ + 2, maxZ - 2));
        ac.castShadow = true;
        this.addStatic(ac);
      }
      if (Math.random() < 0.4) { // water tower / stair bulkhead
        const bh = new THREE.Mesh(boxWorldUV(new THREE.BoxGeometry(3, 3, 3), 3, 3, 3, 4), this.ledgeMat);
        bh.position.set(rand(minX + 2.5, maxX - 2.5), h + 1.5, rand(minZ + 2.5, maxZ - 2.5)); bh.castShadow = true;
        this.addStatic(bh);
      }
      this.addStorefronts(minX, maxX, minZ, maxZ);
    }
    return b;
  }

  // Ground-floor shops: 8 m bays with signs, lit windows and awnings on every face.
  addStorefronts(minX, maxX, minZ, maxZ) {
    const H = 4.5, off = 0.04;
    const faces = [
      { len: maxX - minX, o: [minX, minZ - off], dir: [1, 0], ry: Math.PI },
      { len: maxX - minX, o: [maxX, maxZ + off], dir: [-1, 0], ry: 0 },
      { len: maxZ - minZ, o: [minX - off, maxZ], dir: [0, -1], ry: -Math.PI / 2 },
      { len: maxZ - minZ, o: [maxX + off, minZ], dir: [0, 1], ry: Math.PI / 2 },
    ];
    // planes face +z by default; ry rotates them outward
    for (const f of faces) {
      const n = Math.floor(f.len / 8);
      const margin = (f.len - n * 8) / 2;
      for (let k = 0; k < n; k++) {
        if (Math.random() < 0.15) continue; // leave a plain bay now and then
        const t = margin + k * 8 + 4;
        // right-to-left along the face as seen from outside
        const x = f.o[0] + f.dir[0] * t, z = f.o[1] + f.dir[1] * t;
        const mat = pick(this.shops);
        const pl = new THREE.Mesh(new THREE.PlaneGeometry(8, H), mat);
        pl.position.set(x, H / 2 + 0.05, z); pl.rotation.y = f.ry;
        pl.receiveShadow = true;
        this.addStatic(pl);
        if (Math.random() < 0.55) {
          const aw = new THREE.Mesh(new THREE.PlaneGeometry(7.4, 1.6), pick(this.awnings));
          const nx = Math.sin(f.ry), nz = Math.cos(f.ry);
          aw.position.set(x + nx * 0.7, H - 0.55, z + nz * 0.7);
          aw.rotation.set(0, f.ry, 0, 'YXZ'); aw.rotateX(-1.0);
          aw.castShadow = true; aw.receiveShadow = true;
          this.addStatic(aw);
        }
      }
    }
  }

  addCurbs(x0, x1, z0, z1) {
    const h = 0.16, t = 0.3;
    for (const [cx, cz, lx, lz] of [[(x0 + x1) / 2, z0, x1 - x0 + t, t], [(x0 + x1) / 2, z1, x1 - x0 + t, t], [x0, (z0 + z1) / 2, t, z1 - z0], [x1, (z0 + z1) / 2, t, z1 - z0]]) {
      const c = new THREE.Mesh(boxWorldUV(new THREE.BoxGeometry(lx, h, lz), lx, h, lz, 4), this.curbMat);
      c.position.set(cx, h / 2, cz); c.receiveShadow = true;
      this.addStatic(c);
    }
  }

  // Distant city ring: no collision, no shadows, fades into the haze.
  addSkyline() {
    this.initFacades();
    for (let k = 0; k < 130; k++) {
      const a = (k / 130) * Math.PI * 2 + rand(-0.015, 0.015), r = rand(CITY + 50, CITY + 150);
      const w = randInt(3, 7) * 4, d = randInt(3, 7) * 4, h = randInt(8, 30) * 4;
      const m = new THREE.Mesh(boxWorldUV(new THREE.BoxGeometry(w, h, d), w, h, d, 16), pick(this.facades));
      m.position.set(Math.cos(a) * r, h / 2, Math.sin(a) * r);
      m.rotation.y = -a;
      this.addStatic(m);
    }
  }

  addTrafficLights() {
    const metal = new THREE.MeshStandardMaterial({ color: 0x2e3236, metalness: 0.8, roughness: 0.45, roughnessMap: wornRoughness(256, 0.5) });
    const red = new THREE.MeshStandardMaterial({ color: 0x300000, emissive: 0xff2a10, emissiveIntensity: 3 });
    const green = new THREE.MeshStandardMaterial({ color: 0x002010, emissive: 0x20ff80, emissiveIntensity: 3 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.4 });
    for (const rx of ROADS) for (const rz of ROADS) {
      for (const [sx, sz] of [[1, -1], [-1, 1]]) {
        const x = rx + sx * (ROAD_HALF + 1.2), z = rz + sz * (ROAD_HALF + 1.2);
        if (inPark(x, z)) continue;
        const part = this.poleProp(x, z, 'signal', 5.6, 7);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 5.6, 8), metal);
        pole.position.set(x, 2.8, z); pole.castShadow = true; part(pole);
        // mast arm over the road along x
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 5, 6).rotateZ(Math.PI / 2), metal);
        arm.position.set(x - sx * 2.5, 5.4, z); arm.castShadow = true; part(arm);
        for (const [hx, hz, ry] of [[x - sx * 4.6, z, sz > 0 ? 0 : Math.PI], [x, z - sz * 0.35, sz > 0 ? Math.PI : 0]]) {
          const hy = hx === x ? 3.4 : 4.6;
          const box = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.2, 0.36), dark);
          box.position.set(hx, hy, hz); box.rotation.y = ry; box.castShadow = true; part(box);
          const nz = Math.cos(ry), nx = Math.sin(ry);
          const lit = Math.random() < 0.5;
          for (const [dy, m] of [[0.36, lit ? red : dark], [-0.36, lit ? dark : green]]) {
            const l = new THREE.Mesh(new THREE.CircleGeometry(0.12, 12), m);
            l.position.set(hx + nx * 0.19, hy + dy, hz + nz * 0.19); l.rotation.y = ry;
            part(l);
          }
        }
      }
    }
  }

  // A street lamp or a traffic light Quadbrute can rip up and wield like a tree: it goes into
  // this.trees (a thin circle collider of kind 'tree', so it's treated like one everywhere) with
  // prop saying what it really is. Returns part(mesh), which bakes a mesh in as one of its pieces.
  poleProp(x, z, prop, h, hp) {
    const t = { x, z, r: 0.2, h, kind: 'tree', prop, parts: [], hp, top: h * 0.85, crown: 0.4 };
    this.trees.push(t);
    return (m) => { m.userData.tree = t; t.parts.push(m); this.addStatic(m); };
  }
  propName(t) { return { tree: 'tree', lamp: 'lamp post', signal: 'traffic light' }[t.prop || 'tree']; }

  addAlleyStuff(a, b, c, d) {
    // empty lot: a burning dumpster sometimes, or crates
    const cx = (a + b) / 2, cz = (c + d) / 2;
    if (!this._dumpsters) this._dumpsters = 0;
    if (this._dumpsters < 3) { this._dumpsters++; this.addDumpster(cx, cz, true); }
    else this.addDumpster(cx + rand(-3, 3), cz + rand(-3, 3), false);
  }

  addDumpster(x, z, burning) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.3, 1.5), new THREE.MeshStandardMaterial({ color: 0x2f5a3a, roughness: 0.6, metalness: 0.4 }));
    body.position.y = 0.65; body.castShadow = true; g.add(body);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.1, 0.8), new THREE.MeshStandardMaterial({ color: 0x1e3a26 }));
    lid.position.set(0, 1.45, -0.6); lid.rotation.x = -0.9; g.add(lid);
    g.position.set(x, 0, z);
    this.scene.add(g);
    this.buildings.push({ minX: x - 1.2, maxX: x + 1.2, minZ: z - 0.75, maxZ: z + 0.75, h: 1.3, mesh: g, small: true });
    if (burning) this.addFire(new V3(x, 1.3, z), 1, 1.2, null);
  }

  // A parking lot: an asphalt apron with painted bays, two rows of parked cars (all grabbable,
  // throwable, burnable) and an attendant's booth.
  buildLot() {
    const L = LOT, w = L.maxX - L.minX - 2, d = L.maxZ - L.minZ - 2, cx = (L.minX + L.maxX) / 2, cz = (L.minZ + L.maxZ) / 2;
    const A = this.asphalt, cl = (t) => { const c = t.clone(); c.repeat.set(w / 20, d / 20); c.needsUpdate = true; return c; };
    const pave = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: cl(A.map), normalMap: cl(A.normalMap), roughnessMap: cl(A.roughnessMap), roughness: 1, color: 0xbcbcbc }));
    pave.position.set(cx, 0.052, cz); pave.receiveShadow = true;
    this.addStatic(pave);
    const lineMat = new THREE.MeshStandardMaterial({ color: 0xe8e8e2, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -1 });
    const lineGeo = new THREE.PlaneGeometry(0.15, 5).rotateX(-Math.PI / 2);
    const rows = [cz - 11, cz + 11], bay = 3.6, n = 9, x0 = cx - (n * bay) / 2;
    for (const rz of rows) {
      for (let k = 0; k <= n; k++) {
        const l = new THREE.Mesh(lineGeo, lineMat); l.position.set(x0 + k * bay, 0.06, rz); l.receiveShadow = true;
        this.addStatic(l);
      }
      for (let k = 0; k < n; k++) if (Math.random() < 0.45) this.addCar(x0 + (k + 0.5) * bay, rz, Math.random() < 0.5 ? 0 : Math.PI, pick(CAR_COLORS));
    }
    // the attendant's booth, in the corner by the outer road
    this.addBuilding(L.maxX - 7, L.maxX - 3.5, L.minZ + 3, L.minZ + 6.5, 3, new THREE.MeshStandardMaterial({ color: 0xd8c9a0, roughness: 0.7 }), true);
  }

  // A construction yard: loose gravel (no grip for Velocirazor), stacks of crates to climb and
  // hide behind, skips and a fence of barricades.
  buildYard() {
    const Y = YARD, cx = (Y.minX + Y.maxX) / 2, cz = (Y.minZ + Y.maxZ) / 2, w = Y.maxX - Y.minX - 2, d = Y.maxZ - Y.minZ - 2;
    const tex = noiseTex('#6e6458', ['#8a7e6c', '#4e4840', '#a29682', '#3e3a34'], 9000, 256, 0.9);
    tex.repeat.set(w / 12, d / 12);
    const gravel = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
    gravel.position.set(cx, 0.055, cz); gravel.receiveShadow = true;
    this.addStatic(gravel);
    const crate = new THREE.MeshStandardMaterial({ map: noiseTex('#8a6a42', ['#6a4e2e', '#a8885a', '#4a3620'], 2500, 128, 0.6), roughness: 0.85 });
    const skips = [[Y.maxX - 5, Y.maxZ - 4], [Y.minX + 5, Y.maxZ - 4]];
    for (const [x, z] of skips) this.addDumpster(x, z, false);
    const placed = skips.map(([x, z]) => ({ x, z, sx: 2.4, sz: 1.5 }));
    for (let tries = 0; placed.length < 11 && tries < 200; tries++) {
      const sx = pick([2.4, 4.8]), sz = pick([2.4, 4.8, 7.2]), h = pick([2.4, 2.4, 4.8]); // (under 6 m: no windows to shatter)
      const x = rand(Y.minX + 4 + sx / 2, Y.maxX - 4 - sx / 2), z = rand(Y.minZ + 4 + sz / 2, Y.maxZ - 4 - sz / 2);
      if (placed.some((p) => Math.abs(p.x - x) < (p.sx + sx) / 2 + 3 && Math.abs(p.z - z) < (p.sz + sz) / 2 + 3)) continue;
      placed.push({ x, z, sx, sz });
      this.addBuilding(x - sx / 2, x + sx / 2, z - sz / 2, z + sz / 2, h, crate, true);
    }
    // barricades along the two street sides, gaps left to get in
    for (const t of [-15, -10, 10, 15]) { this.addBarrier(cx + t, Y.maxZ - 1.2, 0); this.addBarrier(Y.maxX - 1.2, cz + t, Math.PI / 2); }
  }

  buildPark() {
    const S = this.scene;
    // Pond
    const rim = new THREE.Mesh(new THREE.TorusGeometry(POND.r + 0.2, 0.45, 8, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x9c968c, roughness: 0.8 }));
    rim.position.set(POND.x, 0.15, POND.z); rim.receiveShadow = true; S.add(rim);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(POND.r, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x1b3a40 }));
    floor.position.set(POND.x, 0.06, POND.z); S.add(floor);
    this.waterNrm = waterNormal(); this.waterNrm.repeat.set(3, 3);
    this.waterMat = new THREE.MeshPhysicalMaterial({ color: 0x1d4a58, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.86, emissive: 0x06202c,
      normalMap: this.waterNrm, normalScale: new THREE.Vector2(0.35, 0.35), ior: 1.33, specularIntensity: 1, envMapIntensity: 1.4 });
    const water = new THREE.Mesh(new THREE.CircleGeometry(POND.r, 48).rotateX(-Math.PI / 2), this.waterMat);
    water.position.set(POND.x, 0.24, POND.z); S.add(water);
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 1.1, 1.6, 10), new THREE.MeshStandardMaterial({ color: 0xa8a296, roughness: 0.7 }));
    ped.position.set(POND.x, 0.8, POND.z); ped.castShadow = true; S.add(ped);
    this.trees.push({ x: POND.x, z: POND.z, r: 1.2, h: 1.6 });

    // Trees: bark trunk + branches, canopy of alpha-tested leaf cards with spherical normals
    const bark = barkSet();
    const trunkMat = new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughness: 0.95 });
    const leafMats = [1, 2, 3].map((k) => new THREE.MeshStandardMaterial({ map: leafCard(k), alphaTest: 0.45, alphaToCoverage: true, roughness: 0.75,
      color: new THREE.Color().setHSL(0.25 + k * 0.01, 0.25, 0.75) }));
    const addTree = (x, z) => {
      // the tree's meshes are baked into the static batch like any prop; tree.parts keeps the
      // originals so uproot() can rebuild it as a live object (see mergeStatic / uproot)
      const tree = { x, z, r: 0.5, h: 5, kind: 'tree', prop: 'tree', parts: [], hp: 6 };
      const part = (m) => { m.userData.tree = tree; tree.parts.push(m); this.addStatic(m); };
      const th = rand(2.6, 3.4), sc = rand(0.85, 1.2);
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.16 * sc, 0.3 * sc, th, 8, 1).translate(0, th / 2, 0), trunkMat);
      t.position.set(x, 0, z); t.castShadow = true; part(t);
      for (let k = 0; k < 3; k++) {
        const br = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.11, 1.8, 5).translate(0, 0.9, 0), trunkMat);
        br.position.set(x, th - 0.4 - k * 0.3, z); br.rotation.set(rand(0.5, 0.9), k * 2.1 + rand(-0.3, 0.3), 0, 'YXZ');
        br.castShadow = true; part(br);
      }
      const cy = th + 1.4 * sc, R = 2.1 * sc;
      const cards = [];
      for (let k = 0; k < 34; k++) {
        const u = rand(-1, 1), ph = rand(0, 6.283), rr = Math.cbrt(rand(0.15, 1)) * R, sq = Math.sqrt(1 - u * u);
        const px = Math.cos(ph) * sq * rr, py = u * rr * 0.8, pz = Math.sin(ph) * sq * rr;
        const g = new THREE.PlaneGeometry(1.7 * sc, 1.7 * sc);
        g.rotateZ(rand(0, 6.28)); g.rotateX(rand(-1.2, 1.2)); g.rotateY(rand(0, 6.28));
        g.translate(px, py, pz);
        // spherical normals: the canopy shades like a soft volume, not random cards
        const pos = g.attributes.position, nrm = g.attributes.normal;
        for (let i = 0; i < pos.count; i++) { const v = new V3(pos.getX(i), pos.getY(i) * 1.2, pos.getZ(i)).normalize(); nrm.setXYZ(i, v.x, v.y, v.z); }
        cards.push(twoSided(g));
      }
      const canopy = new THREE.Mesh(mergeGeometries(cards), pick(leafMats));
      canopy.position.set(x, cy, z); canopy.castShadow = true; canopy.receiveShadow = true;
      canopy.userData.canopy = true; // (burns away: see charTree)
      part(canopy);
      tree.top = cy; tree.crown = R;
      this.trees.push(tree);
    };
    for (let k = 0; k < 16; k++) {
      let x, z;
      do { x = rand(PARK.minX + 3, PARK.maxX - 3); z = rand(PARK.minZ + 3, PARK.maxZ - 3); } while (Math.hypot(x - POND.x, z - POND.z) < POND.r + 4);
      addTree(x, z);
    }
    // the west park: a stone monument on a low plinth (both solid: climb, stand, take cover) in a
    // clearing, ringed by benches, with clumps of trees round the edges
    const M2 = { x: (PARK2.minX + PARK2.maxX) / 2, z: (PARK2.minZ + PARK2.maxZ) / 2 };
    const stone = new THREE.MeshStandardMaterial({ color: 0xa39d92, roughness: 0.75, map: this.curbMat.map, normalMap: this.curbMat.normalMap });
    this.addBuilding(M2.x - 5, M2.x + 5, M2.z - 5, M2.z + 5, 0.8, stone, true);
    this.addBuilding(M2.x - 1, M2.x + 1, M2.z - 1, M2.z + 1, 11, stone, true);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(1.25, 2.2, 4).rotateY(Math.PI / 4), stone);
    cap.position.set(M2.x, 12.1, M2.z); cap.castShadow = true; this.addStatic(cap);
    for (let c = 0; c < 6; c++) {
      const cx = rand(PARK2.minX + 6, PARK2.maxX - 6), cz = rand(PARK2.minZ + 6, PARK2.maxZ - 6);
      if (Math.hypot(cx - M2.x, cz - M2.z) < 13) { c--; continue; }
      for (let k = 0; k < 4; k++) {
        const x = clamp(cx + rand(-4, 4), PARK2.minX + 2.5, PARK2.maxX - 2.5), z = clamp(cz + rand(-4, 4), PARK2.minZ + 2.5, PARK2.maxZ - 2.5);
        if (Math.hypot(x - M2.x, z - M2.z) > 11 && !this.trees.some((t) => Math.hypot(t.x - x, t.z - z) < 2.6)) addTree(x, z);
      }
    }
    // street trees along sidewalks
    for (const r of ROADS) for (let t = -(EDGE - 6); t <= EDGE - 6; t += 12.5) {
      if (ROADS.some((q) => Math.abs(t - q) < 14)) continue;
      for (const [x, z] of [[r - ROAD_HALF - 2.2, t], [t, r + ROAD_HALF + 2.2]]) {
        if (inPark(x, z, 1) || this.pointInBuilding(new V3(x, 1, z)) || Math.random() < 0.35) continue;
        addTree(x, z);
      }
    }
    // Benches: round the pond, and round the monument
    const benchMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2e, roughness: 0.8 });
    for (const [c, n, rr] of [[POND, 6, POND.r + 3], [M2, 8, 8]]) for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const b = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.5, 0.6), benchMat);
      b.position.set(c.x + Math.cos(a) * rr, 0.4, c.z + Math.sin(a) * rr);
      b.rotation.y = -a + Math.PI / 2; b.castShadow = true; this.addStatic(b);
    }

    // Grass tufts (instanced, recolourable: they brown near Cinderskull, flatten in Velocirazor's wake)
    const N = 4200, N1 = 2600; // (the first N1 in the pond park, the rest in the west one)
    const quads = [0, 1, 2].map((k) => new THREE.PlaneGeometry(0.7, 0.55).translate(0, 0.27, 0).rotateY((k * Math.PI) / 3));
    const geo = twoSided(mergeGeometries(quads));
    { const n = geo.attributes.normal; for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0); }
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: grassCard(), alphaTest: 0.4, alphaToCoverage: true, roughness: 0.9 });
    const im = new THREE.InstancedMesh(geo, mat, N);
    this.grass = { im, N, x: new Float32Array(N), z: new Float32Array(N), s: new Float32Array(N), ry: new Float32Array(N),
      brown: new Float32Array(N), tilt: new Float32Array(N), tiltDir: new Float32Array(N), base: [], dirty: new Set() };
    const gr = this.grass;
    for (let i = 0; i < N; i++) {
      let x, z;
      const P = i < N1 ? PARK : PARK2;
      do { x = rand(P.minX + 0.5, P.maxX - 0.5); z = rand(P.minZ + 0.5, P.maxZ - 0.5); } while (Math.hypot(x - POND.x, z - POND.z) < POND.r + 0.8 || (Math.abs(x - M2.x) < 5.3 && Math.abs(z - M2.z) < 5.3));
      gr.x[i] = x; gr.z[i] = z; gr.s[i] = rand(0.7, 1.4); gr.ry[i] = rand(0, 6.28);
      gr.base.push(new THREE.Color().setHSL(rand(0.2, 0.28), rand(0.35, 0.5), rand(0.32, 0.45)));
      this.setTuft(i);
    }
    im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true;
    im.receiveShadow = true;
    S.add(im);
  }

  setTuft(i) {
    const gr = this.grass;
    const e = new THREE.Euler(Math.cos(gr.tiltDir[i]) * gr.tilt[i] * 1.3, gr.ry[i], Math.sin(gr.tiltDir[i]) * gr.tilt[i] * 1.3, 'YXZ');
    const sc = gr.s[i] * (1 - gr.brown[i] * 0.35);
    this._m4 = this._m4 || new THREE.Matrix4();
    this._q = this._q || new THREE.Quaternion();
    this._m4.compose(new V3(gr.x[i], 0.04, gr.z[i]), this._q.setFromEuler(e), new V3(sc, sc, sc));
    gr.im.setMatrixAt(i, this._m4);
    const c = gr.base[i].clone().lerp(new THREE.Color(0x6b4a24), gr.brown[i]);
    gr.im.setColorAt(i, c);
  }

  buildProps() {
    const S = this.scene;
    // Street lamps
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2c2f33, metalness: 0.8, roughness: 0.5, roughnessMap: wornRoughness(256, 0.5) });
    const lampMat = new THREE.MeshStandardMaterial({ color: 0xffe0a0, emissive: 0xffd08a, emissiveIntensity: 4 });
    const poleGeo = new THREE.CylinderGeometry(0.08, 0.12, 6, 6);
    const L0 = 25 * Math.floor(EDGE / 25) - 12.5; // (every 25 m, symmetric about the middle)
    for (const r of ROADS) for (let t = -L0; t <= L0; t += 25) {
      if (ROADS.some((q) => Math.abs(t - q) < 12)) continue;
      for (const [x, z] of [[r + ROAD_HALF + 1, t], [t, r - ROAD_HALF - 1]]) {
        if (inPark(x, z, 1)) continue;
        const part = this.poleProp(x, z, 'lamp', 6.1, 5);
        const p = new THREE.Mesh(poleGeo, poleMat); p.position.set(x, 3, z); p.castShadow = true; part(p);
        const h = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.5), lampMat); h.position.set(x, 6.05, z); part(h);
      }
    }

    // Steel barricades
    const bars = [[-44, -30, 0], [-16, -30, 0], [-30, -44, 1], [-30, -16, 1], [-22, -22, 0], [-38, -38, 1], [-3.5, -35, 0], [3.5, -35, 0],
      [-35, 56.5, 1], [-35, 63.5, 1], [56.5, 30, 0], [63.5, 30, 0], [22, -60 + 3.5, 1],
      // checkpoints across the outer roads
      [116.5, -150, 0], [123.5, -150, 0], [-150, 116.5, 1], [-150, 123.5, 1], [-123.5, 150, 0], [-116.5, 150, 0], [150, -123.5, 1]];
    for (const [x, z, r] of bars) this.addBarrier(x, z, r ? Math.PI / 2 : 0);

    // Cars
    const carColors = CAR_COLORS;
    let tries = 0;
    const want = this.cars.length + 38; // (on top of the ones in the parking lot)
    while (this.cars.length < want && tries++ < 800) {
      const r = pick(ROADS), side = pick([-1, 1]), t = rand(-(EDGE - 8), EDGE - 8);
      if (ROADS.some((q) => Math.abs(t - q) < 13)) continue;
      const alongZ = Math.random() < 0.5;
      const x = alongZ ? r + side * 4.8 : t, z = alongZ ? t : r + side * 4.8;
      if (Math.hypot(x, z - 20) < 14) continue;
      if (this.cars.some((c) => Math.hypot(c.pos.x - x, c.pos.z - z) < 7)) continue;
      if (this.barriers.some((b) => Math.hypot(b.pos.x - x, b.pos.z - z) < 4.5)) continue;
      this.addCar(x, z, alongZ ? 0 : Math.PI / 2, pick(carColors));
    }

    // Fire hydrants on corners (one mesh each: there are fifty)
    const hydMat = new THREE.MeshStandardMaterial({ color: 0xc7261f, roughness: 0.5, metalness: 0.3 });
    const hydGeo = mergeGeometries([
      new THREE.CylinderGeometry(0.22, 0.26, 0.8, 10).translate(0, 0.4, 0),
      new THREE.SphereGeometry(0.24, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.8, 0),
      new THREE.CylinderGeometry(0.08, 0.08, 0.7, 6).rotateZ(Math.PI / 2).translate(0, 0.55, 0),
    ].map((g) => g.toNonIndexed()));
    for (const rx of ROADS) for (const rz of ROADS) {
      for (const [sx, sz] of [[1, 1], [-1, -1]]) {
        const x = rx + sx * (ROAD_HALF + 1.5), z = rz + sz * (ROAD_HALF + 1.5);
        if (inPark(x, z)) continue;
        const g = new THREE.Group();
        const b = new THREE.Mesh(hydGeo, hydMat); b.castShadow = true; g.add(b);
        g.position.set(x, 0, z);
        S.add(g);
        this.hydrants.push({ pos: new V3(x, 0, z), group: g, burst: 0 });
      }
    }
  }

  addCar(x, z, rot, color) {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshPhysicalMaterial({ color, metalness: 0.55, roughness: 0.42, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.2 });
    if (!this._carShared) {
      this._carShared = {
        ...(() => { const g = carGeometries(); return { body: g.paint, cabin: g.glass }; })(),
        grille: new RoundedBoxGeometry(1.1, 0.22, 0.06, 2, 0.02),
        wheel: new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12).rotateZ(Math.PI / 2),
        glass: new THREE.MeshPhysicalMaterial({ color: 0x0c1218, metalness: 0.1, roughness: 0.03, clearcoat: 1, envMapIntensity: 1.6 }),
        tire: new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.85 }),
        rim: new THREE.MeshStandardMaterial({ color: 0xb8bcc0, metalness: 1, roughness: 0.25 }),
        hub: new THREE.CylinderGeometry(0.24, 0.24, 0.32, 12).rotateZ(Math.PI / 2),
        bumper: new THREE.MeshStandardMaterial({ color: 0x202224, roughness: 0.6 }),
        bump: new RoundedBoxGeometry(2.04, 0.22, 0.25, 2, 0.08),
        head: new THREE.MeshStandardMaterial({ color: 0xfff4d0, emissive: 0xfff0c0, emissiveIntensity: 2 }),
        tail: new THREE.MeshStandardMaterial({ color: 0x600000, emissive: 0xff2020, emissiveIntensity: 1.5 }),
        lamp: new THREE.BoxGeometry(0.4, 0.15, 0.05),
      };
    }
    const C = this._carShared;
    const body = new THREE.Mesh(C.body, bodyMat); body.castShadow = true; body.receiveShadow = true; g.add(body);
    const cab = new THREE.Mesh(C.cabin, C.glass); g.add(cab);
    const gr = new THREE.Mesh(C.grille, C.bumper); gr.position.set(0, 0.72, 2.11); g.add(gr);
    if (!C.wheels) {
      const at = (geo, pts) => mergeGeometries(pts.map(([x, y, z]) => geo.clone().translate(x, y, z)));
      C.wheels = at(C.wheel, [[-0.95, 0.38, 1.35], [0.95, 0.38, 1.35], [-0.95, 0.38, -1.35], [0.95, 0.38, -1.35]]);
      C.hubs = at(C.hub, [[-0.95, 0.38, 1.35], [0.95, 0.38, 1.35], [-0.95, 0.38, -1.35], [0.95, 0.38, -1.35]]);
      C.bumps = at(C.bump, [[0, 0.45, 2.15], [0, 0.45, -2.15]]);
      C.heads = at(C.lamp, [[-0.65, 0.8, 2.16], [0.65, 0.8, 2.16]]);
      C.tails = at(C.lamp, [[-0.65, 0.8, -2.16], [0.65, 0.8, -2.16]]);
    }
    g.add(new THREE.Mesh(C.wheels, C.tire), new THREE.Mesh(C.hubs, C.rim), new THREE.Mesh(C.bumps, C.bumper), new THREE.Mesh(C.heads, C.head), new THREE.Mesh(C.tails, C.tail));
    g.position.set(x, 0, z); g.rotation.y = rot;
    this.scene.add(g);
    const car = { group: g, pos: g.position, rot, bodyMat, state: 'parked', vel: new V3(), spin: new V3(), hp: 100 };
    this.setCarExtents(car);
    this.cars.push(car);
    return car;
  }
  setCarExtents(car) {
    const along = Math.abs(Math.sin(car.group.rotation.y)) < 0.5;
    car.hx = along ? 1.0 : 2.15; car.hz = along ? 2.15 : 1.0;
  }
  wreckCar(car) {
    car.state = 'wreck';
    car.bodyMat.color.multiplyScalar(0.25);
    car.bodyMat.metalness = 0.2;
    car.group.rotation.x = 0; car.group.rotation.z = rand(-0.1, 0.1);
    car.group.rotation.y = Math.round(car.group.rotation.y / (Math.PI / 2)) * (Math.PI / 2);
    car.group.position.y = 0;
    this.setCarExtents(car);
    if (!car.fire) car.fire = this.addFire(car.group.position, 1, 2.0, car, 1.4);
  }
  igniteCar(car) {
    if (car.fire || car.state === 'held' || car.state === 'flying') return;
    car.fire = this.addFire(car.group.position, 0.8, 2.0, car, 1.4);
    G.audio.play('ignite');
  }

  addBarrier(x, z, rot) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x8c9096, metalness: 0.85, roughness: 0.35, emissive: 0xff5a10, emissiveIntensity: 0 });
    const post = new THREE.CylinderGeometry(0.08, 0.08, 1.8, 8);
    const bar = new THREE.CylinderGeometry(0.06, 0.06, 3.8, 8).rotateZ(Math.PI / 2);
    const rod = new THREE.CylinderGeometry(0.035, 0.035, 0.8, 6);
    for (const sx of [-1.9, 1.9]) { const p = new THREE.Mesh(post, mat); p.position.set(sx, 0.9, 0); p.castShadow = true; g.add(p); }
    for (const y of [0.45, 1.35]) { const b = new THREE.Mesh(bar, mat); b.position.y = y; b.castShadow = true; g.add(b); }
    for (let k = -1.4; k <= 1.41; k += 0.4) { const r = new THREE.Mesh(rod, mat); r.position.set(k, 0.9, 0); g.add(r); }
    const foot = new THREE.BoxGeometry(0.3, 0.08, 0.8);
    for (const sx of [-1.9, 1.9]) { const f = new THREE.Mesh(foot, mat); f.position.set(sx, 0.04, 0); g.add(f); }
    g.position.set(x, 0, z); g.rotation.y = rot;
    this.scene.add(g);
    const along = Math.abs(Math.sin(rot)) < 0.5;
    this.barriers.push({ group: g, mat, pos: g.position, hx: along ? 2 : 0.3, hz: along ? 0.3 : 2, heat: 0, state: 'solid', melt: 0 });
  }

  buildPapers() {
    const N = 300;
    const geo = new THREE.PlaneGeometry(0.32, 0.42);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.DoubleSide, roughness: 0.9 });
    const im = new THREE.InstancedMesh(geo, mat, N);
    this.papers = { im, N, p: [], v: [], r: [], spin: [], state: new Uint8Array(N), burn: new Float32Array(N), color: [] };
    const P = this.papers;
    for (let i = 0; i < N; i++) {
      let x, z;
      do { x = rand(-(EDGE - 8), EDGE - 8); z = rand(-(EDGE - 8), EDGE - 8); } while (!(nearRoad(x) || nearRoad(z) || inRect(x, z, PLAZA) || inRect(x, z, LOT)) || this.pointInBuilding(new V3(x, 0.5, z)));
      P.p.push(new V3(x, 0.08, z)); P.v.push(new V3()); P.r.push(new THREE.Euler(-Math.PI / 2, 0, rand(0, 6.28)));
      P.spin.push(new V3(rand(-6, 6), rand(-6, 6), rand(-6, 6)));
      P.color.push(new THREE.Color().setHSL(0.12, 0.1, rand(0.75, 0.95)));
      this.setPaper(i);
    }
    S_add(this.scene, im);
    im.instanceColor.needsUpdate = true;
  }
  setPaper(i) {
    const P = this.papers;
    this._m4 = this._m4 || new THREE.Matrix4();
    this._q = this._q || new THREE.Quaternion();
    const gone = P.state[i] === 3;
    this._m4.compose(P.p[i], this._q.setFromEuler(P.r[i]), gone ? new V3(0, 0, 0) : new V3(1, 1, 1));
    P.im.setMatrixAt(i, this._m4);
    const c = P.color[i].clone();
    if (P.state[i] === 2) c.lerp(new THREE.Color(0x1a1008), clamp(P.burn[i], 0, 1));
    P.im.setColorAt(i, c);
  }

  buildRain() {
    const N = 1600;
    const pos = new Float32Array(N * 6);
    this.rainData = { N, pos, off: [] };
    for (let i = 0; i < N; i++) this.rainData.off.push([rand(-40, 40), rand(0, 40), rand(-40, 40)]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rain = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x9fb4cc, transparent: true, opacity: 0.45 }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.scene.add(this.rain);
  }
  setRain(on) { this.raining = on; this.rain.visible = on; }

  // ------------------------------------------------------------------ fires / zones
  addFire(pos, intensity, radius, car = null, yOff = 0) {
    const f = { pos: pos.clone ? pos : new V3(pos.x, pos.y, pos.z), intensity, radius, car, yOff, t: 0 };
    if (car) f.pos = car.group.position; // follows the car
    this.fires.push(f);
    return f;
  }
  addZone(type, x, z, r, life) {
    // merge into an existing nearby zone of the same type
    const ex = this.zones.find((q) => q.type === type && Math.hypot(q.x - x, q.z - z) < q.r * 0.6);
    if (ex) { ex.life = Math.max(ex.life, life); ex.r = Math.min(ex.r + 0.15, 4.5); ex.decal.life = ex.life; ex.decal.size = ex.r * 2.2; ex.decal.mesh.scale.set(ex.decal.size, 1, ex.decal.size); return ex; }
    if (this.zones.length > 45) { const old = this.zones.shift(); old.decal.life = Math.min(old.decal.life, 1); }
    const decal = G.fx.decal(type === 'oil' ? 'oil' : 'puddle', x, z, r * 2.2, life);
    const zn = { type, x, z, r, life, decal };
    this.zones.push(zn);
    return zn;
  }
  zoneAt(x, z) {
    const out = { puddle: false, oil: false, gravel: false, pond: false, grass: false };
    for (const q of this.zones) if ((q.x - x) ** 2 + (q.z - z) ** 2 < q.r * q.r) out[q.type] = true;
    if (inRect(x, z, GRAVEL) || inRect(x, z, YARD, -1)) out.gravel = true;
    if (Math.hypot(x - POND.x, z - POND.z) < POND.r) out.pond = true;
    else if (inPark(x, z)) out.grass = true;
    return out;
  }

  // ------------------------------------------------------------------ collision
  resolveCircle(p, r, extra = null) {
    let hit = null;
    const pushRect = (minX, maxX, minZ, maxZ, kind, ref) => {
      const cx = clamp(p.x, minX, maxX), cz = clamp(p.z, minZ, maxZ);
      let dx = p.x - cx, dz = p.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r) return;
      let nx, nz;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2); nx = dx / d; nz = dz / d;
        p.x = cx + nx * r; p.z = cz + nz * r;
      } else {
        const l = p.x - minX, rr = maxX - p.x, t = p.z - minZ, b = maxZ - p.z;
        const m = Math.min(l, rr, t, b);
        if (m === l) { nx = -1; nz = 0; p.x = minX - r; }
        else if (m === rr) { nx = 1; nz = 0; p.x = maxX + r; }
        else if (m === t) { nx = 0; nz = -1; p.z = minZ - r; }
        else { nx = 0; nz = 1; p.z = maxZ + r; }
      }
      hit = { kind, ref, nx, nz };
    };
    for (const b of this.buildings) {
      if (p.y >= b.h - 0.05) continue;
      if (p.x < b.minX - r || p.x > b.maxX + r || p.z < b.minZ - r || p.z > b.maxZ + r) continue;
      pushRect(b.minX, b.maxX, b.minZ, b.maxZ, 'building', b);
    }
    for (const c of this.cars) {
      if ((c.state !== 'parked' && c.state !== 'wreck') || p.y > 1.6) continue;
      pushRect(c.pos.x - c.hx, c.pos.x + c.hx, c.pos.z - c.hz, c.pos.z + c.hz, 'car', c);
    }
    for (const b of this.barriers) {
      if (b.state !== 'solid' || p.y > 1.8) continue;
      pushRect(b.pos.x - b.hx, b.pos.x + b.hx, b.pos.z - b.hz, b.pos.z + b.hz, 'barrier', b);
    }
    const circles = extra ? this.trees.concat(extra) : this.trees;
    for (const t of circles) {
      if (p.y > t.h) continue;
      const dx = p.x - t.x, dz = p.z - t.z, rr = r + t.r, d2 = dx * dx + dz * dz;
      if (d2 < rr * rr && d2 > 1e-8) {
        const d = Math.sqrt(d2);
        p.x = t.x + (dx / d) * rr; p.z = t.z + (dz / d) * rr;
        hit = hit || { kind: t.kind || 'tree', ref: t, nx: dx / d, nz: dz / d };
      }
    }
    if (Math.abs(p.x) > EDGE || Math.abs(p.z) > EDGE) {
      const nx = Math.abs(p.x) > EDGE ? -Math.sign(p.x) : 0, nz = Math.abs(p.z) > EDGE ? -Math.sign(p.z) : 0;
      p.x = clamp(p.x, -EDGE, EDGE); p.z = clamp(p.z, -EDGE, EDGE);
      hit = hit || { kind: 'edge', nx, nz };
    }
    return hit;
  }

  // the highest surface under (x, z) that something at height y can stand on. m widens each roof
  // by that much, so a body whose middle hangs just past the edge still has its feet on it.
  groundY(x, z, y, m = 0) {
    let g = 0;
    for (const b of this.buildings) {
      if (x >= b.minX - m && x <= b.maxX + m && z >= b.minZ - m && z <= b.maxZ + m && y >= b.h - 1.2 && b.h > g) g = b.h;
    }
    return g;
  }

  // Which way the surface faces at a point raycast() found on it: up for the street and roofs,
  // otherwise out of the building's side. b: the building (null for the street).
  surfaceNormal(p, out = new V3()) {
    const e = 0.05;
    for (const b of this.buildings) {
      if (b.small || p.x < b.minX - e || p.x > b.maxX + e || p.z < b.minZ - e || p.z > b.maxZ + e || p.y > b.h + e) continue;
      const f = [[Math.abs(p.x - b.minX), -1, 0, 0], [Math.abs(p.x - b.maxX), 1, 0, 0], [Math.abs(p.z - b.minZ), 0, 0, -1], [Math.abs(p.z - b.maxZ), 0, 0, 1], [Math.abs(p.y - b.h), 0, 1, 0]];
      let best = f[0];
      for (const q of f) if (q[0] < best[0]) best = q;
      return { n: out.set(best[1], best[2], best[3]), b };
    }
    return { n: out.set(0, 1, 0), b: null };
  }

  pointInBuilding(p) {
    for (const b of this.buildings) if (p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ && p.y < b.h && p.y > 0) return b;
    return null;
  }

  raycast(o, d, maxT = 1000) {
    let best = maxT;
    if (d.y < -1e-6) { const t = -o.y / d.y; if (t > 0 && t < best) best = t; }
    for (const b of this.buildings) {
      if (b.small) continue;
      let t0 = 0, t1 = best;
      const mins = [b.minX, 0, b.minZ], maxs = [b.maxX, b.h, b.maxZ], os = [o.x, o.y, o.z], ds = [d.x, d.y, d.z];
      let ok = true;
      for (let k = 0; k < 3; k++) {
        if (Math.abs(ds[k]) < 1e-9) { if (os[k] < mins[k] || os[k] > maxs[k]) { ok = false; break; } continue; }
        let ta = (mins[k] - os[k]) / ds[k], tb = (maxs[k] - os[k]) / ds[k];
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        if (t0 > t1) { ok = false; break; }
      }
      if (ok && t0 < best) best = t0;
    }
    return best;
  }

  lineBlocked(a, b) {
    const d = new V3().subVectors(b, a);
    const len = d.length();
    d.divideScalar(len);
    return this.raycast(a, d, len) < len - 0.5;
  }

  // ------------------------------------------------------------------ interactions
  // Fire / heat applied to the surroundings: browns grass, ignites paper, heats steel.
  heatArea(pos, r, amount) {
    const gr = this.grass;
    if (inPark(pos.x, pos.z, r) && pos.y < r + 1) {
      for (let i = 0; i < gr.N; i++) {
        const d2 = (gr.x[i] - pos.x) ** 2 + (gr.z[i] - pos.z) ** 2;
        if (d2 < r * r && gr.brown[i] < 1) {
          gr.brown[i] = Math.min(1, gr.brown[i] + amount * (1 - Math.sqrt(d2) / r));
          gr.dirty.add(i);
        }
      }
    }
    const P = this.papers;
    for (let i = 0; i < P.N; i++) {
      if (P.state[i] >= 2) continue;
      if (P.p[i].distanceToSquared(pos) < r * r) { P.state[i] = 2; P.burn[i] = 0; }
    }
    for (const b of this.barriers) {
      if (b.state !== 'solid') continue;
      if (Math.hypot(b.pos.x - pos.x, b.pos.z - pos.z) < r + 1.5 && pos.y < 4) this.heatBarrier(b, amount * 0.6);
    }
  }

  heatBarrier(b, amount) {
    if (b.state !== 'solid') return;
    b.heat = Math.min(1, b.heat + amount);
    b._cool = 2;
    if (b.heat >= 1) {
      b.state = 'melting';
      G.audio.play('melt');
      G.fx.steam(new V3(b.pos.x, 1, b.pos.z), 8);
    }
  }

  smash(pos, r, force = 1) {
    for (const b of this.barriers) {
      if (b.state !== 'solid') continue;
      if (Math.hypot(b.pos.x - pos.x, b.pos.z - pos.z) < r + 1.5) {
        b.state = 'broken';
        b.fly = new V3(b.pos.x - pos.x, 0, b.pos.z - pos.z).normalize().multiplyScalar(14 * force).setY(8);
        b.spin = new V3(rand(-6, 6), rand(-6, 6), rand(-6, 6));
        G.fx.sparks(new V3(b.pos.x, 1, b.pos.z), 0xffd080, 20, 10);
        G.audio.play('hit');
      }
    }
    this.hitHydrants(pos, r);
  }

  hitHydrants(pos, r) {
    for (const h of this.hydrants) {
      if (h.burst > 0) continue;
      if (Math.hypot(h.pos.x - pos.x, h.pos.z - pos.z) < r + 0.5 && pos.y < 3) {
        h.burst = 22;
        h.group.rotation.z = 0.5;
        G.audio.play('splash');
        G.hud.toast('Hydrant burst! Water everywhere.');
      }
    }
  }

  // Wind from speed: scatter papers, flatten grass.
  wind(pos, vel, r) {
    const sp = vel.length();
    if (sp < 1) return;
    const P = this.papers;
    for (let i = 0; i < P.N; i++) {
      if (P.state[i] === 3) continue;
      const d = P.p[i].distanceTo(pos);
      if (d < r) {
        const k = (1 - d / r);
        P.v[i].x += vel.x * 0.06 * k + rand(-2, 2); P.v[i].z += vel.z * 0.06 * k + rand(-2, 2);
        P.v[i].y += rand(3, 7) * k;
        if (P.state[i] === 0) P.state[i] = 1;
      }
    }
    const gr = this.grass;
    if (inPark(pos.x, pos.z, r) && pos.y < 3) {
      const a = Math.atan2(vel.z, vel.x);
      for (let i = 0; i < gr.N; i++) {
        const d2 = (gr.x[i] - pos.x) ** 2 + (gr.z[i] - pos.z) ** 2;
        if (d2 < r * r) { gr.tilt[i] = Math.max(gr.tilt[i], 1 - Math.sqrt(d2) / r); gr.tiltDir[i] = a; gr.dirty.add(i); }
      }
    }
  }

  // Radial blast (thunderclap): papers fly outward, grass flattens away from centre.
  // a burst of heat (Supernova): puddles flash to steam, oil slicks catch fire, bursting
  // hydrants are boiled dry
  evaporate(g, r) {
    for (const z of this.zones) {
      if (z.type !== 'puddle' || Math.hypot(z.x - g.x, z.z - g.z) > r) continue;
      z.life = 0; z.decal.life = Math.min(z.decal.life, 0.6);
      G.fx.steam(new V3(z.x, 0.3, z.z), 6);
    }
    for (const z of this.zones) {
      if (z.type !== 'oil' || z.life <= 0 || Math.hypot(z.x - g.x, z.z - g.z) > r) continue;
      z.life = 0; z.decal.life = Math.min(z.decal.life, 0.6);
      this.addFire(new V3(z.x, 0.2, z.z), 1, Math.max(1.4, z.r || 1.6), null).burnOut = rand(7, 10);
    }
    for (const h of this.hydrants) {
      if (h.burst > 0 && Math.hypot(h.pos.x - g.x, h.pos.z - g.z) < r) { h.burst = 0; G.fx.steam(new V3(h.pos.x, 1, h.pos.z), 10); }
    }
  }

  blast(c, r, strength) {
    const P = this.papers;
    for (let i = 0; i < P.N; i++) {
      if (P.state[i] === 3) continue;
      const dx = P.p[i].x - c.x, dz = P.p[i].z - c.z, d = Math.hypot(dx, dz);
      if (d < r && d > 0.01) {
        const k = (1 - d / r) * strength;
        P.v[i].x += dx / d * k; P.v[i].z += dz / d * k; P.v[i].y += k * 0.4;
        if (P.state[i] === 0) P.state[i] = 1;
      }
    }
    const gr = this.grass;
    if (inPark(c.x, c.z, r)) {
      for (let i = 0; i < gr.N; i++) {
        const dx = gr.x[i] - c.x, dz = gr.z[i] - c.z, d2 = dx * dx + dz * dz;
        if (d2 < r * r) { gr.tilt[i] = 1 - Math.sqrt(d2) / r; gr.tiltDir[i] = Math.atan2(dz, dx); gr.dirty.add(i); }
      }
    }
  }

  vortex(c, r, dt) {
    const P = this.papers;
    for (let i = 0; i < P.N; i++) {
      if (P.state[i] === 3) continue;
      const dx = P.p[i].x - c.x, dz = P.p[i].z - c.z, d = Math.hypot(dx, dz);
      if (d < r) {
        if (P.state[i] === 0) P.state[i] = 1;
        P.v[i].x += (-dz / d * 30 - dx / d * 8) * dt;
        P.v[i].z += (dx / d * 30 - dz / d * 8) * dt;
        P.v[i].y += 14 * dt;
      }
    }
  }

  glassShatter(pos, r) {
    let any = false;
    for (const b of this.buildings) {
      if (b.small || b.h < 6) continue;
      const cx = clamp(pos.x, b.minX, b.maxX), cz = clamp(pos.z, b.minZ, b.maxZ);
      const d = Math.hypot(pos.x - cx, pos.z - cz);
      if (d > r || d < 0.01) continue;
      any = true;
      const nx = (cx - pos.x) / d, nz = (cz - pos.z) / d;
      for (let k = 0; k < 14; k++) {
        const y = rand(2, Math.min(b.h, 18));
        G.fx.emit('norm', new V3(cx - nx * 0.2 + rand(-4, 4) * Math.abs(nz), y, cz - nz * 0.2 + rand(-4, 4) * Math.abs(nx)), {
          add: false, count: 2, color: 0xbfe2ff, spread: 2, vel: { x: -nx * 6, y: 2, z: -nz * 6 }, life: [0.8, 1.4], size: [0.12, 0.22], grow: 1, grav: -20, drag: 0.3, alpha: 0.9,
        });
      }
    }
    if (any) G.audio.play('glass');
  }

  nearestCar(pos, maxD) {
    let best = null, bd = maxD;
    for (const c of this.cars) {
      if (c.state !== 'parked' && c.state !== 'wreck') continue;
      const d = Math.hypot(c.pos.x - pos.x, c.pos.z - pos.z) - 1.2;
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  // ------------------------------------------------------------------ trees
  // A standing tree near pos that can be pulled up, or a felled one lying in the street.
  nearestTree(pos, maxD) {
    let best = null, bd = maxD;
    for (const t of this.trees) {
      if (!t.parts) continue;
      const d = Math.hypot(t.x - pos.x, t.z - pos.z);
      if (d < bd) { bd = d; best = t; }
    }
    for (const t of this.loose) {
      if (t.state !== 'felled' || t.hp <= 0) continue;
      const p = t.group.position, d = Math.hypot(p.x - pos.x, p.z - pos.z) - 1;
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  // Pull a tree out of the ground: collapse its vertices out of the static batch and rebuild it
  // from its original meshes as one live group, pivoting at the base of the trunk.
  uproot(t) {
    if (t.group) { t.state = 'held'; t.group.scale.setScalar(1); return t.group; }
    for (const r of t.ranges) this.collapse(t, r);
    const g = new THREE.Group();
    g.position.set(t.x, 0, t.z);
    for (const m of t.parts) {
      if (t.burnt && m.userData.canopy) continue; // (its leaves already burnt away)
      const c = new THREE.Mesh(m.geometry, m.material);
      c.position.copy(m.position).sub(g.position);
      c.quaternion.copy(m.quaternion);
      c.castShadow = true; c.receiveShadow = m.receiveShadow;
      c.userData.canopy = m.userData.canopy;
      g.add(c);
    }
    this.scene.add(g);
    this.trees.splice(this.trees.indexOf(t), 1);
    t.group = g; t.state = 'held';
    this.loose.push(t);
    const base = new V3(t.x, 0.2, t.z);
    if (t.prop === 'tree') {
      G.fx.dust(base, 18, 1.6, 0x5a4a36);
      G.fx.emit('norm', base, { add: false, count: 16, color: 0x4a3a28, spread: 5, up: 5, life: [0.5, 1], size: [0.1, 0.24], grav: -20, drag: 0.4 });
      G.fx.decal('crater', t.x, t.z, 2.2, 40);
    } else {
      // wrenched off its bolts: chunks of sidewalk and a shower of sparks from the wiring
      G.fx.dust(base, 12, 1.2, 0x8a8680);
      G.fx.emit('norm', base, { add: false, count: 12, color: 0x9a968e, spread: 4, up: 4, life: [0.4, 0.8], size: [0.08, 0.18], grav: -20, drag: 0.4 });
      G.fx.sparks(base.setY(0.6), 0xffd080, 18, 8);
      G.fx.decal('crater', t.x, t.z, 1.4, 40);
      G.audio.play('hit');
    }
    return g;
  }
  // drop a piece of a baked prop out of the static batch (out of sight under the street)
  collapse(t, r) {
    const pos = r.mesh.geometry.attributes.position;
    for (let i = r.start; i < r.start + r.count; i++) pos.setXYZ(i, t.x, -60, t.z);
    pos.needsUpdate = true;
  }

  leafBurst(pos, n = 30) {
    G.fx.emit('norm', pos, { add: false, count: n, color: 0x5a7a34, spread: 7, up: 4, life: [0.8, 1.6], size: [0.12, 0.26], grav: -6, drag: 1.4, colorVar: 0.25 });
  }
  // what flies off a wielded prop when it hits something: leaves (ash once it's burnt) or sparks
  propBurst(t, pos, n = 30) {
    if (t.prop !== 'tree') { G.fx.sparks(pos, 0xffd080, Math.round(n * 0.6), 9); return; }
    if (!t.burnt) { this.leafBurst(pos, n); return; }
    G.fx.emit('norm', pos, { add: false, count: n, color: 0x2a2624, spread: 6, up: 4, life: [0.8, 1.6], size: [0.1, 0.22], grav: -5, drag: 1.4, colorVar: 0.2 });
  }

  // A thrown (or dropped) tree comes to rest lying along `yaw`, its crown propped on the ground
  // (a pole lies flat). It can be picked up again until it has taken too many blows, then it
  // splinters (a pole snaps apart).
  fell(t, pos, yaw) {
    if (t.hp <= 0) { this.splinter(t, pos); return; }
    const g = t.group;
    g.position.set(pos.x, 0.15, pos.z);
    this.resolveCircle(g.position, 1);
    g.rotation.set(Math.PI / 2 - (t.prop === 'tree' && !t.burnt ? 0.42 : 0.03), yaw, 0, 'YXZ');
    t.state = 'felled'; t.life = 16;
  }
  splinter(t, pos = t.group.position) {
    const c = pos.clone().setY(Math.max(pos.y, 1));
    if (t.prop === 'tree') {
      this.propBurst(t, c, 50);
      G.fx.emit('norm', c, { add: false, count: 26, color: t.burnt ? 0x1e1a18 : 0x5a4430, spread: 9, up: 6, life: [0.6, 1.2], size: [0.12, 0.32], grav: -22, drag: 0.3 });
      G.fx.dust(c.setY(0.3), 14, 2, 0x6a5a44);
      G.audio.play('crack');
    } else {
      G.fx.sparks(c, 0xffd080, 30, 12);
      G.fx.debris(c, 0x3a3e42, 14, 9);
      G.audio.play('hit'); G.audio.play('glass');
    }
    t.state = 'gone';
    this.scene.remove(t.group);
    this.loose.splice(this.loose.indexOf(t), 1);
  }

  // ------------------------------------------------------------------ burning trees
  // Trees Cinderskull can set alight: standing ones and loose ones (held, flying or felled)
  // that haven't burnt yet. Lamp posts and traffic lights don't burn.
  flammableTrees() {
    const ok = (t) => t.prop === 'tree' && !t.fire && !t.burnt && t.state !== 'gone';
    return this.trees.filter(ok).concat(this.loose.filter(ok));
  }
  // the middle of a tree's crown, wherever the tree is (standing, or in someone's fists)
  crownPos(t, out = new V3()) {
    if (t.group) { t.group.updateMatrixWorld(true); return t.group.localToWorld(out.set(0, t.top, 0)); }
    return out.set(t.x, t.top, t.z);
  }
  // a tree catches fire like a car does: it burns for a while, then its leaves are gone (charTree)
  igniteTree(t) {
    if (t.prop !== 'tree' || t.fire || t.burnt || t.state === 'gone') return;
    t.fire = this.addFire(this.crownPos(t), 1, (t.crown || 2) + 0.6, null);
    t.fire.tree = t;
    t.fire.burnOut = rand(9, 12);
    G.audio.play('ignite');
  }
  // every tree within r of pos (counted to the edge of its crown, or to a standing one's trunk)
  // catches fire
  igniteTreesNear(pos, r) {
    for (const t of this.flammableTrees()) {
      const crown = this.crownPos(t, _tv).distanceTo(pos) < r + (t.crown || 2);
      const trunk = !t.group && Math.hypot(t.x - pos.x, t.z - pos.z) < r + 0.5 && pos.y < t.top + 1;
      if (crown || trunk) this.igniteTree(t);
    }
  }
  // burnt out: the leaves are gone, leaving a bare, brittle trunk and branches
  charTree(t) {
    t.fire = null;
    if (t.state === 'gone' || t.burnt) return;
    const c = this.crownPos(t, new V3());
    t.burnt = true;
    t.hp = Math.min(t.hp, 3);
    if (t.group) { for (const m of [...t.group.children]) if (m.userData.canopy) t.group.remove(m); }
    else for (const r of t.ranges) if (r.canopy) this.collapse(t, r);
    G.fx.emit('norm', c, { add: false, count: 40, color: 0x2a2624, spread: 6, up: 2, life: [1, 2], size: [0.1, 0.24], grav: -4, drag: 1.6, colorVar: 0.2 });
    G.fx.emit('add', c, { count: 24, color: 0xff7a20, spread: 4, up: 3, life: [0.4, 0.9], size: [0.06, 0.14], intensity: 2.4, drag: 1 });
    G.fx.smoke(c, 6, 0x2a2624, 2);
    if (!t.group) G.fx.decal('scorch', t.x, t.z, 3.4, 40);
  }

  // ------------------------------------------------------------------ update
  update(dt) {
    const fx = G.fx;
    // felled trees sink away after a while
    for (let i = this.loose.length - 1; i >= 0; i--) {
      const t = this.loose[i];
      if (t.state !== 'felled') continue;
      t.life -= dt;
      if (t.life < 1) t.group.scale.setScalar(Math.max(t.life, 0.001));
      if (t.life <= 0) { t.state = 'gone'; this.scene.remove(t.group); this.loose.splice(i, 1); }
    }
    // fires
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      f.t += dt;
      if (f.burnOut && f.t > f.burnOut) f.intensity -= dt * 0.5; // burning oil runs out
      // a burning tree's fire stays in its crown, wherever the tree goes
      if (f.tree) { if (f.tree.state === 'gone') f.intensity = 0; else this.crownPos(f.tree, f.pos); }
      if (f.intensity <= 0.02) {
        fx.smoke(new V3(f.pos.x, f.pos.y + f.yOff + 0.5, f.pos.z), 6);
        if (f.car) f.car.fire = null;
        if (f.tree) this.charTree(f.tree);
        this.fires.splice(i, 1);
        continue;
      }
      const p = new V3(f.pos.x, f.pos.y + f.yOff, f.pos.z);
      if (!f.tree) { if (Math.random() < 0.9) fx.fire(p, 0.6 + f.intensity * 0.8, 1 + Math.round(f.intensity * 2)); }
      else {
        // flames licking all over the outside of the crown (inside it the leaves would hide
        // them) and roaring up off the top
        const R = (f.tree.crown || 2) * 0.95;
        for (let k = 0; k < 3; k++) {
          const u = rand(-0.4, 1), a = rand(0, 6.283), s = Math.sqrt(1 - u * u);
          fx.fire(_tv.set(p.x + Math.cos(a) * s * R, p.y + u * R * 0.8, p.z + Math.sin(a) * s * R), 0.5 + f.intensity * 0.6, 1);
        }
        if (Math.random() < 0.9) fx.fire(_tv.set(p.x, p.y + R * 0.7, p.z), 0.9 + f.intensity, 2);
      }
      if (Math.random() < (f.tree ? 0.3 : 0.15)) fx.smoke(p.clone().setY(p.y + 1.5), 1, 0x2a2624, 1.4);
      // burning hurts robots standing in it (under a burning tree: in the embers falling from it)
      if (f.tree) p.y = Math.max(p.y - 3, 1);
      if (Math.random() < dt * 4) G.enemies?.aoe(p, f.radius, 3 * f.intensity, { burn: 1, silent: true });
    }
    // barriers (heat glow, melting, flying debris)
    for (const b of this.barriers) {
      if (b.state === 'solid') {
        if (b._cool > 0) b._cool -= dt; else b.heat = Math.max(0, b.heat - dt * 0.15);
        b.mat.emissiveIntensity = b.heat * b.heat * 3.5;
        b.mat.color.setRGB(lerp(0.55, 0.9, b.heat), lerp(0.56, 0.45, b.heat), lerp(0.59, 0.3, b.heat));
      } else if (b.state === 'melting') {
        b.melt += dt * 0.8;
        b.group.scale.set(1 + b.melt * 0.3, Math.max(0.03, 1 - b.melt), 1 + b.melt * 1.5);
        b.mat.emissiveIntensity = 3.5;
        if (Math.random() < 0.3) fx.fire(new V3(b.pos.x + rand(-1.5, 1.5), 0.3, b.pos.z), 0.4, 1);
        if (b.melt >= 1) {
          b.state = 'melted';
          b.group.visible = false;
          fx.decal('metal', b.pos.x, b.pos.z, 4.2, 40, 0, 0.6);
          fx.steam(new V3(b.pos.x, 0.5, b.pos.z), 10);
          G.hud.toast('Steel melted into a puddle.');
        }
      } else if (b.state === 'broken' && b.group.visible) {
        b.fly.y -= 25 * dt;
        b.group.position.addScaledVector(b.fly, dt);
        b.group.rotation.x += b.spin.x * dt; b.group.rotation.z += b.spin.z * dt;
        if (b.group.position.y < -1) b.group.visible = false;
        if (b.group.position.y < 0 && b.fly.y < 0) { b.fly.y *= -0.3; b.fly.x *= 0.6; b.fly.z *= 0.6; b.group.position.y = 0; if (Math.abs(b.fly.y) < 1) b.fly.set(0, 0, 0), b.spin.set(0, 0, 0); }
      }
    }
    // hydrants
    for (const h of this.hydrants) {
      if (h.burst <= 0) continue;
      h.burst -= dt;
      fx.water(new V3(h.pos.x, 0.8, h.pos.z), 5, { x: 0, y: 13, z: 0 }, 1.6);
      if (Math.random() < dt * 2) this.addZone('puddle', h.pos.x + rand(-1, 1), h.pos.z + rand(-1, 1), 3, 25);
    }
    // zones
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const zn = this.zones[i];
      zn.life -= dt;
      if (zn.life <= 0) this.zones.splice(i, 1);
    }
    // fountain
    if (Math.random() < 0.8) fx.water(new V3(POND.x, 1.7, POND.z), 2, { x: 0, y: 5, z: 0 }, 1.2);
    this.waterMat.emissiveIntensity = 0.8 + Math.sin(G.time * 2) * 0.2;
    this.waterNrm.offset.set(G.time * 0.02, G.time * 0.013);

    // grass recovering from wind / applying colour
    const gr = this.grass;
    if (gr.dirty.size) {
      for (const i of gr.dirty) {
        if (gr.tilt[i] > 0) gr.tilt[i] = Math.max(0, gr.tilt[i] - dt * 0.7);
        this.setTuft(i);
        if (gr.tilt[i] <= 0) gr.dirty.delete(i);
      }
      gr.im.instanceMatrix.needsUpdate = true;
      gr.im.instanceColor.needsUpdate = true;
    }

    // papers
    const P = this.papers;
    let pd = false;
    for (let i = 0; i < P.N; i++) {
      const st = P.state[i];
      if (st === 0 || st === 3) continue;
      pd = true;
      const p = P.p[i], v = P.v[i];
      if (st === 2) {
        P.burn[i] += dt * 1.2;
        if (Math.random() < 0.5) fx.fire(p, 0.25, 1);
        if (P.burn[i] >= 1) { P.state[i] = 3; fx.smoke(p, 2, 0x333333, 0.6); fx.decal('ash', p.x, p.z, 0.8, 20); }
      }
      if (p.y > 0.08 || v.lengthSq() > 0.01) {
        v.y -= 3.5 * dt;
        v.multiplyScalar(Math.exp(-1.6 * dt));
        p.addScaledVector(v, dt);
        P.r[i].x += P.spin[i].x * dt; P.r[i].y += P.spin[i].y * dt; P.r[i].z += P.spin[i].z * dt;
        if (p.y < 0.08) { p.y = 0.08; v.set(0, 0, 0); P.r[i].x = -Math.PI / 2; P.r[i].y = 0; if (st === 1) P.state[i] = 0; }
      }
      this.setPaper(i);
    }
    if (pd) { P.im.instanceMatrix.needsUpdate = true; P.im.instanceColor.needsUpdate = true; }

    // rain follows camera
    if (this.raining) {
      const R = this.rainData, cp = G.camera.position;
      for (let i = 0; i < R.N; i++) {
        const o = R.off[i];
        o[1] -= 38 * dt;
        if (o[1] < -cp.y) o[1] += 40;
        const x = cp.x + o[0], y = cp.y + o[1] - 10, z = cp.z + o[2];
        R.pos.set([x, y, z, x + 0.05, y - 0.7, z], i * 6);
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
  }
}

function S_add(scene, o) { scene.add(o); }
