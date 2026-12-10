import * as THREE from 'three';
import { G } from './state.js';
import { V3, rand, clamp } from './util.js';

const _v = new V3(), _v2 = new V3(), _v3 = new V3();
const FWD = new V3(0, 0, 1);

export class Projectiles {
  constructor(scene) {
    this.scene = scene;
    this.list = [];
    this.geo = {
      bullet: new THREE.CapsuleGeometry(0.07, 0.5, 2, 6).rotateX(Math.PI / 2),
      water: new THREE.SphereGeometry(0.26, 10, 8),
      fireball: new THREE.SphereGeometry(0.34, 14, 10),
      shard: new THREE.OctahedronGeometry(0.16, 0).scale(0.7, 0.7, 3),
      missile: new THREE.ConeGeometry(0.18, 0.8, 8).rotateX(Math.PI / 2),
      oil: new THREE.SphereGeometry(0.34, 12, 8),
      rock: new THREE.DodecahedronGeometry(0.5, 0),
      bomb: new THREE.CapsuleGeometry(0.22, 0.6, 2, 8).rotateX(Math.PI / 2),
    };
    this.mat = {
      bullet: new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2.2, 0.6) }),
      ricochet: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.8, 3, 1.2) }),
      water: new THREE.MeshStandardMaterial({ color: 0x6ab8ff, transparent: true, opacity: 0.75, roughness: 0.05, emissive: 0x1a4a80, emissiveIntensity: 0.6 }),
      fireball: new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 1.7, 0.4) }),
      shard: new THREE.MeshStandardMaterial({ color: 0x3fff8a, emissive: 0x1aa050, emissiveIntensity: 1.6, roughness: 0.05, flatShading: true, transparent: true, opacity: 0.9 }),
      missile: new THREE.MeshStandardMaterial({ color: 0x3a3c44, metalness: 0.7, roughness: 0.3, emissive: 0xff2d8a, emissiveIntensity: 0.6 }),
      oil: new THREE.MeshPhysicalMaterial({ color: 0x0a0a0c, metalness: 0.9, roughness: 0.15, clearcoat: 1, iridescence: 0.6, iridescenceIOR: 1.4 }),
      rock: new THREE.MeshStandardMaterial({ color: 0x5a4a3a, roughness: 0.95, flatShading: true }),
      bomb: new THREE.MeshStandardMaterial({ color: 0x2a2c33, metalness: 0.7, roughness: 0.35, emissive: 0xff2d8a, emissiveIntensity: 0.5 }),
    };
  }

  spawn(type, pos, vel, o = {}) {
    let mesh;
    if (type === 'car') mesh = o.car.group;
    else if (type === 'tree') mesh = o.tree.group;
    else {
      mesh = new THREE.Mesh(this.geo[type], this.mat[type]);
      if ((type === 'fireball' || type === 'shard') && o.scale) mesh.scale.setScalar(o.scale); // (shard: Spire Launch's ring)
      this.scene.add(mesh);
    }
    const p = {
      type, mesh, pos: pos.clone(), vel: vel.clone(), owner: o.owner || 'enemy', dmg: o.dmg ?? 6,
      r: { bullet: 0.2, water: 0.3, fireball: 0.4, shard: 0.25, missile: 0.35, car: 1.6, tree: 2, ricochet: 0.2, oil: 0.35, rock: 0.5, bomb: 0.4 }[type],
      grav: { water: -9, car: -22, tree: -22, oil: -9, rock: -14, bomb: -20 }[type] || 0, life: o.life ?? 4, car: o.car, tree: o.tree, spin: new V3(rand(-3, 3), rand(-2, 2), rand(-3, 3)),
      source: o.source, dmgType: { bullet: 'bullet', water: 'water', missile: 'explosion', oil: 'explosion', rock: 'explosion', bomb: 'explosion' }[type] || 'bullet',
      // multiplayer: target = the player a missile homes on; ghost = a copy of another player's
      // shot, shown here but harmless (their machine deals its damage)
      target: o.target, ghost: !!o.ghost,
    };
    mesh.position.copy(p.pos);
    this.list.push(p);
    if (type === 'bullet') G.audio.play('bullet', 0.05);
    return p;
  }

  remove(i) {
    const p = this.list[i];
    if (p.type !== 'car' && p.type !== 'tree') this.scene.remove(p.mesh);
    this.list.splice(i, 1);
  }

  impact(p, hitEnemy = null) {
    const fx = G.fx, W = G.world, E = G.enemies;
    const pos = p.pos;
    switch (p.type) {
      case 'fireball': {
        const s = p.mesh.scale.x;
        fx.explosion(pos, 0.55 * s);
        E.aoe(pos, 3.2 * Math.max(1, s), 12 * s, { knock: 6 * Math.max(1, s), up: 3 * Math.max(1, s), burn: 2, exclude: hitEnemy });
        W.heatArea(pos, 3, 0.9);
        W.hitHydrants(pos, 1.2);
        for (const b of W.barriers) if (b.state === 'solid' && Math.hypot(b.pos.x - pos.x, b.pos.z - pos.z) < 3) W.heatBarrier(b, 0.3);
        for (const c of W.cars) if (c.state === 'parked' && Math.hypot(c.pos.x - pos.x, c.pos.z - pos.z) < 3 && pos.y < 2.5) W.igniteCar(c);
        W.igniteTreesNear(pos, 1.5 * Math.max(1, s));
        if (pos.y < 0.6) fx.decal('scorch', pos.x, pos.z, 2.4 * Math.max(1, s), 25);
        G.audio.play('explode', 0.08);
        if (s > 1.4) fx.shake(0.45); // a combo METEOR
        break;
      }
      case 'shard':
        fx.emit('add', pos, { count: 8, color: 0x5affa0, spread: 5, life: [0.15, 0.35], size: [0.06, 0.14], intensity: 2.5, grav: -10 });
        W.hitHydrants(pos, 0.6);
        break;
      case 'bullet': case 'ricochet':
        fx.sparks(pos, p.type === 'bullet' ? 0xffd070 : 0x8aff9a, 5, 5);
        W.hitHydrants(pos, 0.5);
        break;
      case 'water':
        fx.water(pos, 10, null, 3);
        if (pos.y < 0.8) W.addZone('puddle', pos.x, pos.z, 1.5, 18);
        G.audio.play('splash', 0.12);
        break;
      case 'oil':
        fx.emit('norm', pos, { add: false, count: 14, color: 0x0a0a0c, spread: 4, up: 2, life: [0.4, 0.8], size: [0.15, 0.3], grav: -16, alpha: 0.9 });
        W.addZone('oil', pos.x, pos.z, 2.2, 30);
        G.audio.play('splash', 0.12);
        break;
      case 'missile':
        fx.explosion(pos, 0.8);
        if (G.player.center(_v).distanceTo(pos) < 4.5) G.player.hurt(16, 'explosion');
        G.crystals.list.forEach((c) => { if (c.solid && Math.hypot(c.x - pos.x, c.z - pos.z) < 4) G.crystals.damage(c, 30); });
        if (pos.y < 0.6) fx.decal('scorch', pos.x, pos.z, 3, 25);
        G.audio.play('explode', 0.08);
        break;
      // the Undertow's chunks of road (they hurt round where they land, not only on a direct hit)
      case 'rock':
        fx.dust(pos, 12, 1.4, 0x6a5a44);
        fx.debris(pos, 0x4a3c30, 8, 7);
        G.audio.play('punch', 0.1);
        if (pos.y < 0.6) {
          fx.decal('crater', pos.x, pos.z, 2.2, 20);
          if (!p.direct && G.player.center(_v).distanceTo(pos) < 3) G.player.hurt(p.dmg * 0.6, 'explosion');
        }
        break;
      // the Overcast's bombs
      case 'bomb':
        fx.explosion(pos, 1.1);
        fx.shake(0.3);
        if (!p.direct && G.player.center(_v).distanceTo(pos) < 5.5) G.player.hurt(p.dmg, 'explosion');
        G.crystals.list.forEach((c) => { if (c.solid && Math.hypot(c.x - pos.x, c.z - pos.z) < 4.5) G.crystals.damage(c, 35); });
        W.smash(pos, 3);
        if (pos.y < 0.6) fx.decal('crater', pos.x, pos.z, 3.5, 30);
        G.audio.play('explode', 0.08);
        break;
      case 'car': {
        const car = p.car;
        fx.explosion(pos, 1.6);
        fx.shake(0.8);
        E.aoe(pos, 6.5, p.dmg, { knock: 20, up: 10, burn: 3 });
        W.smash(pos, 4);
        W.heatArea(pos, 4, 0.8);
        G.audio.play('explode');
        car.group.position.set(pos.x, 0, pos.z);
        car.group.rotation.set(0, car.group.rotation.y, 0);
        // shove the wreck out of any building it landed in
        const b = W.pointInBuilding(_v.set(pos.x, 0.5, pos.z));
        if (b) {
          const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
          const dx = pos.x - cx, dz = pos.z - cz;
          if (Math.abs(dx) / (b.maxX - b.minX) > Math.abs(dz) / (b.maxZ - b.minZ)) car.group.position.x = dx > 0 ? b.maxX + 2.3 : b.minX - 2.3;
          else car.group.position.z = dz > 0 ? b.maxZ + 2.3 : b.minZ - 2.3;
        }
        W.wreckCar(car);
        W.resolveCircle(car.group.position, 1.4);
        fx.decal('crater', car.group.position.x, car.group.position.z, 5, 40);
        break;
      }
      case 'tree': {
        // a whole tree crashing down: a wide sweep that flattens robots and sheds leaves everywhere
        // (a burning one sets them alight too)
        const t = p.tree, g = pos.clone().setY(Math.max(pos.y, 0.3));
        E.aoe(g.clone().setY(g.y + 1), 5.5, p.dmg, { knock: 18, up: 9, stun: 1.2, burn: t.fire ? 3 : 0 });
        W.smash(g, 3);
        W.propBurst(t, g.clone().setY(g.y + 2), 45);
        if (t.fire) { fx.emit('add', g.clone().setY(g.y + 1), { count: 50, color: 0xff7a20, spread: 9, up: 5, life: [0.3, 0.8], size: [0.3, 0.7], intensity: 2.4, drag: 1.2 }); W.heatArea(g, 5, 1); fx.decal('scorch', g.x, g.z, 5, 30); }
        fx.dust(g, 22, 2.4, 0x6a5a44);
        fx.ring(g, 0xd8c8a0, 1, 7, 0.45, { intensity: 0.8 });
        fx.shake(0.6);
        G.audio.play('land'); G.audio.play('crack');
        t.hp -= 2;
        W.fell(t, pos, Math.atan2(p.vel.x, p.vel.z));
        break;
      }
    }
  }

  update(dt) {
    const P = G.player, W = G.world, E = G.enemies;
    const pc = P.center(new V3());
    const M = G.mp;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      if (M) M.ghost = p.ghost;
      const sdt = p.owner === 'enemy' ? dt * G.projTimeScale : dt;
      p.life -= sdt;
      // missiles home a little
      if (p.type === 'missile') {
        const tc = M && p.target != null ? M.centerOf(p.target, _v3) : pc;
        const want = _v.subVectors(tc, p.pos).normalize().multiplyScalar(p.vel.length());
        p.vel.lerp(want, 1 - Math.exp(-1.6 * sdt));
        if (Math.random() < 0.7) G.fx.smoke(p.pos, 1, 0x555555, 0.5);
        G.fx.emit('add', p.pos, { count: 1, color: 0xff6a30, spread: 0.3, life: [0.1, 0.2], size: [0.3, 0.4], intensity: 2.5 });
      }
      p.vel.y += p.grav * sdt;
      p.pos.addScaledVector(p.vel, sdt);
      p.mesh.position.copy(p.pos);
      if (p.type === 'car') { p.mesh.rotation.x += p.spin.x * sdt; p.mesh.rotation.z += p.spin.z * sdt; }
      else if (p.type === 'tree') {
        // end over end about the middle of the tree (the group pivots at the trunk base)
        p.mesh.rotation.x += 7 * sdt;
        p.mesh.position.sub(_v.set(0, p.tree.top * 0.5, 0).applyEuler(p.mesh.rotation));
      }
      else if (p.type === 'rock') { p.mesh.rotation.x += p.spin.x * sdt; p.mesh.rotation.y += p.spin.y * sdt; }
      else if (p.type !== 'water' && p.type !== 'fireball' && p.type !== 'oil') p.mesh.quaternion.setFromUnitVectors(FWD, _v2.copy(p.vel).normalize());
      if (p.type === 'fireball') {
        G.fx.emit('add', p.pos, { count: 2, color: 0xff7020, spread: 0.6, life: [0.15, 0.35], size: [0.3 * p.mesh.scale.x, 0.5 * p.mesh.scale.x], grow: 0.4, intensity: 2.4, colorVar: 0.4 });
        if (Math.random() < 0.3) G.fx.smoke(p.pos, 1, 0x3a3634, 0.5);
      }
      if (p.type === 'car' && p.car.fire) G.fx.fire(p.pos, 1.2, 2);
      if (p.type === 'water' && Math.random() < 0.3) G.fx.water(p.pos, 1, null, 0.5);

      let dead = p.life <= 0;
      // world
      if (!dead && (p.pos.y <= (p.type === 'tree' ? 1.2 : 0.05) || W.pointInBuilding(p.pos))) { this.impact(p); dead = true; }
      if (!dead && p.owner === 'enemy') {
        const cr = G.crystals.hit(p.pos, p.r);
        if (cr) {
          G.crystals.damage(cr, p.type === 'missile' ? 30 : p.dmg * 1.2);
          G.fx.emit('add', p.pos, { count: 6, color: 0x7dffb0, spread: 4, life: [0.2, 0.4], size: [0.08, 0.15], intensity: 2 });
          if (p.type === 'water' || p.type === 'missile' || p.type === 'oil') this.impact(p);
          dead = true;
        } else {
          const dx = p.pos.x - P.pos.x, dz = p.pos.z - P.pos.z;
          const rr = P.radius + p.r;
          if (dx * dx + dz * dz < rr * rr && p.pos.y > P.pos.y - 0.2 && p.pos.y < P.pos.y + P.height + 0.2) {
            const res = P.hurt(p.dmg, p.dmgType, { source: p.source });
            if (res === 'ricochet') {
              // bounce off crystal towards the nearest robot
              const t = E.nearest(p.pos, 40);
              const dir = t ? E.center(t, _v).sub(p.pos).normalize() : p.vel.clone().negate().normalize().add(new V3(rand(-0.4, 0.4), rand(0, 0.4), rand(-0.4, 0.4))).normalize();
              p.vel.copy(dir).multiplyScalar(40);
              p.owner = 'player'; p.type = 'ricochet'; p.dmg = 12; p.life = 2;
              p.mesh.material = this.mat.ricochet;
              p.pos.addScaledVector(dir, 0.8);
              G.fx.sparks(p.pos, 0xaaffcc, 6, 6);
            } else if (res === 'dodge') {
              // passes by
            } else { p.direct = true; this.impact(p); dead = true; }
          }
        }
      } else if (!dead && p.owner === 'player') {
        for (const e of E.list) {
          if (e.dead || e.under || e.grabbed && (p.type === 'car' || p.type === 'tree')) continue;
          const c = E.center(e, _v);
          const rr = e.radius + p.r;
          if (c.distanceToSquared(p.pos) < rr * rr || (Math.hypot(c.x - p.pos.x, c.z - p.pos.z) < rr && Math.abs(c.y - p.pos.y) < e.height * 0.5 + p.r)) {
            if (p.type !== 'car' && p.type !== 'tree') E.damage(e, p.dmg, { knock: _v2.copy(p.vel).normalize().multiplyScalar(p.type === 'fireball' ? 5 : 2), burn: p.type === 'fireball' ? 2 : 0 });
            this.impact(p, e);
            dead = true;
            break;
          }
        }
        if (!dead) {
          for (const c of W.cars) {
            if (c === p.car || (c.state !== 'parked' && c.state !== 'wreck')) continue;
            if (p.pos.y < 1.7 && Math.abs(p.pos.x - c.pos.x) < c.hx + p.r * 0.5 && Math.abs(p.pos.z - c.pos.z) < c.hz + p.r * 0.5) {
              if (p.type === 'fireball') W.igniteCar(c);
              this.impact(p); dead = true; break;
            }
          }
        }
        // a fireball into a tree's crown sets it alight
        if (!dead && p.type === 'fireball') {
          for (const t of W.flammableTrees()) {
            const R = t.crown || 2;
            if (t.state === 'held' || W.crownPos(t, _v3).distanceToSquared(p.pos) > R * R) continue;
            W.igniteTree(t);
            this.impact(p); dead = true; break;
          }
        }
        if (!dead && p.pos.y < 2) {
          for (const b of W.barriers) {
            if (b.state !== 'solid') continue;
            if (Math.abs(p.pos.x - b.pos.x) < b.hx && Math.abs(p.pos.z - b.pos.z) < b.hz + p.r) {
              if (p.type === 'fireball') W.heatBarrier(b, 0.35);
              if (p.type === 'car' || p.type === 'tree') W.smash(p.pos, 2);
              this.impact(p); dead = true; break;
            }
          }
        }
      }
      if (dead) this.remove(i);
    }
    if (M) M.ghost = false;
  }
}
