import { MOVE, WORLD } from '../core/GameConfig.js';

/**
 * The same walkability predicate drives the player's step button and the AI.
 * Volume-aware terrain also checks the swept path and tunnel clearance.
 *
 * A tank drives along its facing axis only; each step is one `MOVE.stepDistance`
 * long and is refused unless the destination is walkable ground.
 */

/** Centered difference gradient magnitude of the surface at a point. */
export function slopeMagnitude(terrain, x, z) {
  if (!terrain?.slopeAt) return 0;
  const slope = terrain.slopeAt(x, z);
  return Math.hypot(slope?.x ?? 0, slope?.z ?? 0);
}

/** Destination of one step. `direction` +1 walks toward the enemy. */
export function stepTarget({ x, z, direction = 1, facingSign = 1, distance = MOVE.stepDistance }) {
  const sign = direction < 0 ? -1 : 1;
  return { x: x + sign * facingSign * distance, z };
}

/**
 * Samples the hull footprint (centre plus four corners) and reports the ground
 * the tank would stand on.
 */
export function sampleFootprint(terrain, x, z, footprint = MOVE.footprint) {
  const offsets = [
    [0, 0],
    [footprint, 0],
    [-footprint, 0],
    [0, footprint],
    [0, -footprint],
  ];
  let lowest = Infinity;
  let highest = -Infinity;
  let steepest = 0;
  for (const [dx, dz] of offsets) {
    const px = x + dx;
    const pz = z + dz;
    const height = terrain.heightAt(px, pz);
    lowest = Math.min(lowest, height);
    highest = Math.max(highest, height);
    steepest = Math.max(steepest, slopeMagnitude(terrain, px, pz));
  }
  return { lowest, highest, rise: highest - lowest, steepest };
}

/**
 * Is there at least one way out of this spot? A crater is a trap when both
 * probes along the driving axis demand climbing more than one step-height out
 * of a wall that is too steep to drive on.
 */
export function hasWalkableExit(terrain, x, z, facingSign = 1) {
  const here = terrain.heightAt(x, z);
  const probe = Math.max(MOVE.footprint, MOVE.stepDistance * 0.5);
  let escapes = 0;
  for (const direction of [1, -1]) {
    const exitX = x + direction * facingSign * probe;
    const climb = terrain.heightAt(exitX, z) - here;
    const tooSteep = slopeMagnitude(terrain, exitX, z) > MOVE.maxSlope;
    if (climb <= MOVE.maxDrop * 2 && !tooSteep) escapes += 1;
  }
  return escapes > 0;
}

function tankX(tank) {
  if (!tank) return null;
  if (Number.isFinite(tank.x)) return tank.x;
  if (Number.isFinite(tank.model?.position?.x)) return tank.model.position.x;
  return null;
}

function tankZ(tank) {
  if (!tank) return 0;
  if (Number.isFinite(tank.z)) return tank.z;
  if (Number.isFinite(tank.model?.position?.z)) return tank.model.position.z;
  return 0;
}

/**
 * May a tank standing at `from` move to `to`?
 *
 * Refused when: the hull would leave the sector, the ground is too steep or too
 * broken, the step itself is a climb, the destination is a dead-end pocket, or
 * another tank is in the way.
 */
export function canStepTo({
  terrain,
  from,
  to,
  facingSign = 1,
  opponents = [],
  distance = MOVE.stepDistance,
} = {}) {
  if (!terrain || !to || !from) return false;
  if (!Number.isFinite(to.x) || !Number.isFinite(to.z)) return false;

  if (to.x < WORLD.minX + MOVE.edgeMargin || to.x > WORLD.maxX - MOVE.edgeMargin) return false;
  if (to.z < WORLD.minZ + MOVE.edgeMargin || to.z > WORLD.maxZ - MOVE.edgeMargin) return false;

  const travel = Math.hypot(to.x - from.x, to.z - from.z);
  if (travel > distance + 1e-6) return false;

  const volumeStep = terrain.tankStep?.(from, to);
  if (volumeStep === false) return false;
  if (!volumeStep) {
    const footprint = sampleFootprint(terrain, to.x, to.z);
    if (footprint.steepest > MOVE.maxSlope) return false;
    if (footprint.rise > MOVE.maxRise) return false;

    if (travel > 1e-6) {
      const rise = Math.abs(terrain.heightAt(to.x, to.z) - terrain.heightAt(from.x, from.z));
      if (rise / travel > MOVE.maxSlopePerStep) return false;
    }

    if (!hasWalkableExit(terrain, to.x, to.z, facingSign)) return false;
  }

  for (const opponent of opponents) {
    if (!opponent || opponent.alive === false) continue;
    const ox = tankX(opponent);
    if (ox === null) continue;
    const separation = Math.hypot(to.x - ox, to.z - tankZ(opponent));
    if (separation < MOVE.minEnemyDistance) return false;
  }

  return true;
}

/** Convenience wrapper: can the tank step `direction` (+1 forward, -1 back)? */
export function canStep(tank, direction) {
  if (!tank || tank.isMoving || tank.buried || tank.isAirborne) return false;
  if ((tank.moveSteps ?? 0) <= 0) return false;
  const to = stepTarget({
    x: tank.x,
    z: tank.z,
    direction,
    facingSign: tank.facingSign ?? 1,
  });
  return canStepTo({
    terrain: tank.terrain,
    from: { x: tank.x, y: tank.baseY, z: tank.z },
    to,
    facingSign: tank.facingSign ?? 1,
    opponents: tank.opponents ?? [],
  });
}

/** Which directions are currently available, for the HUD step buttons. */
export function stepOptions(tank) {
  return { backward: canStep(tank, -1), forward: canStep(tank, 1) };
}