import * as THREE from 'three';
import { BALLISTICS, WORLD } from '../core/GameConfig.js';
import { clamp, gaussianRandom } from '../core/MathUtils.js';
import { AMMO, AMMO_ORDER, powerToSpeed } from './AmmoCatalog.js';
import { simulateShot } from './Ballistics.js';

const _impact = new THREE.Vector3();

/**
 * Opposing commander. It solves the same ballistic problem as the player by
 * simulating candidate shots against the shared collision world, then picks an
 * ammunition type using expected damage versus resource cost.
 */
export class AIController {
  constructor({ shooter, target, terrain, combat, tanks, difficulty = 0.62 }) {
    this.shooter = shooter;
    this.target = target;
    this.terrain = terrain;
    this.combat = combat;
    this.tanks = tanks;
    this.difficulty = difficulty;
    this.missStreak = 0;
    this.lastPlan = null;
    this.thinking = false;
  }

  createContext() {
    return { terrain: this.terrain, tanks: this.tanks };
  }

  evaluateAmmo(ammoId, coarse = true) {
    const ammo = AMMO[ammoId];
    const shooter = this.shooter;
    const target = this.target;
    const context = this.createContext();
    const targetCenter = target.getDamageCenter();
    const elevationValues = coarse
      ? [16, 24, 32, 40, 48, 56, 64, 72, 79]
      : [];
    const powerValues = coarse ? [58, 64, 70, 76, 82, 88, 94, 100] : [];

    let best = null;
    const evaluate = (elevation, power, azimuth = 0) => {
      shooter.setAim(elevation, azimuth, true);
      shooter.snapAim();
      const muzzle = shooter.getMuzzleState();
      const speed = powerToSpeed(power, ammo, BALLISTICS);
      const shot = {
        position: muzzle.origin,
        direction: muzzle.direction,
        speed,
        gravity: WORLD.gravity,
        ammo,
      };
      // A short sampled trajectory is enough to measure crest clearance. It
      // costs little and keeps the commander from picking ridge-skimming shots.
      const prediction = simulateShot({
        shot,
        context,
        ignoreTankId: shooter.id,
        collect: true,
        sampleEvery: 6,
        targetPoint: targetCenter,
      });
      if (!prediction.impacts.length) {
        return null;
      }

      let damage = 0;
      let direct = false;
      let closestDistance = Number.POSITIVE_INFINITY;
      let mainImpact = null;
      for (const impact of prediction.impacts) {
        if (impact.dud || impact.type === 'out' || impact.type === 'expired') continue;
        mainImpact ??= impact;
        _impact.set(impact.point.x, impact.point.y, impact.point.z);
        closestDistance = Math.min(closestDistance, _impact.distanceTo(targetCenter));
        const isDirect = impact.type === 'tank' && impact.tankId === target.id;
        if (isDirect) direct = true;
        damage += this.combat.estimateDamage({
          position: _impact,
          ammo,
          targetTank: target,
          direct: isDirect,
        });
      }

      let minClearance = Number.POSITIVE_INFINITY;
      const points = prediction.trajectory ?? [];
      for (let i = 1; i < points.length - 1; i += 1) {
        const point = points[i];
        minClearance = Math.min(minClearance, point.y - this.terrain.heightAt(point.x, point.z));
      }
      if (!Number.isFinite(minClearance)) minClearance = 0;

      const selfDamage = mainImpact
        ? this.combat.estimateDamage({
            position: mainImpact.point,
            ammo,
            targetTank: shooter,
          })
        : 0;

      let score = damage;
      if (direct) score += 10;
      if (!Number.isFinite(closestDistance)) closestDistance = 120;
      score -= Math.min(9, closestDistance * 0.055);
      score -= Math.min(4, prediction.duration * 0.42);
      score += clamp((minClearance - 0.6) * 0.22, 0, 2.4);
      score -= Math.max(0, 24 - elevation) * 0.09;
      score -= target.alive ? selfDamage * 1.6 : 0;
      return {
        ammoId,
        ammo,
        elevation,
        power,
        azimuth,
        damage,
        direct,
        closestDistance,
        minClearance,
        flightTime: prediction.duration,
        prediction,
        score,
        shot,
      };
    };

    for (const elevation of elevationValues) {
      for (const power of powerValues) {
        const candidate = evaluate(elevation, power);
        if (candidate && (!best || candidate.score > best.score)) best = candidate;
      }
    }

    // Refine the best coarse solution locally for precise impact.
    if (best) {
      const centerElevation = best.elevation;
      const centerPower = best.power;
      for (let elevationOffset = -4; elevationOffset <= 4; elevationOffset += 1) {
        for (let powerOffset = -4; powerOffset <= 4; powerOffset += 1) {
          const elevation = clamp(centerElevation + elevationOffset, BALLISTICS.minElevation, BALLISTICS.maxElevation);
          const power = clamp(centerPower + powerOffset * 1.4, BALLISTICS.minPower, BALLISTICS.maxPower);
          const candidate = evaluate(elevation, power);
          if (candidate && (!best || candidate.score > best.score)) best = candidate;
        }
      }
    }

    return best;
  }

