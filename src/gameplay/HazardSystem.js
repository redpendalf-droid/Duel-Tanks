import { payloadOf } from './WeaponSpec.js';
import { COMBAT } from '../core/GameConfig.js';
import * as THREE from 'three';
import { clamp, damp } from '../core/MathUtils.js';

const FORWARD = new THREE.Vector3(0, 0, 1);
const _point = new THREE.Vector3();
const _flame = new THREE.Vector3();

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
    const zone = {
      id: this.nextId,
      position: { x: position.x, y: Math.max(position.y, ground) + 0.12, z: position.z },
      radius: hazard.radius ?? 5,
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
        const distance = center.distanceTo(_point.set(zone.position.x, zone.position.y, zone.position.z));
        if (distance > zone.radius) continue;
        const falloff = clamp(1 - distance / zone.radius, 0, 1);
        const amount = Math.round(zone.damagePerTurn * (COMBAT.hazardEdgeDamageRatio + COMBAT.hazardFalloffDamageRatio * falloff));
        const hit = this.combat?.applyHit({
          tank,
          ammo: zone.ammo,
          amount,
          ownerTank: zone.ownerTank,
          point: _point.clone(),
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
    zone.mesh.userData.ring.geometry.dispose();
    zone.mesh.userData.ring.material.dispose();
    zone.mesh.userData.core.geometry.dispose();
    zone.mesh.userData.core.material.dispose();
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
      const pulse = 0.28 + Math.sin(zone.age * 5.4) * 0.08;
      zone.mesh.userData.ring.material.opacity = damp(
        zone.mesh.userData.ring.material.opacity,
        pulse,
        9,
        dt,
      );
      const fading = zone.turnsLeft <= 1 ? 0.45 : 1;
      zone.mesh.userData.ring.scale.setScalar(fading);
      if (!emit) continue;
      for (let i = 0; i < 2; i += 1) {
        const angle = (zone.id * 1.7 + zone.age * 2.3 + i * 3.1) % (Math.PI * 2);
        const radius = zone.radius * (0.25 + 0.6 * ((i * 0.37 + zone.age) % 1));
        _flame.set(
          zone.position.x + Math.cos(angle) * radius,
          zone.position.y + 0.1,
          zone.position.z + Math.sin(angle) * radius,
        );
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
    for (const zone of this.zones) {
      const distance = center.distanceTo(_point.set(zone.position.x, zone.position.y, zone.position.z));
      if (distance > zone.radius) continue;
      const falloff = clamp(1 - distance / zone.radius, 0, 1);
      total += Math.round(zone.damagePerTurn * (COMBAT.hazardEdgeDamageRatio + COMBAT.hazardFalloffDamageRatio * falloff));
    }
    return total;
  }

  /** Zones intersecting a point, used by the AI when scoring a landing spot. */
  zonesNear(position, padding = 0) {
    return this.zones.filter(
      (zone) =>
        Math.hypot(zone.position.x - position.x, zone.position.z - position.z) <=
        zone.radius + padding,
    );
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