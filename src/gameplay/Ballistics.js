import { BALLISTICS, WORLD } from '../core/GameConfig.js';
import { clamp } from '../core/MathUtils.js';

/**
 * Pure ballistic simulation. This module intentionally has no Three.js or DOM
 * dependencies: the preview, the AI solver and the live projectile all consume
 * exactly the same integrator and collision code, which guarantees that the
 * dotted aiming arc matches the real shell.
 */

const EPSILON = 1e-7;

export function normalizeVector(vector) {
  const length = Math.hypot(vector.x, vector.y, vector.z) || 1;
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

export function directionFromAngles(elevationDegrees, azimuthDegrees, facingSign = 1) {
  const elevation = (elevationDegrees * Math.PI) / 180;
  const azimuth = (azimuthDegrees * Math.PI) / 180;
  const horizontal = Math.cos(elevation);
  return {
    x: Math.cos(azimuth) * horizontal * Math.sign(facingSign || 1),
    y: Math.sin(elevation),
    z: Math.sin(azimuth) * horizontal,
  };
}

export function createProjectileState({ position, direction, speed, gravity = WORLD.gravity }) {
  const normalized = normalizeVector(direction);
  return {
    position: { x: position.x, y: position.y, z: position.z },
    previous: { x: position.x, y: position.y, z: position.z },
    velocity: {
      x: normalized.x * speed,
      y: normalized.y * speed,
      z: normalized.z * speed,
    },
    gravity,
    time: 0,
    stepCount: 0,
  };
}

/** Semi-implicit Euler, deliberately deterministic at a fixed timestep. */
export function stepProjectile(state, dt) {
  state.previous.x = state.position.x;
  state.previous.y = state.position.y;
  state.previous.z = state.position.z;

  state.velocity.y -= state.gravity * dt;
  state.position.x += state.velocity.x * dt;
  state.position.y += state.velocity.y * dt;
  state.position.z += state.velocity.z * dt;
  state.time += dt;
  state.stepCount += 1;
  return state;
}

export function isOutOfBounds(position, margin = 0.8) {
  return (
    position.x < WORLD.minX + margin ||
    position.x > WORLD.maxX - margin ||
    position.z < WORLD.minZ + margin ||
    position.z > WORLD.maxZ - margin ||
    position.y > 160
  );
}

export function isPointInBounds(position, margin = 0) {
  return (
    position.x >= WORLD.minX + margin &&
    position.x <= WORLD.maxX - margin &&
    position.z >= WORLD.minZ + margin &&
    position.z <= WORLD.maxZ - margin
  );
}

function pointAt(start, end, t) {
  return {
    x: start.x + (end.x - start.x) * t,
    y: start.y + (end.y - start.y) * t,
    z: start.z + (end.z - start.z) * t,
  };
}

/** Returns the entry parameter t in [0, 1] for a segment/AABB overlap. */
export function segmentAabbEntry(start, end, box) {
  let tMin = 0;
  let tMax = 1;
  const axes = ['x', 'y', 'z'];

  for (const axis of axes) {
    const startValue = start[axis];
    const delta = end[axis] - startValue;
    const min = box.min[axis];
    const max = box.max[axis];

    if (Math.abs(delta) < EPSILON) {
      if (startValue < min || startValue > max) return -1;
    } else {
      let t1 = (min - startValue) / delta;
      let t2 = (max - startValue) / delta;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return -1;
    }
  }

  return tMin >= 0 && tMin <= 1 ? tMin : -1;
}

function terrainHeightAt(context, x, z) {
  return context.terrain.heightAt(x, z);
}

/**
 * Collision uses short segment sampling plus a bisection refinement. This
 * catches crests that would otherwise be tunneled by a fast shell, while
 * remaining identical for preview and live updates.
 */
export function findCollision(state, context, ignoreTankId = null) {
  const { previous, position } = state;

  if (isOutOfBounds(position)) {
    return { type: 'out', point: { ...position }, t: 1, time: state.time };
  }

  let best = null;

  for (const tank of context.tanks) {
    if (!tank || tank.alive === false || tank.id === ignoreTankId) continue;
    const box = tank.getHitBox();
    const t = segmentAabbEntry(previous, position, box);
    if (t >= 0 && (!best || t < best.t)) {
      best = {
        type: 'tank',
        t,
        time: state.time,
        tankId: tank.id,
        point: pointAt(previous, position, t),
      };
    }
  }

  const prevDelta = previous.y - terrainHeightAt(context, previous.x, previous.z);
  const nextDelta = position.y - terrainHeightAt(context, position.x, position.z);

  if (prevDelta <= 0) {
    if (!best || best.t > 0) {
      best = {
        type: 'terrain',
        t: 0,
        time: state.time,
        point: { ...previous },
        surface: terrainHeightAt(context, previous.x, previous.z),
      };
    }
  } else if (nextDelta <= 0) {
    let low = 0;
    let high = 1;
    for (let i = 0; i < 9; i += 1) {
      const mid = (low + high) * 0.5;
      const point = pointAt(previous, position, mid);
      if (point.y - terrainHeightAt(context, point.x, point.z) <= 0) high = mid;
      else low = mid;
    }
    const t = high;
    if (!best || t < best.t) {
      const point = pointAt(previous, position, t);
      best = {
        type: 'terrain',
        t,
        time: state.time - (1 - t) * (state.time - (state.time - 1 / 120)),
        point,
        surface: terrainHeightAt(context, point.x, point.z),
      };
    }
  } else {
    // Additional samples catch a sharp crest between two above-ground points.
    for (let sample = 1; sample <= 3; sample += 1) {
      const t = sample / 4;
      const point = pointAt(previous, position, t);
      if (point.y - terrainHeightAt(context, point.x, point.z) <= 0) {
        let low = Math.max(0, t - 0.25);
        let high = t;
        for (let i = 0; i < 7; i += 1) {
          const mid = (low + high) * 0.5;
          const samplePoint = pointAt(previous, position, mid);
          if (samplePoint.y - terrainHeightAt(context, samplePoint.x, samplePoint.z) <= 0) high = mid;
          else low = mid;
        }
        if (!best || high < best.t) {
          const hitPoint = pointAt(previous, position, high);
          best = {
            type: 'terrain',
            t: high,
            time: state.time,
            point: hitPoint,
            surface: terrainHeightAt(context, hitPoint.x, hitPoint.z),
          };
        }
        break;
      }
    }
  }

  return best;
}

export function shouldSplitCluster(state, ammo, hasSplit = false) {
  return (
    ammo?.fuse === 'apex' &&
    !hasSplit &&
    state.time > 0.2 &&
    state.velocity.y <= 0
  );
}

export function createBombletVelocities(baseVelocity, count = 5) {
  const center = (count - 1) / 2;
  const result = [];
  for (let i = 0; i < count; i += 1) {
    const offset = i - center;
    result.push({
      x: baseVelocity.x + offset * 2.65,
      y: Math.max(1.4, baseVelocity.y * 0.12) + 1.7 + Math.abs(offset) * 0.25,
      z: baseVelocity.z + Math.sin(i * 2.1) * 1.25,
    });
  }
  return result;
}

export function createBombletStates(splitState, baseVelocity, count = 5) {
  return createBombletVelocities(baseVelocity, count).map((velocity) => ({
    position: {
      x: splitState.position.x,
      y: splitState.position.y + 0.15,
      z: splitState.position.z,
    },
    previous: { ...splitState.position },
    velocity: { ...velocity },
    gravity: splitState.gravity,
    time: 0,
    stepCount: 0,
  }));
}

function simulateSingleTrajectory(state, context, options) {
  const {
    ignoreTankId = null,
    maxTime = BALLISTICS.maxFlightTime,
    collect = true,
    sampleEvery = 3,
  } = options;
  const trajectory = collect ? [{ ...state.position }] : [];
  let collision = null;
  let steps = 0;

  while (state.time < maxTime) {
    stepProjectile(state, BALLISTICS.fixedStep);
    steps += 1;
    if (collect && steps % sampleEvery === 0) {
      trajectory.push({ ...state.position });
    }
    collision = findCollision(state, context, ignoreTankId);
    if (collision) {
      if (collect) trajectory.push({ ...collision.point });
      break;
    }
  }

  return {
    trajectory,
    collision,
    duration: state.time,
    state,
    timedOut: !collision,
  };
}

/**
 * Full predictive simulation used by the UI and AI. The live projectile uses
 * the same primitive steps, therefore its impact lands on the predicted point.
 */
export function simulateShot({
  shot,
  context,
  ignoreTankId = null,
  maxTime = BALLISTICS.maxFlightTime,
  collect = true,
  sampleEvery = 3,
}) {
  const state = createProjectileState({
    position: shot.position,
    direction: shot.direction,
    speed: shot.speed,
    gravity: (shot.gravity ?? WORLD.gravity) * (shot.ammo?.gravityScale ?? 1),
  });

  const result = {
    trajectory: [],
    bombletPaths: [],
    impacts: [],
    splitPoint: null,
    splitVelocity: null,
    duration: 0,
    outOfBounds: false,
  };

  if (shot.ammo?.fuse !== 'apex') {
    const simulation = simulateSingleTrajectory(state, context, {
      ignoreTankId,
      maxTime,
      collect,
      sampleEvery,
    });
    result.trajectory = simulation.trajectory;
    result.duration = simulation.duration;
    if (simulation.collision) {
      const impact = {
        ...simulation.collision,
        point: { ...simulation.collision.point },
      };
      if (impact.type === 'out') {
        result.outOfBounds = true;
      } else {
        result.impacts.push(impact);
      }
    } else {
      result.outOfBounds = true;
    }
    return result;
  }

  // Staged shell (apex fuse): fly until apex or first collision.
  const trajectory = collect ? [{ ...state.position }] : [];
  let collision = null;
  let steps = 0;
  while (state.time < maxTime) {
    stepProjectile(state, BALLISTICS.fixedStep);
    steps += 1;
    if (collect && steps % sampleEvery === 0) trajectory.push({ ...state.position });

    collision = findCollision(state, context, ignoreTankId);
    if (collision) {
      if (collect) trajectory.push({ ...collision.point });
      break;
    }
    if (shouldSplitCluster(state, shot.ammo, false)) {
      result.splitPoint = { ...state.position };
      result.splitVelocity = { ...state.velocity };
      break;
    }
  }
  result.trajectory = trajectory;

  if (collision) {
    result.duration = state.time;
    if (collision.type === 'out') {
      result.outOfBounds = true;
    } else {
      result.impacts.push({
        ...collision,
        point: { ...collision.point },
        dud: true,
      });
    }
    return result;
  }

  if (!result.splitPoint) {
    result.outOfBounds = true;
    result.duration = state.time;
    return result;
  }

  const bombletStates = createBombletStates(state, state.velocity, shot.ammo.bombletCount ?? 5);
  let longest = state.time;
  for (const bombletState of bombletStates) {
    const bomblet = simulateSingleTrajectory(bombletState, context, {
      ignoreTankId,
      maxTime: maxTime - state.time + 0.5,
      collect,
      sampleEvery,
    });
    longest = Math.max(longest, state.time + bomblet.duration);
    if (collect) {
      bomblet.trajectory.unshift({ ...result.splitPoint });
      bomblet.trajectory[0].y += 0.15;
    }
    const impact = bomblet.collision
      ? { ...bomblet.collision, point: { ...bomblet.collision.point } }
      : null;
    result.bombletPaths.push({
      trajectory: bomblet.trajectory,
      impact,
    });
    if (impact && impact.type !== 'out') {
      result.impacts.push(impact);
    }
  }
  result.duration = longest;
  if (result.impacts.length === 0) result.outOfBounds = true;
  return result;
}

/**
 * Predicts the final resting point of a shot for quick readouts. Pure and
 * cheap enough to run while dragging sliders.
 */
export function predictShotImpact(shot, context, ignoreTankId = null) {
  return simulateShot({
    shot,
    context,
    ignoreTankId,
    collect: false,
  });
}

export function estimateTrajectoryMetrics(prediction) {
  if (!prediction) return { distance: 0, flightTime: 0, safe: false };
  const first = prediction.trajectory[0] ?? prediction.splitPoint ?? null;
  const point = prediction.impacts[0]?.point ?? prediction.splitPoint ?? null;
  if (!first || !point) return { distance: 0, flightTime: prediction.duration ?? 0, safe: false };
  return {
    distance: Math.hypot(point.x - first.x, point.z - first.z),
    flightTime: prediction.duration,
    safe: prediction.impacts.some((impact) => !impact.dud && impact.type !== 'out' && impact.type !== 'expired'),
  };
}

export function clampPower(power) {
  return clamp(power, BALLISTICS.minPower, BALLISTICS.maxPower);
}
