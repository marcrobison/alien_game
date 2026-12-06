import * as THREE from 'three';
import { G } from './state.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { V3, rand, randInt, pick, clamp, facadeTextures, noiseTex, boxWorldUV, canvasTex, lerp } from './util.js';

export const ROADS = [-60, 0, 60];
export const ROAD_HALF = 7;
export const EDGE = 118;
const SPANS = [[-120, -67], [-53, -7], [7, 53], [67, 120]];
export const PARK = { minX: 7, maxX: 53, minZ: 7, maxZ: 53 };
export const PLAZA = { minX: -53, maxX: -7, minZ: -53, maxZ: -7 };
export const POND = { x: 30, z: 30, r: 7.5 };
export const GRAVEL = { minX: -51, maxX: -37, minZ: -25, maxZ: -9 };

const inRect = (x, z, r, m = 0) => x >= r.minX - m && x <= r.maxX + m && z >= r.minZ - m && z <= r.maxZ + m;
const nearRoad = (v) => ROADS.some((r) => Math.abs(v - r) < ROAD_HALF + 2);

export class World {
  constructor(scene) {
    this.scene = scene;
    this.buildings = [];   // {minX,maxX,minZ,maxZ,h,mesh}
    this.cars = [];
    this.barriers = [];
    this.hydrants = [];
    this.trees = [];       // circle colliders {x,z,r,h}
    this.fires = [];
    this.zones = [];       // puddles / oil
    this.raining = false;
    this.build();
  }