  chooseAmmo(candidates) {
    const targetRatio = this.target.getHealthRatio();
    let best = null;
    for (const candidate of candidates) {
      if (!candidate) continue;
      let cost = 0;
      if (candidate.ammoId === 'heavy') cost = 0.1;
      if (candidate.ammoId === 'cluster') cost = 0.07;
      if (this.shooter.inventory[candidate.ammoId] <= 1) cost += 0.06;

      let score = candidate.score * (1 - cost);
      if (this.target.health - candidate.damage <= 0) score += 8;
      if (candidate.ammoId === 'heavy' && targetRatio < 0.42) score += 2.5;
      if (candidate.ammoId === 'cluster' && targetRatio < 0.55 && candidate.damage > 0) {
        score += 2;
      }
      if (candidate.ammoId === 'standard') score += 1.2;

      if (!best || score > best.adjustedScore) {
        best = { ...candidate, adjustedScore: score };
      }
    }
    return best;
  }

  /** Shells this crew may actually fire: its dealt hand, in slot order. */
  availableAmmo() {
    const hand = this.shooter.hand?.length ? this.shooter.hand : AMMO_ORDER;
    return hand.filter((id) => this.shooter.canUseAmmo(id));
  }

  planShot() {
    this.thinking = true;
    const previousElevation = this.shooter.aim.elevation;
    const previousAzimuth = this.shooter.aim.azimuth;
    const candidates = [];

    for (const ammoId of this.availableAmmo()) {
      const candidate = this.evaluateAmmo(ammoId, true);
      if (candidate) candidates.push(candidate);
    }

    const best = this.chooseAmmo(candidates);

    if (!best) {
      this.shooter.setAim(previousElevation, previousAzimuth, true);
      const fallbackAmmo = this.availableAmmo()[0] ?? 'standard';
      return {
        ammoId: fallbackAmmo,
        elevation: 52,
        power: 70,
        azimuth: 0,
        expectedDamage: 0,
        confidence: 0.1,
        fallback: true,
      };
    }

    // A real commander is not a laser: add human-like aiming error, softened
    // after repeated misses to keep the duel flowing.
    const skillError = (1 - this.difficulty) * 1.65;
    const missRelief = Math.max(0.55, 1 - this.missStreak * 0.13);
    const angleSigma = (1.15 + skillError * 0.9) * missRelief;
    const powerSigma = (1.5 + skillError * 1.1) * missRelief;
    const azimuthSigma = (0.4 + skillError * 0.6) * missRelief;

    const elevation = clamp(
      best.elevation + gaussianRandom() * angleSigma,
      BALLISTICS.minElevation,
      BALLISTICS.maxElevation,
    );
    const power = clamp(
      best.power + gaussianRandom() * powerSigma,
      BALLISTICS.minPower,
      BALLISTICS.maxPower,
    );
    const azimuth = clamp(
      best.azimuth + gaussianRandom() * azimuthSigma,
      BALLISTICS.minAzimuth,
      BALLISTICS.maxAzimuth,
    );

    this.shooter.setAim(previousElevation, previousAzimuth, true);

    const plan = {
      ammoId: best.ammoId,
      ammo: best.ammo,
      elevation,
      power,
      azimuth,
      expectedDamage: best.damage,
      direct: best.direct,
      confidence: clamp(0.48 + best.score / 85, 0.35, 0.96),
      predictedImpact: best.prediction.impacts[0]?.point ?? null,
      flightTime: best.flightTime,
      reason: best.direct ? 'DIRECT SOLUTION' : best.damage > 0 ? 'SPLASH SOLUTION' : 'BALLISTIC SEARCH',
    };
    this.lastPlan = plan;
    this.thinking = false;
    return plan;
  }

  notifyResult(summary) {
    if (!summary) return;
    if (summary.totalDamage > 0) {
      this.missStreak = 0;
    } else {
      this.missStreak += 1;
    }
  }

  reset() {
    this.missStreak = 0;
    this.lastPlan = null;
    this.thinking = false;
  }
}
