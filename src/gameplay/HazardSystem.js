import { payloadOf } from './WeaponSpec.js';
import { COMBAT, TERRAIN, WORLD } from '../core/GameConfig.js';
import * as THREE from 'three';
import { clamp, damp } from '../core/MathUtils.js';

const SURFACE_OFFSET = 0.12;
const SPREAD_NEIGHBORS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const _point = new THREE.Vector3();
const _flame = new THREE.Vector3();

/** A bounded surface flood from the point below the impact. */
export function computeDownhillFootprint(terrain, position, radius, spread) {
  const step = Math.max(0.5, spread.step ?? 1);
  const reach = radius + (spread.downhillReach ?? 4);
  const maxRise = spread.maxRise ?? 0.3;
  const x = clamp(position.x, WORLD.minX, WORLD.maxX);
  const z = clamp(position.z, WORLD.minZ, WORLD.maxZ);
  const origin = { x, y: terrain.heightAt(x, z) + SURFACE_OFFSET, z };
  const cells = [{ ...origin, ix: 0, iz: 0, distance: 0 }];
  const occupied = new Map([['0,0', cells[0]]]);
  for (let i = 0; i < cells.length; i += 1) {
    const from = cells[i];
    for (const [dx, dz] of SPREAD_NEIGHBORS) {
      const ix = from.ix + dx;
      const iz = from.iz + dz;
      const key = `${ix},${iz}`;
      const distance = Math.hypot(ix, iz) * step;
      if (distance > reach || occupied.has(key)) continue;
      const x = origin.x + ix * step;
      const z = origin.z + iz * step;
      if (x < WORLD.minX || x > WORLD.maxX || z < WORLD.minZ || z > WORLD.maxZ) continue;
      const y = terrain.heightAt(x, z) + SURFACE_OFFSET;
      if (y - from.y > maxRise || (distance > radius && origin.y - y <= maxRise)) continue;
      const to = { x, y, z, ix, iz, distance };
      if (terrain.firstWallHit?.(from, to) != null) continue;
      occupied.set(key, to);
      cells.push(to);
    }
  }
  return { origin, step, reach, cells, occupied };
}

function footprintCell(footprint, position) {
  const ix = Math.round((position.x - footprint.origin.x) / footprint.step);
  const iz = Math.round((position.z - footprint.origin.z) / footprint.step);
  return footprint.occupied.get(`${ix},${iz}`);
}

function burnFalloff(terrain, zone, tank, center) {
  if (zone.footprint) {
    const cell = footprintCell(zone.footprint, center);
    if (!cell || tank.inTunnel || tank.isAirborne) return null;
    const ground = terrain.heightAt(center.x, center.z) + SURFACE_OFFSET;
    const height = center.y - ground;
    if (height < 0 || height > TERRAIN.volume.hullCenter + 1) return null;
    const cellSurface = { x: cell.x, y: terrain.heightAt(cell.x, cell.z) + SURFACE_OFFSET, z: cell.z };
    if (terrain.firstWallHit?.(cellSurface, { x: center.x, y: ground, z: center.z }) != null) return null;
    return clamp(1 - cell.distance / zone.footprint.reach, 0, 1);
  }
  const { x, y, z } = zone.position;
  const distance = Math.hypot(center.x - x, center.y - y, center.z - z);
  return distance <= zone.radius ? 1 - distance / zone.radius : null;
}

export function hazardDamage(terrain, zone, tank, center) {
  const falloff = burnFalloff(terrain, zone, tank, center);
  if (falloff === null) return 0;
  return Math.round(zone.damagePerTurn * (COMBAT.hazardEdgeDamageRatio + COMBAT.hazardFalloffDamageRatio * falloff));
}

function paintFootprint(geometry, terrain) {
  const positions = geometry.getAttribute('position');
  for (let i = 0; i < positions.count; i += 1) {
    positions.setY(i, terrain.heightAt(positions.getX(i), positions.getZ(i)) + SURFACE_OFFSET);
  }
  positions.needsUpdate = true;
  geometry.computeBoundingSphere();
}