  // ------------------------------------------------------------------ build
  build() {
    const S = this.scene;
    // Ground (asphalt)
    const asphalt = noiseTex('#2b2c30', ['#3a3b40', '#1d1e22', '#45464b'], 5000, 256, 0.5);
    asphalt.repeat.set(80, 80);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.95 }));
    ground.receiveShadow = true;
    S.add(ground);

    // Lane markings + crosswalks
    const dashGeo = new THREE.PlaneGeometry(0.25, 3).rotateX(-Math.PI / 2);
    const dashMat = new THREE.MeshBasicMaterial({ color: 0xd8c460 });
    const dashes = [];
    for (const r of ROADS) {
      for (let t = -118; t < 118; t += 7) {
        if (ROADS.some((q) => Math.abs(t - q) < ROAD_HALF + 1)) continue;
        dashes.push([r, t, 0], [t, r, Math.PI / 2]);
      }
    }
    const dashIM = new THREE.InstancedMesh(dashGeo, dashMat, dashes.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s1 = new V3(1, 1, 1);
    dashes.forEach(([x, z, ry], i) => {
      q.setFromEuler(new THREE.Euler(0, ry, 0));
      dashIM.setMatrixAt(i, m4.compose(new V3(x, 0.02, z), q, s1));
    });
    S.add(dashIM);
    const zebra = [];
    for (const rx of ROADS) for (const rz of ROADS) {
      for (let k = -5; k <= 5; k += 1.6) {
        zebra.push([rx + k, rz + ROAD_HALF + 1.5, 0], [rx + k, rz - ROAD_HALF - 1.5, 0]);
        zebra.push([rx + ROAD_HALF + 1.5, rz + k, Math.PI / 2], [rx - ROAD_HALF - 1.5, rz + k, Math.PI / 2]);
      }
    }
    const zGeo = new THREE.PlaneGeometry(0.8, 2.6).rotateX(-Math.PI / 2);
    const zIM = new THREE.InstancedMesh(zGeo, new THREE.MeshBasicMaterial({ color: 0xbfc2c4 }), zebra.length);
    zebra.forEach(([x, z, ry], i) => {
      q.setFromEuler(new THREE.Euler(0, ry, 0));
      zIM.setMatrixAt(i, m4.compose(new V3(x, 0.02, z), q, s1));
    });
    S.add(zIM);

    // Block slabs
    const concrete = noiseTex('#8d8b86', ['#7a7873', '#a3a19b', '#6d6b66'], 3000, 256, 0.35);
    concrete.repeat.set(8, 8);
    const grassTex = noiseTex('#3f6a2c', ['#4e7d35', '#33571f', '#5b8a3d'], 6000, 256, 0.6);
    grassTex.repeat.set(10, 10);
    const slabMat = new THREE.MeshStandardMaterial({ map: concrete, roughness: 0.9 });
    const grassMat = new THREE.MeshStandardMaterial({ map: grassTex, roughness: 1 });
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const [x0, x1] = SPANS[i], [z0, z1] = SPANS[j];
      const isPark = i === 2 && j === 2;
      const slab = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, 0.05, z1 - z0), isPark ? grassMat : slabMat);
      slab.position.set((x0 + x1) / 2, 0.025, (z0 + z1) / 2);
      slab.receiveShadow = true;
      this.addStatic(slab);
      if (isPark || (i === 1 && j === 1)) continue;
      this.fillBlock(x0, x1, z0, z1, i === 0 || i === 3 || j === 0 || j === 3);
    }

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
      if (!byMat.has(key)) byMat.set(key, { mat: m.material, cast: m.castShadow, recv: m.receiveShadow, geos: [] });
      byMat.get(key).geos.push(g);
    }
    for (const { mat, cast, recv, geos } of byMat.values()) {
      const merged = mergeGeometries(geos, false);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = cast; mesh.receiveShadow = recv;
      this.scene.add(mesh);
    }
    this.statics = [];
  }

  fillBlock(x0, x1, z0, z1, outer) {
    if (!this.facades) {
      this.facades = [
        facadeTextures('#6f6a64', '#3b3a3a', '#24303c', 0.35),
        facadeTextures('#8a6e5a', '#4a3a30', '#1e2a36', 0.3),
        facadeTextures('#5d6670', '#2d3238', '#1b2733', 0.4),
        facadeTextures('#9a9488', '#555048', '#28323c', 0.25),
      ].map((t) => new THREE.MeshStandardMaterial({ map: t.map, emissiveMap: t.emissiveMap, emissive: 0xffd9a0, emissiveIntensity: 1.6, roughness: 0.85 }));
      this.roofMat = new THREE.MeshStandardMaterial({ color: 0x3d3e42, roughness: 0.9 });
    }
    const inset = 2.5, gap = 5;
    const ix0 = x0 + inset, ix1 = x1 - inset, iz0 = z0 + inset, iz1 = z1 - inset;
    const mx = (ix0 + ix1) / 2 + rand(-4, 4), mz = (iz0 + iz1) / 2 + rand(-4, 4);
    const lots = [[ix0, mx - gap / 2, iz0, mz - gap / 2], [mx + gap / 2, ix1, iz0, mz - gap / 2], [ix0, mx - gap / 2, mz + gap / 2, iz1], [mx + gap / 2, ix1, mz + gap / 2, iz1]];
    // Occasionally merge into one big tower
    if (!outer && Math.random() < 0.25) {
      const h = rand(30, 48);
      this.addBuilding(ix0 + 2, ix1 - 2, iz0 + 2, iz1 - 2, h, pick(this.facades));
      return;
    }
    let empty = 0;
    for (const [a, b, c, d] of lots) {
      if (empty < 1 && Math.random() < 0.18) { empty++; this.addAlleyStuff(a, b, c, d); continue; }
      const h = outer ? rand(24, 62) : rand(10, 34);
      this.addBuilding(a, b, c, d, h, pick(this.facades));
    }
  }

  addBuilding(minX, maxX, minZ, maxZ, h, sideMat, plain = false) {
    const w = maxX - minX, d = maxZ - minZ;
    const geo = boxWorldUV(new THREE.BoxGeometry(w, h, d), w, h, d, 32);
    const mats = plain ? sideMat : [sideMat, sideMat, this.roofMat, this.roofMat, sideMat, sideMat];
    const mesh = new THREE.Mesh(geo, mats);
    mesh.position.set((minX + maxX) / 2, h / 2, (minZ + maxZ) / 2);
    mesh.castShadow = true; mesh.receiveShadow = true;
    this.scene.add(mesh);
    const b = { minX, maxX, minZ, maxZ, h, mesh };
    this.buildings.push(b);
    if (!plain) {
      // roof ledge + clutter
      const ledge = new THREE.Mesh(new THREE.BoxGeometry(w + 0.6, 0.5, d + 0.6), this.roofMat);
      ledge.position.set(mesh.position.x, h + 0.05, mesh.position.z);
      ledge.castShadow = true;
      this.addStatic(ledge);
      for (let k = 0; k < randInt(1, 3); k++) {
        this.acMat = this.acMat || new THREE.MeshStandardMaterial({ color: 0x77797d, metalness: 0.5, roughness: 0.5 });
        const ac = new THREE.Mesh(new THREE.BoxGeometry(rand(1.5, 3), rand(1, 2), rand(1.5, 3)), this.acMat);
        ac.position.set(rand(minX + 2, maxX - 2), h + 0.6, rand(minZ + 2, maxZ - 2));
        ac.castShadow = true;
        this.addStatic(ac);
      }
    }
    return b;
  }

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

  buildPark() {
    const S = this.scene;
    // Pond
    const rim = new THREE.Mesh(new THREE.TorusGeometry(POND.r + 0.2, 0.45, 8, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x9c968c, roughness: 0.8 }));
    rim.position.set(POND.x, 0.15, POND.z); rim.receiveShadow = true; S.add(rim);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(POND.r, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x1b3a40 }));
    floor.position.set(POND.x, 0.06, POND.z); S.add(floor);
    this.waterMat = new THREE.MeshStandardMaterial({ color: 0x3a8fc8, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.78, emissive: 0x0a2a40 });
    const water = new THREE.Mesh(new THREE.CircleGeometry(POND.r, 48).rotateX(-Math.PI / 2), this.waterMat);
    water.position.set(POND.x, 0.24, POND.z); S.add(water);
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 1.1, 1.6, 10), new THREE.MeshStandardMaterial({ color: 0xa8a296, roughness: 0.7 }));
    ped.position.set(POND.x, 0.8, POND.z); ped.castShadow = true; S.add(ped);
    this.trees.push({ x: POND.x, z: POND.z, r: 1.2, h: 1.6 });

    // Trees
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 2.6, 6);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a3f2a, roughness: 1 });
    const leafGeo = new THREE.IcosahedronGeometry(1.7, 0);
    const leafMats = [0x3f7a35, 0x4a8a3a, 0x356a2e].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, flatShading: true }));
    const addTree = (x, z) => {
      const t = new THREE.Mesh(trunkGeo, trunkMat); t.position.set(x, 1.3, z); t.castShadow = true; this.addStatic(t);
      const l = new THREE.Mesh(leafGeo, pick(leafMats)); l.position.set(x, 3.4, z); l.scale.set(1, 1.15, 1); l.rotation.y = rand(0, 6); l.castShadow = true; this.addStatic(l);
      const l2 = new THREE.Mesh(leafGeo, pick(leafMats)); l2.position.set(x + rand(-0.6, 0.6), 4.5, z + rand(-0.6, 0.6)); l2.scale.setScalar(0.65); l2.castShadow = true; this.addStatic(l2);
      this.trees.push({ x, z, r: 0.5, h: 5 });
    };
    for (let k = 0; k < 16; k++) {
      let x, z;
      do { x = rand(PARK.minX + 3, PARK.maxX - 3); z = rand(PARK.minZ + 3, PARK.maxZ - 3); } while (Math.hypot(x - POND.x, z - POND.z) < POND.r + 4);
      addTree(x, z);
    }
    // Benches
    const benchMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2e, roughness: 0.8 });
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const b = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.5, 0.6), benchMat);
      b.position.set(POND.x + Math.cos(a) * (POND.r + 3), 0.4, POND.z + Math.sin(a) * (POND.r + 3));
      b.rotation.y = -a + Math.PI / 2; b.castShadow = true; this.addStatic(b);
    }

    // Grass tufts (instanced, recolourable: they brown near Cinderskull, flatten in Velocirazor's wake)
    const N = 1800;
    const geo = new THREE.ConeGeometry(0.09, 0.5, 3).translate(0, 0.25, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
    const im = new THREE.InstancedMesh(geo, mat, N);
    this.grass = { im, N, x: new Float32Array(N), z: new Float32Array(N), s: new Float32Array(N), ry: new Float32Array(N),
      brown: new Float32Array(N), tilt: new Float32Array(N), tiltDir: new Float32Array(N), base: [], dirty: new Set() };
    const gr = this.grass;
    for (let i = 0; i < N; i++) {
      let x, z;
      do { x = rand(PARK.minX + 0.5, PARK.maxX - 0.5); z = rand(PARK.minZ + 0.5, PARK.maxZ - 0.5); } while (Math.hypot(x - POND.x, z - POND.z) < POND.r + 0.8);
      gr.x[i] = x; gr.z[i] = z; gr.s[i] = rand(0.7, 1.4); gr.ry[i] = rand(0, 6.28);
      gr.base.push(new THREE.Color().setHSL(rand(0.26, 0.32), rand(0.45, 0.6), rand(0.24, 0.34)));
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
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2c2f33, metalness: 0.6, roughness: 0.4 });
    const lampMat = new THREE.MeshStandardMaterial({ color: 0xffe0a0, emissive: 0xffd08a, emissiveIntensity: 4 });
    const poleGeo = new THREE.CylinderGeometry(0.08, 0.12, 6, 6);
    for (const r of ROADS) for (let t = -100; t <= 100; t += 25) {
      if (ROADS.some((q) => Math.abs(t - q) < 12)) continue;
      for (const [x, z] of [[r + ROAD_HALF + 1, t], [t, r - ROAD_HALF - 1]]) {
        if (inRect(x, z, PARK, 1)) continue;
        const p = new THREE.Mesh(poleGeo, poleMat); p.position.set(x, 3, z); p.castShadow = true; this.addStatic(p);
        const h = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.5), lampMat); h.position.set(x, 6.05, z); this.addStatic(h);
      }
    }

    // Cars
    const carColors = [0xc0392b, 0x2e86de, 0xf1c40f, 0xecf0f1, 0x27ae60, 0x8e44ad, 0x34495e, 0xe67e22, 0x16a085];
    let tries = 0;
    while (this.cars.length < 26 && tries++ < 400) {
      const r = pick(ROADS), side = pick([-1, 1]), t = rand(-110, 110);
      if (ROADS.some((q) => Math.abs(t - q) < 13)) continue;
      const alongZ = Math.random() < 0.5;
      const x = alongZ ? r + side * 4.8 : t, z = alongZ ? t : r + side * 4.8;
      if (Math.hypot(x, z - 20) < 14) continue;
      if (this.cars.some((c) => Math.hypot(c.pos.x - x, c.pos.z - z) < 7)) continue;
      this.addCar(x, z, alongZ ? 0 : Math.PI / 2, pick(carColors));
    }

    // Steel barricades
    const bars = [[-44, -30, 0], [-16, -30, 0], [-30, -44, 1], [-30, -16, 1], [-22, -22, 0], [-38, -38, 1], [-3.5, -35, 0], [3.5, -35, 0],
      [-35, 56.5, 1], [-35, 63.5, 1], [56.5, 30, 0], [63.5, 30, 0], [22, -60 + 3.5, 1]];
    for (const [x, z, r] of bars) this.addBarrier(x, z, r ? Math.PI / 2 : 0);

    // Fire hydrants on corners
    const hydGeo = new THREE.CylinderGeometry(0.22, 0.26, 0.8, 10);
    const hydMat = new THREE.MeshStandardMaterial({ color: 0xc7261f, roughness: 0.5, metalness: 0.3 });
    const capGeo = new THREE.SphereGeometry(0.24, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2);
    for (const rx of ROADS) for (const rz of ROADS) {
      for (const [sx, sz] of [[1, 1], [-1, -1]]) {
        const x = rx + sx * (ROAD_HALF + 1.5), z = rz + sz * (ROAD_HALF + 1.5);
        if (inRect(x, z, PARK)) continue;
        const g = new THREE.Group();
        const b = new THREE.Mesh(hydGeo, hydMat); b.position.y = 0.4; b.castShadow = true; g.add(b);
        const c = new THREE.Mesh(capGeo, hydMat); c.position.y = 0.8; g.add(c);
        const n = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.7, 6).rotateZ(Math.PI / 2), hydMat); n.position.y = 0.55; g.add(n);
        g.position.set(x, 0, z);
        S.add(g);
        this.hydrants.push({ pos: new V3(x, 0, z), group: g, burst: 0 });
      }
    }
  }

  addCar(x, z, rot, color) {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color, metalness: 0.5, roughness: 0.35 });
    if (!this._carShared) {
      this._carShared = {
        body: new THREE.BoxGeometry(2.0, 0.75, 4.3), cabin: new THREE.BoxGeometry(1.75, 0.62, 2.3),
        wheel: new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12).rotateZ(Math.PI / 2),
        glass: new THREE.MeshStandardMaterial({ color: 0x1a2430, metalness: 0.8, roughness: 0.15 }),
        tire: new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 }),
        head: new THREE.MeshStandardMaterial({ color: 0xfff4d0, emissive: 0xfff0c0, emissiveIntensity: 2 }),
        tail: new THREE.MeshStandardMaterial({ color: 0x600000, emissive: 0xff2020, emissiveIntensity: 1.5 }),
        lamp: new THREE.BoxGeometry(0.4, 0.15, 0.05),
      };
    }
    const C = this._carShared;
    const body = new THREE.Mesh(C.body, bodyMat); body.position.y = 0.72; body.castShadow = true; g.add(body);
    const cab = new THREE.Mesh(C.cabin, C.glass); cab.position.set(0, 1.4, -0.2); cab.castShadow = true; g.add(cab);
    if (!C.wheels) {
      const at = (geo, pts) => mergeGeometries(pts.map(([x, y, z]) => geo.clone().translate(x, y, z)));
      C.wheels = at(C.wheel, [[-0.95, 0.38, 1.35], [0.95, 0.38, 1.35], [-0.95, 0.38, -1.35], [0.95, 0.38, -1.35]]);
      C.heads = at(C.lamp, [[-0.65, 0.8, 2.16], [0.65, 0.8, 2.16]]);
      C.tails = at(C.lamp, [[-0.65, 0.8, -2.16], [0.65, 0.8, -2.16]]);
    }
    g.add(new THREE.Mesh(C.wheels, C.tire), new THREE.Mesh(C.heads, C.head), new THREE.Mesh(C.tails, C.tail));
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
    const N = 170;
    const geo = new THREE.PlaneGeometry(0.32, 0.42);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.DoubleSide, roughness: 0.9 });
    const im = new THREE.InstancedMesh(geo, mat, N);
    this.papers = { im, N, p: [], v: [], r: [], spin: [], state: new Uint8Array(N), burn: new Float32Array(N), color: [] };
    const P = this.papers;
    for (let i = 0; i < N; i++) {
      let x, z;
      do { x = rand(-110, 110); z = rand(-110, 110); } while (!(nearRoad(x) || nearRoad(z) || inRect(x, z, PLAZA)) || this.pointInBuilding(new V3(x, 0.5, z)));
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
    if (inRect(x, z, GRAVEL)) out.gravel = true;
    if (Math.hypot(x - POND.x, z - POND.z) < POND.r) out.pond = true;
    else if (inRect(x, z, PARK)) out.grass = true;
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

  groundY(x, z, y) {
    let g = 0;
    for (const b of this.buildings) {
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && y >= b.h - 1.2 && b.h > g) g = b.h;
    }
    return g;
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
    if (inRect(pos.x, pos.z, PARK, r) && pos.y < r + 1) {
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
    if (inRect(pos.x, pos.z, PARK, r) && pos.y < 3) {
      const a = Math.atan2(vel.z, vel.x);
      for (let i = 0; i < gr.N; i++) {
        const d2 = (gr.x[i] - pos.x) ** 2 + (gr.z[i] - pos.z) ** 2;
        if (d2 < r * r) { gr.tilt[i] = Math.max(gr.tilt[i], 1 - Math.sqrt(d2) / r); gr.tiltDir[i] = a; gr.dirty.add(i); }
      }
    }
  }

  // Radial blast (thunderclap): papers fly outward, grass flattens away from centre.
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
    if (inRect(c.x, c.z, PARK, r)) {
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

  // ------------------------------------------------------------------ update
  update(dt) {
    const fx = G.fx;
    // fires
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      f.t += dt;
      if (f.intensity <= 0.02) {
        fx.smoke(new V3(f.pos.x, f.pos.y + f.yOff + 0.5, f.pos.z), 6);
        if (f.car) f.car.fire = null;
        this.fires.splice(i, 1);
        continue;
      }
      const p = new V3(f.pos.x, f.pos.y + f.yOff, f.pos.z);
      if (Math.random() < 0.9) fx.fire(p, 0.6 + f.intensity * 0.8, 1 + Math.round(f.intensity * 2));
      if (Math.random() < 0.15) fx.smoke(p.clone().setY(p.y + 1.5), 1, 0x2a2624, 1.4);
      // burning hurts robots standing in it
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
