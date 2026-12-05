import * as THREE from 'three';
import { AI, COMBAT, MOVE, TERRAIN } from '../core/GameConfig.js';
import { clamp } from '../core/MathUtils.js';
import { isPointInBounds } from './Ballistics.js';
import { computeDownhillFootprint, hazardDamage } from './HazardSystem.js';
import { stepTarget } from './Movement.js';
import { TerrainVolume } from './TerrainVolume.js';
import { surfaceHullY } from './TankJump.js';
import { payloadOf } from './WeaponSpec.js';

const hull = TERRAIN.volume;
const groundDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** Shared terrain pose for the rendered hull and hypothetical firing positions. */
export function terrainPose(terrain, { x, y, z }, facingSign, maxChange = Infinity) {
  const center = terrain.heightAt(x, z);
  const support = terrain.tankSupport?.(x, z, y, maxChange);
  const roof = y + hull.hullHeight;
  if (center >= roof && terrain.isSolid?.(x, roof, z) && !support?.belowSurface) {
    return { x, y, z, buried: true, inTunnel: false, pitch: 0, bank: 0 };
  }
  if (support?.belowSurface) {
    return { x, y: support.y, z, buried: false, inTunnel: support.inTunnel, pitch: 0, bank: 0, belowSurface: true };
  }
  const front = terrain.heightAt(x + facingSign * hull.hullHalfLength, z);
  const back = terrain.heightAt(x - facingSign * hull.hullHalfLength, z);
  const left = terrain.heightAt(x, z - hull.hullHalfWidth);
  const right = terrain.heightAt(x, z + hull.hullHalfWidth);
  return { x, y: surfaceHullY(front, back, center), z, buried: false, inTunnel: false,
    pitch: Math.atan2(front - back, hull.hullHalfLength * 2), bank: Math.atan2(right - left, 3.3) * 0.32 };
}

function projectedTank(tank, pose) {
  const center = tank.getDamageCenter();
  center.add(new THREE.Vector3(pose.x - tank.x, pose.y - tank.baseY, pose.z - tank.z));
  return {
    id: tank.id, alive: tank.alive, health: tank.health, x: pose.x, baseY: pose.y, z: pose.z,
    buried: pose.buried, inTunnel: pose.inTunnel, facingSign: tank.facingSign, moveSteps: tank.moveSteps,
    getHealthRatio: () => tank.getHealthRatio(),
    getDamageCenter: () => center.clone(),
  };
}

export class BoardEvaluator {
  constructor({ terrain, combat, hazards, target }) {
    Object.assign(this, { terrain, combat, hazards, target });
  }

  positions(shooter) {
    const positions = [{ direction: 0, shooter, pose: null }];
    for (const direction of [1, -1]) {
      if (!shooter.canStep?.(direction)) continue;
      const to = stepTarget({ x: shooter.x, z: shooter.z, facingSign: shooter.facingSign, direction });
      // Track the connected floor along the same sweep used by the movement predicate.
      let y = shooter.baseY;
      const samples = Math.ceil(MOVE.stepDistance / hull.sampleSpacing);
      for (let i = 1; i <= samples; i += 1) {
        const x = shooter.x + (to.x - shooter.x) * i / samples;
        y = this.terrain.tankSupport?.(x, to.z, y, MOVE.maxRise / 3)?.y ?? y;
      }
      const pose = terrainPose(this.terrain, { ...to, y }, shooter.facingSign ?? 1);
      if (!pose.buried) positions.push({ direction, shooter: projectedTank(shooter, pose), pose });
    }
    return positions;
  }

  describe(shooter) {
    const origin = shooter.getDamageCenter();
    const target = this.target.getDamageCenter();
    const lineOfSight = this.combat.hasLineOfSight(origin, target);
    const wallHit = this.terrain.firstWallHit?.(origin, target);
    const distance = groundDistance(origin, target);
    let ridgeHeight = 0;
    let ridgePoint = null;
    // Measure the highest obstruction along the sight line, including off-centre ridges.
    for (let i = 1; i < 16; i += 1) {
      const point = origin.clone().lerp(target, i / 16);
      const surface = this.terrain.heightAt(point.x, point.z);
      const rise = surface - point.y;
      if (rise > ridgeHeight && !this.terrain.volume?.isVoid(point.x, point.y, point.z)) {
        ridgeHeight = rise;
        ridgePoint = point.setY(surface);
      }
    }
    return {
      origin, target, distance, lineOfSight, ridgeHeight, ridgePoint,
      wallPoint: wallHit == null ? null : origin.clone().lerp(target, wallHit),
      dugIn: !lineOfSight || this.target.inTunnel || this.target.buried,
      fire: this.hazards?.forecast(shooter) ?? 0,
      inTunnel: Boolean(shooter.inTunnel),
    };
  }