function footprintGeometry(footprint, terrain) {
  const positions = [];
  const half = footprint.step / 2;
  for (const { x, z } of footprint.cells) {
    const left = Math.max(WORLD.minX, x - half);
    const right = Math.min(WORLD.maxX, x + half);
    const front = Math.max(WORLD.minZ, z - half);
    const back = Math.min(WORLD.maxZ, z + half);
    positions.push(left, 0, front, left, 0, back, right, 0, front);
    positions.push(right, 0, front, left, 0, back, right, 0, back);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  paintFootprint(geometry, terrain);
  return geometry;
}

/**
 * Persistent battle-field hazards. Currently a single kind is used, the burning
 * pool an incendiary shell leaves behind, but everything is driven by the
 * catalog: a weapon carries a `hazard` block and this system turns a live
 * explosion into a zone that ticks at the start of every turn.
 *
 * The system owns only presentation and pacing. Damage is handed to
 * `CombatSystem.applyHit`, so hazards use exactly the same armour, death and
 * event rules as a shell.
 */
export class HazardSystem {
  constructor({ scene, terrain, tanks, combat, effects, bus }) {
    this.scene = scene;
    this.terrain = terrain;
    this.tanks = tanks;
    this.combat = combat;
    this.effects = effects;
    this.bus = bus;
    this.zones = [];
    this.group = new THREE.Group();
    this.group.name = 'hazards';
    this.scene.add(this.group);
    this.nextId = 1;
    this.flameTimer = 0;
  }

  /** Catalog-driven spawn: weapons without a hazard block are ignored. */
  spawn({ position, ammo, ownerTank = null }) {
    const hazard = payloadOf(ammo, 'hazard');
    if (!hazard || !position) return null;
    const ground = this.terrain.heightAt(position.x, position.z);
    const radius = hazard.radius ?? 5;
    const footprint = hazard.spread ? computeDownhillFootprint(this.terrain, position, radius, hazard.spread) : null;
    const zone = {
      id: this.nextId,
      position: footprint?.origin ?? { x: position.x, y: Math.max(position.y, ground) + SURFACE_OFFSET, z: position.z },
      radius,
      footprint,
      terrainRevision: this.terrain.revision,
      damagePerTurn: hazard.damagePerTurn ?? 6,
      turnsLeft: hazard.turns ?? 2,
      turns: hazard.turns ?? 2,
      color: hazard.color ?? 0xff7a3c,
      ammo,
      ownerTank,
      age: 0,
    };
    this.nextId += 1;
    zone.mesh = this.createVisual(zone);
    this.group.add(zone.mesh);
    this.zones.push(zone);
    this.effects.explosion({
      position: _point.set(zone.position.x, zone.position.y + 0.4, zone.position.z),
      radius: zone.radius * 1.15,
      color: zone.color,
      impactType: 'terrain',
      intensity: 0.85,
    });
    this.bus?.emit('hazard:spawned', { zone });
    return zone;
  }

  createVisual(zone) {
    const group = new THREE.Group();
    if (zone.footprint) {
      const surface = new THREE.Mesh(
        footprintGeometry(zone.footprint, this.terrain),
        new THREE.MeshBasicMaterial({ color: zone.color, transparent: true, opacity: 0.34, depthWrite: false, toneMapped: false }),
      );
      surface.renderOrder = 3;
      group.add(surface);
      group.userData.surface = surface;
      return group;
    }
    group.position.set(zone.position.x, zone.position.y + 0.05, zone.position.z);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(zone.radius * 0.42, zone.radius, 48, 1),
      new THREE.MeshBasicMaterial({
        color: zone.color,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 3;
    group.add(ring);
    const core = new THREE.Mesh(
      new THREE.CircleGeometry(zone.radius * 0.42, 32),
      new THREE.MeshBasicMaterial({
        color: zone.color,
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    core.rotation.x = -Math.PI / 2;
    core.position.y = 0.02;
    core.renderOrder = 3;
    group.add(core);
    group.userData.ring = ring;
    group.userData.core = core;
    return group;
  }

  /**
   * Burns everything standing in a zone. Called once at the start of a turn:
   * the result is a summary the HUD can present and the AI can reason about.
   */
  tickTurn({ label = 'hazard' } = {}) {
    const summary = { label, zones: [], hits: [], destroyed: [], totalDamage: 0 };
    if (this.zones.length === 0) return summary;

    for (const zone of [...this.zones]) {
      zone.turnsLeft -= 1;
      const hitZones = [];
      for (const tank of this.tanks) {
        if (!tank?.alive) continue;
        const center = tank.getDamageCenter();
        const amount = hazardDamage(this.terrain, zone, tank, center);
        if (amount <= 0) continue;
        const hit = this.combat?.applyHit({
          tank,
          ammo: zone.ammo,
          amount,
          ownerTank: zone.ownerTank,
          point: new THREE.Vector3(zone.position.x, zone.position.y, zone.position.z),
          source: `${zone.ammo.id}:burn`,
        });
        if (!hit) continue;
        summary.hits.push(hit);
        summary.totalDamage += hit.amount;
        if (hit.destroyed) summary.destroyed.push(tank);
        hitZones.push(tank);
        this.effects.flame({
          position: center.clone(),
          velocity: new THREE.Vector3(0, 2.4, 0),
          size: 0.9,
          life: 0.5,
        });
      }
      this.effects.addLight(zone.position, zone.color, 80, zone.radius * 3.4, 0.32);
      summary.zones.push({
        zone,
        hits: hitZones.length,
        expired: zone.turnsLeft <= 0,
      });
      if (zone.turnsLeft <= 0) this.expire(zone);
    }

    this.bus?.emit('hazard:tick', summary);
    return summary;
  }

  expire(zone) {
    const index = this.zones.indexOf(zone);
    if (index >= 0) this.zones.splice(index, 1);
    this.group.remove(zone.mesh);
    for (const mesh of zone.mesh.children) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.bus?.emit('hazard:expired', { zone });
  }

  update(dt) {
    if (this.zones.length === 0) return;
    // Flames are cheap particles: a couple per second per zone is enough to
    // read as a burning pool without touching the frame budget.
    this.flameTimer += dt;
    const emit = this.flameTimer >= 0.12;
    if (emit) this.flameTimer = 0;
    for (const zone of this.zones) {
      zone.age += dt;
      const { surface, ring } = zone.mesh.userData;
      const fading = zone.turnsLeft <= 1 ? 0.45 : 1;
      const pulse = 0.28 + Math.sin(zone.age * 5.4) * 0.08;
      const overlay = surface ?? ring;
      overlay.material.opacity = damp(overlay.material.opacity, surface ? pulse * fading : pulse, 9, dt);
      if (surface && zone.terrainRevision !== this.terrain.revision) {
        paintFootprint(surface.geometry, this.terrain);
        zone.terrainRevision = this.terrain.revision;
      }
      ring?.scale.setScalar(fading);
      if (!emit) continue;
      for (let i = 0; i < 2; i += 1) {
        const angle = (zone.id * 1.7 + zone.age * 2.3 + i * 3.1) % (Math.PI * 2);
        const radius = zone.radius * (0.25 + 0.6 * ((i * 0.37 + zone.age) % 1));
        if (surface) {
          const cells = zone.footprint.cells;
          const cell = cells[(Math.floor(zone.age / 0.12) * 31 + i * 53) % cells.length];
          _flame.set(cell.x, this.terrain.heightAt(cell.x, cell.z) + SURFACE_OFFSET, cell.z);
        } else {
          _flame.set(
            zone.position.x + Math.cos(angle) * radius,
            zone.position.y + 0.1,
            zone.position.z + Math.sin(angle) * radius,
          );
        }
        this.effects.flame({
          position: _flame.clone(),
          velocity: new THREE.Vector3(Math.cos(angle) * 0.4, 2.6, Math.sin(angle) * 0.4),
          size: 0.7,
          life: 0.55,
        });
      }
      this.effects.smoke({
        position: _flame.set(zone.position.x, zone.position.y + 0.8, zone.position.z).clone(),
        velocity: new THREE.Vector3(0, 1.4, 0),
        size: 1.5,
        life: 2.2,
        opacity: 0.22,
        color: 0x3b3229,
      });
    }
  }

  /** Damage a tank would suffer if it started its turn inside a zone. */
  forecast(tank) {
    if (!tank?.alive) return 0;
    let total = 0;
    const center = tank.getDamageCenter();
    for (const zone of this.zones) total += hazardDamage(this.terrain, zone, tank, center);
    return total;
  }

  /** Zones intersecting a point, used by the AI when scoring a landing spot. */
  zonesNear(position, padding = 0) {
    return this.zones.filter((zone) => {
      if (!zone.footprint) {
        return Math.hypot(zone.position.x - position.x, zone.position.z - position.z) <= zone.radius + padding;
      }
      if (padding === 0) return Boolean(footprintCell(zone.footprint, position));
      const half = zone.footprint.step / 2;
      return zone.footprint.cells.some(({ x, z }) => {
        const dx = Math.max(0, Math.abs(x - position.x) - half);
        const dz = Math.max(0, Math.abs(z - position.z) - half);
        return Math.hypot(dx, dz) <= padding;
      });
    });
  }

  clear() {
    for (const zone of [...this.zones]) this.expire(zone);
    this.zones = [];
    this.flameTimer = 0;
  }

  dispose() {
    this.clear();
    this.scene.remove(this.group);
  }

  state() {
    return this.zones.map((zone) => ({
      id: zone.id,
      x: zone.position.x,
      z: zone.position.z,
      radius: zone.radius,
      turnsLeft: zone.turnsLeft,
      damagePerTurn: zone.damagePerTurn,
      ammo: zone.ammo.id,
    }));
  }
}