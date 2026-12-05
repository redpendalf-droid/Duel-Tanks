import * as THREE from 'three';
import { COMBAT, WORLD } from '../core/GameConfig.js';
import { clamp } from '../core/MathUtils.js';
import { isPointInBounds } from './Ballistics.js';

const _damageCenter = new THREE.Vector3();
const _blastCenter = new THREE.Vector3();

/**
 * Resolves explosions into terrain deformation, scenery destruction, damage,
 * status events and visual effects. The AI and trajectory HUD reuse
 * `estimateDamage` so their predictions follow the same rules.
 */
export class CombatSystem {
  constructor({ terrain, tanks, effects, scenery, bus }) {
    this.terrain = terrain;
    this.tanks = tanks;
    this.effects = effects;
    this.scenery = scenery;
    this.bus = bus;
    this.activeVolleys = new Set();
    this.lastSummary = null;
  }

  hasLineOfSight(from, to) {
    const distance = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    if (distance < 0.8) return true;
    const steps = Math.min(26, Math.max(8, Math.ceil(distance / 1.4)));
    for (let i = 1; i < steps; i += 1) {
      const t = i / steps;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      const z = from.z + (to.z - from.z) * t;
      if (y < this.terrain.heightAt(x, z) + 0.22) return false;
    }
    return true;
  }

  damageAtDistance(distance, ammo, direct = false) {
    const radius = ammo.blastRadius;
    if (!direct && distance > radius) return 0;
    const normalized = clamp(distance / radius, 0, 1);
    const falloff = Math.pow(1 - normalized, 1.25);
    const base = ammo.damage * (direct ? COMBAT.directHitMultiplier : falloff);
    return Math.max(direct ? ammo.damage : 0, base);
  }

  estimateDamage({ position, ammo, targetTank, direct = false, ignoreLineOfSight = false }) {
    if (!targetTank?.alive) return 0;
    const center = targetTank.getDamageCenter();
    const distance = center.distanceTo(position);
    let damage = this.damageAtDistance(distance, ammo, direct);
    if (damage <= 0) return 0;
    if (!direct && !ignoreLineOfSight && !this.hasLineOfSight(position, center)) {
      damage *= COMBAT.blockedLineOfSightMultiplier;
    }
    return Math.round(damage);
  }

  /**
   * Blast below the surface: the shell tunnelled into the ground, so the
   * heightfield above it must not shield the target from the explosion.
   */
  blastUnitsAreAboveGround(impact) {
    return impact?.underground !== true;
  }

  estimateVolleyDamage({ impacts, ammo, targetTank }) {
    let total = 0;
    for (const impact of impacts) {
      // A cluster dud is a real, non-exploding impact. It must never contribute
      // to the HUD damage forecast or the AI's target score.
      if (!impact || impact.dud || impact.type === 'out' || impact.type === 'expired') continue;
      const point = new THREE.Vector3(impact.point.x, impact.point.y, impact.point.z);
      const direct = impact.type === 'tank' && impact.tankId === targetTank.id;
      total += this.estimateDamage({
        position: point,
        ammo,
        ignoreLineOfSight: !this.blastUnitsAreAboveGround(impact),
        targetTank,
        direct,
        ignoreLineOfSight: false,
      });
    }
    return total;
  }

  resolveExplosion({
    position,
    ammo,
    ownerTank,
    impactType = 'terrain',
    directTankId = null,
    underground = false,
    source = null,
  }) {
    const blastPoint = new THREE.Vector3(position.x, position.y, position.z);
    _blastCenter.copy(blastPoint);
    const groundHeight = this.terrain.heightAt(blastPoint.x, blastPoint.z);
    const heightAboveGround = Math.max(0, blastPoint.y - groundHeight);
    const craterStrength = clamp(1 - heightAboveGround / 9, 0.35, 1);
    const radius = ammo.blastRadius;
    const normal = impactType === 'terrain' ? this.terrain.normalAt(blastPoint.x, blastPoint.z) : null;

    let crater = false;
    if (isPointInBounds(blastPoint, 1.2)) {
      this.terrain.carveCrater(
        blastPoint,
        ammo.craterRadius * craterStrength,
        ammo.craterDepth * craterStrength,
      );
      crater = true;
      this.bus.emit('terrain:crater', {
        position: blastPoint.clone(),
        radius: ammo.craterRadius * craterStrength,
      });
    }

    const destroyedProps = this.scenery?.onExplosion(blastPoint, ammo.craterRadius * 1.55) ?? 0;

    this.effects.explosion({
      position: blastPoint,
      radius,
      color: ammo.trailColor,
      impactType,
      normal,
      intensity: clamp(radius / 5.2, 0.6, 1.55),
    });

    const summary = {
      totalDamage: 0,
      hits: [],
      destroyed: [],
      crater,
      destroyedProps,
      ammo,
      owner: ownerTank,
      direct: Boolean(directTankId),
      point: blastPoint.clone(),
      impactType,
      underground,
    };

    for (const tank of this.tanks) {
      if (!tank?.alive) continue;
      _damageCenter.copy(tank.getDamageCenter());
      const distance = _damageCenter.distanceTo(blastPoint);
      const direct = tank.id === directTankId;
      if (!direct && distance > radius) continue;

      let damage = this.damageAtDistance(distance, ammo, direct);
      if (damage <= 0) continue;
      const blocked =
        !direct && !underground && !this.hasLineOfSight(blastPoint, _damageCenter);
      if (blocked) damage *= COMBAT.blockedLineOfSightMultiplier;
      damage = Math.round(damage);
      if (damage < COMBAT.minDamage) continue;

      const wasAlive = tank.alive;
      const applied = tank.damage(damage);
      if (!applied) continue;

      const hit = {
        tank,
        amount: applied,
        direct,
        blocked,
        self: tank === ownerTank,
        distance,
      };
      summary.totalDamage += applied;
      summary.hits.push(hit);
      this.bus.emit('tank:damaged', {
        ...hit,
        point: _damageCenter.clone(),
        source: ammo.id,
        impactPoint: blastPoint.clone(),
      });

      if (wasAlive && !tank.alive) {
        summary.destroyed.push(tank);
        this.detonateTankWreck(tank);
        this.bus.emit('tank:destroyed', {
          tank,
          killer: ownerTank,
          ammo,
        });
      }
    }

    if (summary.hits.some((hit) => hit.direct)) {
      summary.direct = true;
    }
    this.lastSummary = summary;
    this.bus.emit('combat:resolved', summary);

    if (!summary.direct && summary.totalDamage === 0) {
      this.bus.emit('combat:miss', { summary });
    }

    return summary;
  }

  detonateTankWreck(tank) {
    const center = tank.getDamageCenter();
    center.y += 0.8;
    this.effects.explosion({
      position: center,
      radius: 7.5,
      color: 0xff7f3c,
      impactType: 'tank',
      intensity: 1.5,
    });
    for (let i = 0; i < 3; i += 1) {
      const offset = new THREE.Vector3(
        (Math.random() - 0.5) * 2.5,
        Math.random() * 2.4,
        (Math.random() - 0.5) * 1.8,
      );
      this.effects.explosion({
        position: center.clone().add(offset),
        radius: 3.5,
        color: 0xffa150,
        impactType: 'tank',
        intensity: 0.75,
      });
    }
  }

  clear() {
    this.activeVolleys.clear();
    this.lastSummary = null;
  }
}