  positionValue(board, original, { scored, remaining, ownRatio }) {
    const fire = (original.fire - board.fire) * (scored ? 1.5 : 2);
    const shelter = remaining > 1 && board.inTunnel && !original.inTunnel ? 8 : 0;
    const sight = board.lineOfSight && !original.lineOfSight ? 4 : 0;
    const advance = original.distance > AI.valuation.far.distance
      ? (original.distance - board.distance) * 0.45 : 0;
    const defense = !scored && ownRatio < 0.4 && original.lineOfSight && !board.lineOfSight ? 3 : 0;
    return fire + shelter + sight + advance + defense;
  }

  effect({ ammo, impacts, prediction, shooter, situation }) {
    const { board, remaining, scored, ownRatio, ahead } = situation;
    const impact = impacts[0];
    if (!impact) return { value: 0 };
    const point = impact.point;
    const terrain = this.terrain;
    const setupValue = remaining > 1 ? 1 : 0;
    const deformation = ammo.terrain;
    const canDeform = isPointInBounds(point, COMBAT.deformationMargin);
    if (ammo.delivery === 'self') {
      if (impact.blocked) return { value: -8 };
      const landing = terrainPose(terrain, point, shooter.facingSign ?? 1);
      const value = this.positionValue(this.describe(projectedTank(shooter, landing)), board, situation);
      return { value: value - 4, tactic: 'relocate' };
    }
    const hazard = payloadOf(ammo, 'hazard');
    if (hazard) {
      const radius = hazard.radius;
      if (groundDistance(point, board.target) > radius + (hazard.spread?.downhillReach ?? 0) + 1
        && groundDistance(point, board.origin) > radius + (hazard.spread?.downhillReach ?? 0) + 1) return { value: 0 };
      const footprint = hazard.spread ? computeDownhillFootprint(terrain, point, radius, hazard.spread) : null;
      const zone = { position: point, radius, footprint, damagePerTurn: hazard.damagePerTurn };
      const victim = hazardDamage(terrain, zone, this.target, board.target);
      const self = hazardDamage(terrain, zone, shooter, board.origin);
      return { value: victim * Math.min(hazard.turns, remaining * 2, 2) - self * 2.5, tactic: victim ? 'burn' : undefined };
    }
    if (!canDeform || !setupValue) return { value: 0 };
    if (deformation?.mode === 'raise') {
      const strength = clamp(1 - Math.max(0, point.y - terrain.heightAt(point.x, point.z)) / COMBAT.craterHeightScale, COMBAT.craterMinStrength, 1);
      const radius = ammo.craterRadius * (deformation.radiusScale ?? COMBAT.defaultMoundRadiusScale) * strength;
      const chevron = deformation.chevron;
      const velocity = impact.velocity;
      const speed = Math.hypot(velocity?.x ?? 0, velocity?.z ?? 0);
      const hx = speed ? velocity.x / speed : shooter.facingSign;
      const hz = speed ? velocity.z / speed : 0;
      const raised = (x, z, y) => {
        const dx = x - point.x;
        const dz = z - point.z;
        let distance = Math.hypot(dx, dz);
        if (chevron) {
          const forward = dx * hx + dz * hz;
          const lateral = Math.abs(-dx * hz + dz * hx);
          const { run, spread } = chevron;
          const t = clamp((forward * run + lateral * spread) / (run ** 2 + spread ** 2), 0, 1);
          distance = Math.hypot(forward - run * t, lateral - spread * t);
        }
        const fraction = distance / radius;
        const profile = TERRAIN.mound;
        const multiplier = fraction < 1
          ? (1 - fraction) ** profile.falloff * (Math.cos(fraction * Math.PI) * profile.crownHeight + profile.crownBase)
          : clamp((profile.skirtRadiusScale - fraction) / (profile.skirtRadiusScale - 1), 0, 1) ** profile.skirtFalloff * profile.skirtHeight;
        return Math.min(TERRAIN.ceiling, y + deformation.height * strength * multiplier);
      };
      const after = (center) => terrain.heightAt(center.x, center.z, raised);
      const buries = (tank, center) => !tank.buried && !tank.inTunnel && after(center) >= tank.baseY + hull.hullHeight;
      if (buries(shooter, board.origin)) return { value: -60 };
      if (buries(this.target, board.target)) {
        const urgency = scored ? (ahead ? 5 : 0) : 42 * clamp((0.5 - ownRatio) / 0.25, 0, 1);
        return { value: 32 + urgency, tactic: 'bury' };
      }
      return { value: Math.min(8, (after(board.target) - terrain.heightAt(board.target.x, board.target.z)) * 2) };
    }
    if (deformation?.mode === 'wall' && board.lineOfSight) {
      const t = (point.x - board.origin.x) / (board.target.x - board.origin.x);
      if (!(t > 0 && t < 1)) return { value: 0 };
      const line = board.origin.clone().lerp(board.target, t);
      const ground = terrain.heightAt(point.x, point.z);
      if (Math.abs(line.z - point.z) > hull.wallWidth / 2 || line.y > ground + deformation.height || line.y < ground
        || Math.abs(point.x - board.origin.x) <= hull.hullHalfLength + hull.wallThickness / 2
        || Math.abs(point.x - board.target.x) <= hull.hullHalfLength + hull.wallThickness / 2) return { value: 0 };
      const urgency = scored ? (ahead ? 8 : 0) : 56 * clamp((0.5 - ownRatio) / 0.25, 0, 1);
      return { value: 14 + urgency + 3 * (1 - t), tactic: 'wall' };
    }
    if (deformation?.mode === 'clear' || (deformation?.mode === 'crater' && deformation.run)) {
      const reach = ammo.craterRadius;
      if (deformation.mode === 'clear' && board.wallPoint && groundDistance(point, board.wallPoint) < reach * 0.85) {
        return { value: 27, tactic: 'clear' };
      }
      if (board.ridgePoint && groundDistance(point, board.ridgePoint) < reach && board.ridgeHeight > 1) {
        return { value: Math.min(24, 6 + board.ridgeHeight * 2), tactic: 'clear' };
      }
    }
    if (deformation?.mode === 'tunnel' && !deformation.boreRadius && !shooter.inTunnel && shooter.moveSteps !== 0) {
      const path = prediction.tunnelPath;
      const entry = path?.[0];
      if (entry && terrain.drillRamp && groundDistance(entry, board.origin) <= MOVE.stepDistance * 2
        && Math.abs(entry.z - shooter.z) < hull.tunnelCarveRadius - hull.hullHalfWidth) {
        const volume = new TerrainVolume({ surface: (x, z) => terrain.heightAt(x, z), cellX: terrain.cellX, cellZ: terrain.cellZ });
        volume.columns = new Map(terrain.volume.columns);
        volume.walls = terrain.volume.walls;
        volume.carveTunnel(terrain.drillRamp(path), hull.tunnelCarveRadius, { height: hull.tunnelHeight, followFloor: true });
        const forecast = Object.create(terrain);
        forecast.volume = volume;
        let from = { x: shooter.x, y: shooter.baseY, z: shooter.z };
        for (let step = 0; step < Math.min(shooter.moveSteps ?? 2, 2); step += 1) {
          const to = stepTarget({ ...from, facingSign: shooter.facingSign, direction: 1 });
          if (forecast.tankStep(from, to) === false) break;
          const samples = Math.ceil(MOVE.stepDistance / hull.sampleSpacing);
          let y = from.y;
          for (let i = 1; i <= samples; i += 1) {
            const x = from.x + (to.x - from.x) * i / samples;
            y = forecast.tankSupport(x, to.z, y, MOVE.maxRise / 3)?.y ?? y;
          }
          const pose = terrainPose(forecast, { ...to, y }, shooter.facingSign);
          if (pose.inTunnel) return { value: 22 + (board.fire > 0 ? 8 : 0) - step * 2, tactic: 'tunnel' };
          from = pose;
        }
      }
    }
    return { value: 0 };
  }
}
