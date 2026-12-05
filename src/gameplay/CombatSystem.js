import * as THREE from 'three';
import { COMBAT } from '../core/GameConfig.js';
import { clamp } from '../core/MathUtils.js';
import { payloadOf } from './WeaponSpec.js';
import { getStageAmmo } from './AmmoCatalog.js';
import { isPointInBounds } from './Ballistics.js';

const _damageCenter = new THREE.Vector3();
const _blastCenter = new THREE.Vector3();
const _impactPoint = new THREE.Vector3();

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
    this.preserveArmour = false;
  }

  hasLineOfSight(from, to) {
    if (this.terrain.lineOfSight) return this.terrain.lineOfSight(from, to);
    const distance = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    const { nearLimit, minSamples, maxSamples, sampleSpacing, groundClearance } = COMBAT.lineOfSight;
    if (distance < nearLimit) return true;
    const steps = clamp(Math.ceil(distance / sampleSpacing), minSamples, maxSamples);
    for (let i = 1; i < steps; i += 1) {
      const t = i / steps;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      const z = from.z + (to.z - from.z) * t;
      if (y < this.terrain.heightAt(x, z) + groundClearance) return false;
    }
    return true;
  }

  damageAtDistance(distance, ammo, direct = false) {
    const { damage, radius, fixed } = payloadOf(ammo, 'explosion') ?? { damage: 0, radius: 0 };
    if (!damage) return 0;
    if (direct) return fixed ? damage : Math.max(damage, damage * COMBAT.directHitMultiplier);
    if (radius <= 0 || distance > radius) return 0;
    const normalized = clamp(distance / radius, 0, 1);
    const falloff = Math.pow(1 - normalized, COMBAT.splashFalloff);
    return damage * falloff;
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

  /**
   * Damage forecast for a single impact. This is the one place that knows how an
   * impact translates into damage, so the HUD forecast, the AI valuation and the
   * live explosion can never drift apart: a staged shell is priced by the stage
   * that actually hit, and a shell that detonated under the ground is not
   * shielded by the heightfield it burrowed through.
   */
  estimateImpactDamage({ impact, ammo, targetTank, direct = null }) {
    if (!impact || !targetTank || impact.trace) return 0;
    const isDirect = direct ?? (impact.type === 'tank' && impact.tankId === targetTank.id);
    _impactPoint.set(impact.point.x, impact.point.y, impact.point.z);
    return this.estimateDamage({
      position: _impactPoint,
      ammo: getStageAmmo(ammo, impact.stage ?? 0),
      targetTank,
      direct: isDirect,
      ignoreLineOfSight: !this.blastUnitsAreAboveGround(impact),
    });
  }

  estimateVolleyDamage({ impacts, ammo, targetTank }) {
    let total = 0;
    for (const impact of impacts) {
      // A cluster dud is a real, non-exploding impact. It must never contribute
      // to the HUD damage forecast or the AI's target score.
      if (!impact || impact.dud || impact.type === 'out' || impact.type === 'expired') continue;
      total += this.estimateImpactDamage({ impact, ammo, targetTank });
    }
    return total;
  }

  carveShotTunnel(ammo, path) {
    if (ammo.terrain?.mode !== 'tunnel' || !path || path.length < 2) return false;
    const { boreRadius } = ammo.terrain;
    if (boreRadius != null) {
      return this.terrain.boreTunnel?.(path, boreRadius, { pierceWalls: ammo.dig?.pierceWalls }) ?? false;
    }
    return this.terrain.drillTunnel?.(path) ?? false;
  }

  resolveExplosion({
    position,
    ammo,
    ownerTank,
    impactType = 'terrain',
    directTankId = null,
    underground = false,
    tunnelPath = null,
    impactVelocity = null,
  }) {
    const blastPoint = new THREE.Vector3(position.x, position.y, position.z);
    _blastCenter.copy(blastPoint);
    const groundHeight = this.terrain.heightAt(blastPoint.x, blastPoint.z);
    const heightAboveGround = Math.max(0, blastPoint.y - groundHeight);
    const craterStrength = clamp(1 - heightAboveGround / COMBAT.craterHeightScale, COMBAT.craterMinStrength, 1);
    const { damage: baseDamage, radius } = payloadOf(ammo, 'explosion');
    const normal = impactType === 'terrain' ? this.terrain.normalAt(blastPoint.x, blastPoint.z) : null;

    const deformation = ammo.terrain ?? {};
    const terrainMode = deformation.mode ?? 'crater';
    const speed = Math.hypot(impactVelocity?.x ?? 0, impactVelocity?.z ?? 0);
    const heading = speed > 0
      ? { x: impactVelocity.x / speed, z: impactVelocity.z / speed }
      : { x: ownerTank?.facingSign ?? 1, z: 0 };
    let crater = false;
    if (isPointInBounds(blastPoint, COMBAT.deformationMargin) && terrainMode !== 'none') {
      if (terrainMode === 'raise') {
        const moundRadius = ammo.craterRadius * (deformation.radiusScale ?? COMBAT.defaultMoundRadiusScale) * craterStrength;
        const moundHeight = deformation.height * craterStrength;
        const mound = this.terrain.addMound(blastPoint, moundRadius, moundHeight, { chevron: deformation.chevron, heading });
        crater = true;
        this.bus.emit('terrain:raised', {
          position: blastPoint.clone(),
          radius: mound.radius,
          height: moundHeight,
          ammo,
        });
      } else if (terrainMode === 'wall') {
        crater = Boolean(this.terrain.raiseWall?.(blastPoint.x, blastPoint.z, ammo.terrain.height));
      } else if (terrainMode === 'clear') {
        crater = Boolean(this.terrain.clearAround?.(blastPoint, ammo.craterRadius));
      } else if (terrainMode === 'tunnel') {
        crater = this.carveShotTunnel(ammo, tunnelPath);
      } else {
        this.terrain.carveCrater(
          blastPoint,
          ammo.craterRadius * craterStrength,
          ammo.craterDepth * craterStrength,
          { run: deformation.run, flatBottom: deformation.flatBottom, rim: deformation.rim, heading },
        );
        crater = true;
        this.bus.emit('terrain:crater', {
          position: blastPoint.clone(),
          radius: ammo.craterRadius * craterStrength,
        });
      }
    }

    const destroyedProps = ammo.craterRadius > 0
      ? this.scenery?.onExplosion(blastPoint, ammo.craterRadius * COMBAT.propBlastRadiusScale) ?? 0
      : 0;

    const terrainEffect = crater ? deformation.label : null;
    if (terrainEffect && this.effects.earthBurst) {
      this.effects.earthBurst({ position: blastPoint, radius, color: ammo.presentation.trailColor });
    } else if (radius > 0) {
      this.effects.explosion({
        position: blastPoint,
        radius,
        color: ammo.presentation.trailColor,
        impactType,
        normal,
        intensity: clamp(radius / 5.2, 0.6, 1.55),
      });
    }

    const summary = {
      totalDamage: 0,
      hits: [],
      destroyed: [],
      crater,
      terrainEffect,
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
      // The scoring rules apply their own direct-hit multiplier.
      const scoreBase = direct ? baseDamage : damage;
      damage = Math.round(damage);
      if (damage < COMBAT.minDamage) continue;

      const hit = this.applyHit({
        tank,
        ammo,
        amount: damage,
        scoreBase,
        direct,
        blocked,
        ownerTank,
        point: _damageCenter,
        impactPoint: blastPoint,
        distance,
      });
      if (!hit) continue;
      summary.totalDamage += hit.amount;
      summary.hits.push(hit);
      if (hit.destroyed) summary.destroyed.push(tank);
    }

    // Impulse payloads are collected here but applied by Game at the end of the
    // volley: a tank that moves while submunitions are still flying would
    // invalidate the hit boxes the live and predicted simulations agree on.
    summary.impulses = [];
    const impulse = payloadOf(ammo, 'impulse');
    if (impulse) {
      const impulseRadius = impulse.radius ?? radius;
      for (const tank of this.tanks) {
        if (!tank?.alive) continue;
        const distance = tank.getDamageCenter().distanceTo(blastPoint);
        if (impulse.directOnly ? tank.id !== directTankId : impulseRadius <= 0 || distance > impulseRadius) continue;
        const falloff = impulse.directOnly ? 1 : clamp(1 - distance / impulseRadius, 0, 1);
        const dx = impulse.directOnly ? heading.x : tank.x - blastPoint.x;
        const dz = impulse.directOnly ? heading.z : tank.z - blastPoint.z;
        const length = Math.hypot(dx, dz) || 1;
        summary.impulses.push({
          tank,
          horizontal: (impulse.horizontal ?? COMBAT.defaultImpulseHorizontal) * falloff,
          vertical: (impulse.vertical ?? COMBAT.defaultImpulseVertical) * falloff,
          directionX: dx / length,
          directionZ: dz / length,
          distance,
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

/**
   * Applies damage to one tank and publishes the matching events. Every damage
   * source goes through here - shell blasts, burning zones and anything added
   * later - so armour rules, death handling and HUD feedback stay in one place.
   */
  applyHit({
    tank,
    ammo = null,
    amount = 0,
    scoreBase = amount,
    direct = false,
    blocked = false,
    ownerTank = null,
    point = null,
    impactPoint = null,
    distance = null,
    source = null,
  }) {
    if (!tank?.alive) return null;
    const rounded = Math.round(amount);
    if (rounded < COMBAT.minDamage) return null;
    const wasAlive = tank.alive;
    const applied = this.preserveArmour ? rounded : tank.damage(rounded);
    if (!applied) return null;
    const hit = {
      tank,
      amount: applied,
      scoreBase,
      ammo,
      owner: ownerTank,
      direct,
      blocked,
      self: tank === ownerTank,
      distance: distance ?? (point ? tank.getDamageCenter().distanceTo(point) : 0),
      destroyed: wasAlive && !tank.alive,
    };
    this.bus.emit('tank:damaged', {
      ...hit,
      point: tank.getDamageCenter().clone(),
      source: source ?? ammo?.id ?? 'damage',
      impactPoint: (impactPoint ?? point ?? tank.getDamageCenter()).clone(),
    });
    if (hit.destroyed) {
      this.detonateTankWreck(tank);
      this.bus.emit('tank:destroyed', {
        tank,
        killer: ownerTank,
        ammo,
      });
    }
    return hit;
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
