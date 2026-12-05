import { BALLISTICS, TERRAIN, WORLD } from '../core/GameConfig.js';
import { clamp, mulberry32 } from '../core/MathUtils.js';
import { payloadOf } from './WeaponSpec.js';
import { planTankJump, previewTankJump } from './TankJump.js';

/**
 * Pure ballistic simulation. This module intentionally has no Three.js or DOM
 * dependencies: the preview, the AI solver and the live projectile all consume
 * exactly the same integrator and collision code, which guarantees that the
 * dotted aiming arc matches the real shell.
 *
 * A shell is driven by a small phase engine. Every phase adds a segment to the
 * trajectory and is declared in the ammo catalog, never by `id` checks here:
 *   ballistic – free flight (ricochet reflects, digging tunnels, homing steers)
 *   rolling   – glued to the heightfield, spending a distance budget
 *   digging   – travelling under the surface, spending a depth budget
 * `advanceProjectile` is the single entry point shared by the predictive
 * simulation and the live ProjectileSystem.
 */

const EPSILON = 1e-7;

export const PHASE = Object.freeze({
  BALLISTIC: 'ballistic',
  ROLLING: 'rolling',
  DIGGING: 'digging',
});

export function normalizeVector(vector) {
  const length = Math.hypot(vector.x, vector.y, vector.z) || 1;
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function scaled(vector, factor) {
  return { x: vector.x * factor, y: vector.y * factor, z: vector.z * factor };
}

function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** Rodrigues rotation: rotate `vector` around a unit `axis` by `angle`. */
function rotateAboutAxis(vector, axis, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const axial = axis.x * vector.x + axis.y * vector.y + axis.z * vector.z;
  return {
    x: vector.x * cos + (axis.y * vector.z - axis.z * vector.y) * sin + axis.x * axial * (1 - cos),
    y: vector.y * cos + (axis.z * vector.x - axis.x * vector.z) * sin + axis.y * axial * (1 - cos),
    z: vector.z * cos + (axis.x * vector.y - axis.y * vector.x) * sin + axis.z * axial * (1 - cos),
  };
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

export function createProjectileState({
  position,
  direction,
  speed,
  gravity = WORLD.gravity,
  ammo = null,
  wind = null,
}) {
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
    // Uniform side drift, in world units per second². Always a plain copy so a
    // shot's wind cannot be changed underneath a running simulation.
    wind: { x: Number(wind?.x) || 0, z: Number(wind?.z) || 0 },
    time: 0,
    stepCount: 0,
    // Phase bookkeeping. Budgets come from the catalog and are consumed by the
    // phase engine, so the same numbers drive preview and live flight.
    phase: PHASE.BALLISTIC,
    bounceLeft: ammo?.bounce?.count ?? 0,
    rollLeft: ammo?.roll?.distance ?? 0,
    rollSteps: 0,
    digLeft: ammo?.dig?.depth ?? 0,
    homingLeft: ammo?.homing ? ammo.homing.duration ?? BALLISTICS.homing.duration : 0,
    underground: false,
    triggered: false,
  };
}

/** Semi-implicit Euler, deliberately deterministic at a fixed timestep. */
export function stepProjectile(state, dt) {
  state.previous.x = state.position.x;
  state.previous.y = state.position.y;
  state.previous.z = state.position.z;

  state.velocity.y -= state.gravity * dt;
  // Wind is a constant horizontal acceleration, so every shell keeps its
  // heading and merely drifts downhill of its aim.
  if (state.wind) {
    state.velocity.x += state.wind.x * dt;
    state.velocity.z += state.wind.z * dt;
  }
  state.position.x += state.velocity.x * dt;
  state.position.y += state.velocity.y * dt;
  state.position.z += state.velocity.z * dt;
  state.time += dt;
  state.stepCount += 1;
  return state;
}

export function isOutOfBounds(position, margin = BALLISTICS.boundaryMargin) {
  return (
    position.x < WORLD.minX + margin ||
    position.x > WORLD.maxX - margin ||
    position.z < WORLD.minZ + margin ||
    position.z > WORLD.maxZ - margin ||
    position.y > BALLISTICS.maxAltitude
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

/** Nearest tank hit along the last step, or null. Shared by every phase. */
export function findTankCollision(state, context, ignoreTankId = null) {
  let best = null;
  for (const tank of context.tanks) {
    if (!tank || tank.alive === false || tank.id === ignoreTankId) continue;
    const box = tank.getHitBox();
    const t = segmentAabbEntry(state.previous, state.position, box);
    if (t >= 0 && (!best || t < best.t)) {
      best = {
        type: 'tank',
        t,
        time: state.time,
        tankId: tank.id,
        point: pointAt(state.previous, state.position, t),
      };
    }
  }
  return best;
}

/**
 * Collision uses short segment sampling plus a bisection refinement. This
 * catches crests that would otherwise be tunneled by a fast shell, while
 * remaining identical for preview and live updates.
 */
export function findCollision(state, context, ignoreTankId = null) {
  const { previous, position } = state;

  if (!state.ray && isOutOfBounds(position)) {
    return { type: 'out', point: { ...position }, t: 1, time: state.time };
  }

  let best = findTankCollision(state, context, ignoreTankId);

  const solid = (point) => context.terrain.isSolid?.(point.x, point.y, point.z)
    ?? point.y <= terrainHeightAt(context, point.x, point.z);
  const wallTime = context.terrain.firstWallHit?.(previous, position);
  if (wallTime != null && (!best || wallTime <= best.t)) {
    best = { type: 'terrain', t: wallTime, time: state.time, point: pointAt(previous, position, wallTime), wall: true };
  }

  const volumeActive = state.ray || context.terrain.volume?.columns.size > 0;
  const segmentLength = volumeActive ? Math.hypot(position.x - previous.x, position.y - previous.y, position.z - previous.z) : 0;
  const samples = Math.max(BALLISTICS.crestSamples + 1, Math.ceil(segmentLength / TERRAIN.volume.sampleSpacing));
  const limit = best?.t ?? 1;
  let previousT = 0;
  for (let i = 0; i <= samples; i += 1) {
    const t = Math.min(i / samples, limit);
    const point = pointAt(previous, position, t);
    if (solid(point)) {
      let low = previousT;
      let high = t;
      for (let j = 0; j < BALLISTICS.crossingRefinements; j += 1) {
        const mid = (low + high) / 2;
        if (solid(pointAt(previous, position, mid))) high = mid;
        else low = mid;
      }
      if (!best || high < best.t) {
        const hitPoint = pointAt(previous, position, high);
        return {
          type: 'terrain', t: high, time: state.ray ? 0 : state.time - (1 - high) * BALLISTICS.fixedStep,
          point: hitPoint, surface: terrainHeightAt(context, hitPoint.x, hitPoint.z),
        };
      }
      break;
    }
    if (t === limit) break;
    previousT = t;
  }

  return best;
}

/* ------------------------------------------------------------------ */
/* Phase engine                                                        */
/* ------------------------------------------------------------------ */

/**
 * Reflects the shell off a surface normal: the tangential part keeps a
 * fraction of its speed, the normal part bounces back with restitution.
 */
export function bounceVelocity(velocity, normal, bounce = {}) {
  const restitution = bounce.restitution ?? BALLISTICS.bounce.restitution;
  const friction = bounce.friction ?? BALLISTICS.bounce.friction;
  const normalSpeed = dot(velocity, normal);
  const tangent = {
    x: velocity.x - normal.x * normalSpeed,
    y: velocity.y - normal.y * normalSpeed,
    z: velocity.z - normal.z * normalSpeed,
  };
  return {
    x: tangent.x * friction - normal.x * normalSpeed * restitution,
    y: tangent.y * friction - normal.y * normalSpeed * restitution,
    z: tangent.z * friction - normal.z * normalSpeed * restitution,
  };
}

function reposition(state, point, offset = null) {
  state.position.x = point.x + (offset?.x ?? 0);
  state.position.y = point.y + (offset?.y ?? 0);
  state.position.z = point.z + (offset?.z ?? 0);
  state.previous.x = state.position.x;
  state.previous.y = state.position.y;
  state.previous.z = state.position.z;
}

function applyBounce(state, collision, bounce, context) {
  if (!bounce || state.bounceLeft <= 0) return false;
  const skin = bounce.skin ?? BALLISTICS.bounce.skin;
  if (bounce.verticalSpeed != null) {
    const speed = bounce.verticalSpeed * (bounce.restitution ?? BALLISTICS.bounce.restitution) ** (bounce.count - state.bounceLeft);
    state.velocity = { x: 0, y: speed, z: 0 };
    const roof = collision.type === 'tank'
      ? context.tanks.find((tank) => tank?.id === collision.tankId)?.getHitBox().max.y
      : collision.surface;
    reposition(state, { ...collision.point, y: Math.max(collision.point.y, roof ?? -Infinity) + skin });
  } else {
    const normal = context.terrain.normalAt(collision.point.x, collision.point.z);
    state.velocity = bounceVelocity(state.velocity, normal, bounce);
    reposition(state, collision.point, scaled(normal, skin));
  }
  state.bounceLeft -= 1;
  return true;
}

function beginRolling(state, collision, ammo, terrain) {
  const roll = ammo.roll;
  if (!roll || state.rollLeft <= 0) return false;
  const skin = roll.skin ?? BALLISTICS.roll.skin;
  const heading = { x: state.velocity.x, y: 0, z: state.velocity.z };
  const entrySpeed = Math.hypot(heading.x, heading.z) * BALLISTICS.roll.entryRetention;
  state.velocity = scaled(normalizeVector(heading), roll.downhill ? 0 : (roll.cruiseSpeed ?? entrySpeed));
  state.phase = PHASE.ROLLING;
  state.rollSteps = 0;
  state.underground = false;
  reposition(state, { ...collision.point, y: terrain.heightAt(collision.point.x, collision.point.z) + skin });
  return true;
}

function beginDigging(state, collision, ammo) {
  const dig = ammo.dig;
  if (!dig || state.digLeft <= 0) return false;
  const retention = dig.entryRetention ?? BALLISTICS.dig.entryRetention;
  const speed = Math.hypot(state.velocity.x, state.velocity.y, state.velocity.z);
  const horizontal = Math.hypot(state.velocity.x, state.velocity.z);
  if (dig.entrySlope != null && horizontal > EPSILON) {
    const heading = { x: state.velocity.x / horizontal, y: dig.entrySlope, z: state.velocity.z / horizontal };
    state.velocity = scaled(normalizeVector(heading), speed * retention);
  } else {
    state.velocity = scaled(state.velocity, retention);
  }
  state.phase = PHASE.DIGGING;
  state.underground = true;
  reposition(state, collision.point);
  return true;
}

function downhillSlope(terrain, x, z) {
  const probe = 0.05;
  return {
    x: (terrain.heightAt(x - probe, z) - terrain.heightAt(x + probe, z)) / (2 * probe),
    z: (terrain.heightAt(x, z - probe) - terrain.heightAt(x, z + probe)) / (2 * probe),
  };
}

function stepRollingPhase(state, dt, runtime) {
  const { ammo, context, ignoreTankId = null } = runtime;
  const roll = ammo.roll ?? {};
  const terrain = context.terrain;
  const skin = roll.skin ?? BALLISTICS.roll.skin;
  const friction = roll.friction ?? BALLISTICS.roll.friction;
  const maxSpeed = roll.maxSpeed ?? BALLISTICS.roll.maxSpeed;
  const maxSteps = roll.maxSteps ?? BALLISTICS.roll.maxSteps;

  state.time += dt;
  state.stepCount += 1;
  state.rollSteps += 1;
  state.previous.x = state.position.x;
  state.previous.y = state.position.y;
  state.previous.z = state.position.z;

  const stop = () => ({ type: 'impact', collision: terrainImpact(state, terrain, { rolled: true }) });
  const speed = Math.hypot(state.velocity.x, state.velocity.z);
  const height = state.position.y - skin;
  let heading = normalizeVector(state.velocity);
  let nextSpeed = speed;
  if (roll.downhill) {
    const slope = downhillSlope(terrain, state.position.x, state.position.z);
    const grade = Math.hypot(slope.x, slope.z);
    if (grade <= roll.minSlope) return stop();
    heading = { x: slope.x / grade, y: 0, z: slope.z / grade };
    // Proportional drag permits travel on shallow slopes once the shell settles.
    nextSpeed = clamp(speed + (grade * state.gravity - speed * friction) * dt, 0, maxSpeed);
  } else if (speed < EPSILON) {
    return stop();
  }

  const travel = Math.min(nextSpeed * dt, state.rollLeft);
  let x = state.position.x + heading.x * travel;
  let z = state.position.z + heading.z * travel;
  let nextHeight = terrain.heightAt(x, z);
  if (roll.downhill && nextHeight >= height) {
    // A step may straddle the bottom of a narrow depression. Approach it
    // from the downhill side and settle when the remaining step is negligible.
    x = (x + state.position.x) / 2;
    z = (z + state.position.z) / 2;
    nextHeight = terrain.heightAt(x, z);
    if (nextHeight >= height) return stop();
  } else if (!roll.downhill && nextHeight - height > roll.maxSlope * travel) {
    return stop();
  }

  state.rollLeft = Math.max(0, state.rollLeft - Math.hypot(x - state.position.x, z - state.position.z));
  state.position = { x, y: nextHeight + skin, z };
  state.velocity = scaled(heading, nextSpeed);

  if (!isPointInBounds(state.position, BALLISTICS.roll.boundaryMargin)) {
    return { type: 'impact', collision: { type: 'out', point: { ...state.position }, time: state.time } };
  }
  const tankHit = findTankCollision(state, context, ignoreTankId);
  const wallTime = terrain.firstWallHit?.(state.previous, state.position);
  if (wallTime != null && (!tankHit || wallTime <= tankHit.t)) {
    return { type: 'impact', collision: { type: 'terrain', t: wallTime, time: state.time, point: pointAt(state.previous, state.position, wallTime), wall: true, rolled: true } };
  }
  if (tankHit) return { type: 'impact', collision: { ...tankHit, rolled: true } };
  if (state.rollLeft <= EPSILON || state.rollSteps >= maxSteps) return stop();
  return null;
}

function terrainImpact(state, terrain, extra = {}) {
  return {
    type: 'terrain',
    t: 1,
    time: state.time,
    point: { ...state.position },
    surface: terrain.heightAt(state.position.x, state.position.z),
    ...extra,
  };
}

/** Find the surface exit without interrupting travel through existing cavities. */
function digExit(state, terrain, dig) {
  if (!dig.exitOnSurface && !dig.exitOnAir) return null;
  const inside = ({ x, y, z }) => {
    if (dig.exitOnSurface) {
      return y <= terrain.heightAt(x, z) || Boolean(dig.pierceWalls && terrain.volume?.wallAt(x, y, z));
    }
    return terrain.isSolid?.(x, y, z) ?? y <= terrain.heightAt(x, z);
  };
  const { previous, position } = state;
  if (inside(position)) return null;
  let low = 0;
  let high = 1;
  for (let i = 0; i < BALLISTICS.crossingRefinements; i += 1) {
    const mid = (low + high) / 2;
    if (inside(pointAt(previous, position, mid))) low = mid;
    else high = mid;
  }
  return high;
}

/** Dig until the first tank, surface exit or end of the travel budget. */
function stepDiggingPhase(state, dt, runtime) {
  const { ammo, context, ignoreTankId = null } = runtime;
  const dig = ammo.dig ?? {};
  const terrain = context.terrain;
  const decay = dig.decay ?? BALLISTICS.dig.decay;
  const gravityScale = dig.gravityScale ?? BALLISTICS.dig.gravityScale;
  // The heightfield floor sits at -2.2; a shell never digs through it.
  const floor = dig.floor ?? BALLISTICS.dig.floor;

  state.time += dt;
  state.stepCount += 1;
  state.previous.x = state.position.x;
  state.previous.y = state.position.y;
  state.previous.z = state.position.z;

  if (!state.triggered) state.velocity.y -= state.gravity * gravityScale * dt;
  state.velocity = scaled(state.velocity, Math.max(0, 1 - decay * dt));
  const speed = Math.hypot(state.velocity.x, state.velocity.y, state.velocity.z);
  const floorTime = state.velocity.y < 0 ? Math.max(0, (floor - state.position.y) / state.velocity.y) : Infinity;
  const travelTime = Math.min(dt, floorTime, state.digLeft / Math.max(speed, EPSILON));

  state.position.x += state.velocity.x * travelTime;
  state.position.y += state.velocity.y * travelTime;
  state.position.z += state.velocity.z * travelTime;
  state.digLeft -= speed * travelTime;

  if (!isPointInBounds(state.position, BALLISTICS.dig.boundaryMargin)) {
    return { type: 'impact', collision: { type: 'out', point: { ...state.position }, time: state.time } };
  }
  const tankHit = findTankCollision(state, context, ignoreTankId);
  const exit = digExit(state, terrain, dig);
  if (tankHit && (exit === null || tankHit.t <= exit)) {
    return { type: 'impact', collision: { ...tankHit, underground: true } };
  }
  if (exit !== null) {
    return { type: 'impact', collision: terrainImpact(state, terrain, {
      t: exit, point: pointAt(state.previous, state.position, exit),
      underground: !dig.exitOnSurface, emerged: Boolean(dig.exitOnSurface),
    }) };
  }
  if (state.digLeft <= EPSILON || travelTime === floorTime || speed < BALLISTICS.dig.minSpeed) {
    return { type: 'impact', collision: terrainImpact(state, terrain, { underground: true }) };
  }
  return null;
}

/** First point where the segment enters a sphere (or a vertical cylinder). */
function targetEntry(from, to, target, radius, horizontal) {
  const offset = { x: from.x - target.x, y: horizontal ? 0 : from.y - target.y, z: from.z - target.z };
  const delta = { x: to.x - from.x, y: horizontal ? 0 : to.y - from.y, z: to.z - from.z };
  const a = dot(delta, delta);
  const b = dot(offset, delta);
  const c = dot(offset, offset) - radius * radius;
  if (c <= 0) return 0;
  const discriminant = b * b - a * c;
  if (a === 0 || discriminant < 0) return null;
  const t = (-b - Math.sqrt(discriminant)) / a;
  return t >= 0 && t <= 1 ? t : null;
}

function opponentCenters({ context, ignoreTankId }) {
  return context.tanks
    .filter((tank) => tank && tank.alive !== false && tank.id !== ignoreTankId)
    .map((tank) => tank.getDamageCenter());
}

function nearestOpponent(point, runtime) {
  let best = null;
  let bestDistance = Infinity;
  for (const center of opponentCenters(runtime)) {
    const distance = Math.hypot(center.x - point.x, center.y - point.y, center.z - point.z);
    if (distance < bestDistance) {
      best = center;
      bestDistance = distance;
    }
  }
  return best;
}

function triggerEntry(state, runtime, trigger, tuning, dt) {
  const { targetPoint } = runtime;
  if (trigger === 'proximity' && tuning.acquire === 'opponents') {
    if (state.triggered || state.time < (tuning.armTime ?? 0)) return null;
    const armedAt = clamp(((tuning.armTime ?? 0) - (state.time - dt)) / dt, 0, 1);
    const from = pointAt(state.previous, state.position, armedAt);
    let earliest = null;
    for (const center of opponentCenters(runtime)) {
      const entry = targetEntry(from, state.position, center, tuning.radius, false);
      if (entry !== null && (earliest === null || entry < earliest)) earliest = entry;
    }
    return earliest === null ? null : armedAt + (1 - armedAt) * earliest;
  }
  if (state.time < (tuning.armTime ?? (trigger === 'apex' ? BALLISTICS.fragment.armTime : 0))) return null;
  if (trigger === 'apex') return state.velocity.y <= 0 ? 1 : null;
  if (!targetPoint || state.triggered) return null;
  if (trigger === 'proximity') {
    return targetEntry(state.previous, state.position, targetPoint, tuning.radius, false);
  }
  if (trigger === 'over-target' || trigger === 'under-target') {
    const under = trigger === 'under-target';
    if (under && !state.underground && !tuning.allowAboveGround) return null;
    const t = targetEntry(state.previous, state.position, targetPoint, tuning.radius, true);
    if (t === null) return null;
    const y = pointAt(state.previous, state.position, t).y;
    const clearance = tuning.clearance ?? 0;
    if (under ? y <= targetPoint.y - clearance : y >= targetPoint.y + clearance) return t;
  }
  return null;
}

function castBeam(from, to, context, ignoreTankId) {
  const hit = findCollision({ previous: from, position: to, ray: true, time: 0 }, context, ignoreTankId);
  return { ...(hit ?? { type: 'out', t: 1, time: 0, point: to }), beam: { from: { ...from } } };
}

function flightStep(state, dt, runtime) {
  const { context, ammo, ignoreTankId, targetPoint } = runtime;
  const flight = ammo?.flight ?? 'ballistic';
  if (state.phase === PHASE.ROLLING) return stepRollingPhase(state, dt, runtime)?.collision;
  if (state.phase === PHASE.DIGGING) return stepDiggingPhase(state, dt, runtime)?.collision;

  if (flight === 'guided' && targetPoint && state.homingLeft > 0) {
    const homing = ammo.homing ?? {};
    if (state.time >= (homing.startDelay ?? 0)) stepHomingProjectile(state, dt, targetPoint, homing);
    state.homingLeft = Math.max(0, state.homingLeft - dt);
  }

  if (state.ray) {
    return castBeam(state.position, state.ray.end, context, ignoreTankId);
  }
  stepProjectile(state, dt);
  return findCollision(state, context, ignoreTankId);
}

/** One fixed step, shared by the aiming simulation and live projectiles. */
export function advanceProjectile(state, dt, runtime = {}) {
  const { context, ammo } = runtime;
  const stageIndex = state.stage ?? 0;
  const stages = stageList(ammo);
  const stage = stages[stageIndex];
  const fragmentBounce = stages[stageIndex - 1]?.bounce;
  const bounce = fragmentBounce ?? ammo?.bounce;
  const flight = fragmentBounce ? 'skip' : ammo?.flight ?? 'ballistic';
  const trigger = stage?.trigger ?? (stageIndex === 0 || stage ? ammo?.trigger : 'impact') ?? 'impact';
  const tuning = stage?.trigger ? stage : (ammo?.triggerOptions ?? stage ?? {});
  const trace = Boolean(payloadOf(ammo, 'tracer'));
  const collision = flightStep(state, dt, runtime);
  const t = triggerEntry(state, runtime, trigger, tuning, dt);
  if (t !== null && (!collision || t < (collision.t ?? 1))) {
    const point = t === 1 ? { ...state.position } : pointAt(state.previous, state.position, t);
    if (stage) {
      reposition(state, point);
      return splitProjectile(state, stage, stageIndex, runtime);
    }
    if (tuning.beam) {
      const hit = castBeam(point, runtime.targetPoint, context, runtime.ignoreTankId);
      return { type: 'impact', collision: { ...hit, time: state.time - (1 - t) * dt } };
    }
    if (tuning.verticalSpeed !== undefined) {
      if (state.phase === PHASE.DIGGING) {
        // The turn supersedes the unused fraction of this digging step.
        state.digLeft += Math.hypot(state.position.x - point.x, state.position.y - point.y, state.position.z - point.z);
      }
      reposition(state, point);
      state.velocity = { x: 0, y: tuning.verticalSpeed, z: 0 };
      state.triggered = true;
      return { type: 'trigger', collision: { point } };
    }
    return { type: 'impact', collision: { type: 'air', point, t, time: state.time, underground: state.underground, trace } };
  }
  if (!collision) return null;
  if (tuning.beam && collision.type === 'tank') {
    return { type: 'impact', collision: { ...collision, beam: { from: { ...state.previous } } } };
  }
  if (state.phase === PHASE.BALLISTIC && flight === 'skip' &&
      ((collision.type === 'terrain' && !collision.wall) || (collision.type === 'tank' && bounce?.repeatImpact))) {
    const impactVelocity = state.velocity;
    if (applyBounce(state, collision, bounce, context)) {
      const impact = bounce.repeatImpact ? { ...collision, continues: true, trace } : collision;
      return { type: 'bounce', collision: impact, count: state.bounceLeft, impactVelocity };
    }
  }
  if (collision.type === 'terrain' && state.phase === PHASE.BALLISTIC) {
    if ((!collision.wall && (flight === 'terrain-follow' || flight === 'skip') && beginRolling(state, collision, ammo, context.terrain)) ||
        (flight === 'tunnel' && (!collision.wall || ammo.dig?.pierceWalls) && beginDigging(state, collision, ammo))) {
      return { type: 'transition', collision, phase: state.phase };
    }
  }
  if (stage && (trigger === 'impact' || stage.impactFallback) && collision.type !== 'out') {
    reposition(state, collision.point);
    return splitProjectile(state, stage, stageIndex, runtime);
  }
  const scheduled = stageIndex === 0 && collision.type !== 'out'
    ? scheduleImpacts(state, collision, payloadOf(ammo, 'scheduled-impacts'), context.terrain)
    : null;
  return { type: 'impact', collision: {
    ...collision,
    dud: stageIndex === 0 && trigger === 'apex' && Boolean(stage),
    trace,
    ...(trace ? { angleOffset: state.angleOffset } : {}),
  }, ...(scheduled ? { scheduled } : {}) };
}

/**
 * Steers a homing shell: the heading turns towards the target by at most
 * `turnRate` radians per second, with optional acceleration. Target acquisition is
 * a pure function of the state and the target point, so the preview and the
 * live shell follow the same curve.
 */
export function stepHomingProjectile(state, dt, targetPoint, homing = {}) {
  const speed = Math.hypot(state.velocity.x, state.velocity.y, state.velocity.z);
  if (speed < (homing.minSpeed ?? 0) || !targetPoint) return false;
  const toTarget = {
    x: targetPoint.x - state.position.x,
    y: targetPoint.y - state.position.y,
    z: targetPoint.z - state.position.z,
  };
  const distance = Math.hypot(toTarget.x, toTarget.y, toTarget.z);
  if (distance < BALLISTICS.homing.nearLimit || distance > (homing.captureRadius ?? BALLISTICS.homing.captureRadius)) return false;

  // Gravity keeps bending the arc after the lock, so the shell aims above the
  // hull: the lead shrinks as the target gets closer and the dive steepens.
  const lead = Math.min((homing.aimLift ?? BALLISTICS.homing.aimLift) * distance, homing.maxLead ?? BALLISTICS.homing.maxLead);
  const aimPoint = { x: toTarget.x, y: toTarget.y + lead, z: toTarget.z };
  const aimDistance = Math.hypot(aimPoint.x, aimPoint.y, aimPoint.z) || 1;

  const current = normalizeVector(state.velocity);
  const desired = scaled(aimPoint, 1 / aimDistance);
  const cosAngle = clamp(dot(current, desired), -1, 1);
  const angle = Math.acos(cosAngle);
  const nextSpeed = speed + (homing.acceleration ?? 0) * dt;
  if (angle < 1e-4) {
    state.velocity = scaled(current, nextSpeed);
    return nextSpeed !== speed;
  }

  let axis = cross(current, desired);
  const axisLength = Math.hypot(axis.x, axis.y, axis.z);
  if (axisLength < 1e-6) {
    // Exactly head-on or exactly behind: break the tie with a stable axis.
    const fallback = Math.abs(current.y) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    axis = cross(current, fallback);
    const fallbackLength = Math.hypot(axis.x, axis.y, axis.z) || 1;
    axis = scaled(axis, 1 / fallbackLength);
  } else {
    axis = scaled(axis, 1 / axisLength);
  }

  const turned = rotateAboutAxis(current, axis, Math.min(angle, turnRateSafe(homing) * dt));
  state.velocity = scaled(turned, nextSpeed);
  return true;
}

function turnRateSafe(homing) {
  return homing.turnRate ?? BALLISTICS.homing.turnRate;
}

export function shouldSplitCluster(state, ammo, hasSplit = false) {
  return ammo?.trigger === 'apex' && !hasSplit
    && state.time > BALLISTICS.fragment.armTime && state.velocity.y <= 0;
}

export function stageList(ammo) {
  return payloadOf(ammo, 'submunitions')?.stages ?? [];
}

// Derive the default seed from shot inputs or a raw projectile state, so previews
// can be repeated in any order without consuming a shared RNG stream.
function projectileSeed(position, velocity) {
  let seed = 0x811c9dc5;
  for (const vector of [position, velocity]) {
    for (const axis of ['x', 'y', 'z']) seed = Math.imul(seed ^ Math.round(vector[axis] * 1024), 16777619);
  }
  return seed >>> 0;
}

function scheduleImpacts(state, collision, tuning, terrain) {
  if (!tuning) return null;
  const random = mulberry32((state.seed ?? projectileSeed(state.position, state.velocity)) ^ 0x848ad113);
  const impacts = [];
  let lastStep = 0;
  for (let i = 1; i <= tuning.count; i += 1) {
    const angle = random() * Math.PI * 2;
    const radius = Math.sqrt(random()) * tuning.radius;
    const x = collision.point.x + Math.cos(angle) * radius;
    const z = collision.point.z + Math.sin(angle) * radius;
    const delay = i * tuning.interval + (random() * 2 - 1) * tuning.jitter;
    const delaySteps = Math.max(lastStep + 1, Math.round(delay / BALLISTICS.fixedStep));
    lastStep = delaySteps;
    if (!isPointInBounds({ x, z }, BALLISTICS.boundaryMargin)) continue;
    impacts.push({ delaySteps, collision: {
      type: 'terrain', scheduled: true,
      point: { x, y: terrain.heightAt(x, z), z },
      time: state.time + delaySteps * BALLISTICS.fixedStep,
    } });
  }
  return impacts;
}

function splitProjectile(state, stage, stageIndex, runtime) {
  const target = stage.pattern === 'target-fan' ? nearestOpponent(state.position, runtime) : null;
  return { type: 'split', children: createStageStates(state, stage, stageIndex, target), burstEffect: stage.burstEffect };
}

function patternedVelocities(state, stage, target) {
  const { velocity, position } = state;
  const { count, speed, lift, pattern, angle = 0 } = stage;
  const yaw = target ? Math.atan2(target.z - position.z, target.x - position.x) : Math.atan2(velocity.z, velocity.x);
  const random = pattern === 'random'
    ? mulberry32((state.seed ?? projectileSeed(position, velocity)) ^ 0x1079af34)
    : null;
  return Array.from({ length: count }, (_, i) => {
    const offset = count > 1 ? i / (count - 1) - 0.5 : 0;
    const heading = random ? random() * Math.PI * 2 : yaw + (pattern === 'target-fan' ? offset * angle : i * Math.PI * 2 / count);
    const horizontal = speed * (random ? 0.38 + random() * 0.62 : 1);
    const up = random ? (random() * 2 - 1) * lift : lift;
    return { x: Math.cos(heading) * horizontal, y: up, z: Math.sin(heading) * horizontal };
  });
}

export function createStageVelocities(baseVelocity, stage = {}) {
  const count = stage.count ?? BALLISTICS.fragment.count;
  const spread = stage.spread ?? BALLISTICS.fragment.spread;
  const lift = stage.lift ?? BALLISTICS.fragment.lift;
  const fan = stage.fan ?? BALLISTICS.fragment.fan;
  const drift = stage.drift ?? BALLISTICS.fragment.drift;
  const rise = stage.rise ?? BALLISTICS.fragment.rise;
  const retention = stage.horizontalRetention ?? 1;
  const horizontalSpeed = Math.hypot(baseVelocity.x, baseVelocity.z);
  const heading = stage.headingRelative && horizontalSpeed > EPSILON
    ? { x: baseVelocity.x / horizontalSpeed, z: baseVelocity.z / horizontalSpeed }
    : { x: 1, z: 0 };
  const center = (count - 1) / 2;
  const result = [];
  for (let i = 0; i < count; i += 1) {
    const offset = (i - center) * spread;
    const lateral = Math.sin(i * fan) * drift;
    result.push({
      x: baseVelocity.x * retention + heading.x * offset - heading.z * lateral,
      y: Math.max(BALLISTICS.fragment.minVerticalSpeed, baseVelocity.y * BALLISTICS.fragment.verticalRetention) + lift + Math.abs(i - center) * rise,
      z: baseVelocity.z * retention + heading.z * offset + heading.x * lateral,
    });
  }
  return result;
}

function childState(parent, velocity, stageIndex, spawnLift = BALLISTICS.fragment.spawnLift) {
  return {
    position: {
      x: parent.position.x,
      y: parent.position.y + spawnLift,
      z: parent.position.z,
    },
    previous: { ...parent.position },
    velocity: { ...velocity },
    gravity: parent.gravity,
    // Fragments keep the wind of the shell that spawned them.
    wind: parent.wind ? { ...parent.wind } : { x: 0, z: 0 },
    time: 0,
    stepCount: 0,
    phase: PHASE.BALLISTIC,
    bounceLeft: parent.bounceLeft ?? 0,
    rollLeft: 0,
    rollSteps: 0,
    digLeft: 0,
    homingLeft: 0,
    underground: false,
    triggered: false,
    stage: stageIndex,
  };
}

export function createStageStates(splitState, stage, parentStageIndex = 0, target = null) {
  const velocities = stage.pattern
    ? patternedVelocities(splitState, stage, target)
    : createStageVelocities(splitState.velocity, stage);
  return velocities.map((velocity) => {
    const child = childState(splitState, velocity, parentStageIndex + 1, stage.spawnLift);
    if (stage.bounce) child.bounceLeft = stage.bounce.count;
    return child;
  });
}

export function createBombletVelocities(baseVelocity, count = 5) {
  return createStageVelocities(baseVelocity, { count });
}

export function createBombletStates(splitState, baseVelocity, count = 5) {
  return createBombletVelocities(baseVelocity, count).map((velocity) =>
    childState(splitState, velocity, 1),
  );
}

/**
 * Runs the phase engine until the shell stops being a shell. Segments are
 * recorded additively: `trajectory` stays the flat polyline the preview and the
 * tests already consume, while `segments` describes each phase separately.
 */
export function runProjectilePhases(state, context, options = {}) {
  const {
    ammo = null,
    ignoreTankId = null,
    maxTime = BALLISTICS.maxFlightTime,
    collect = true,
    sampleEvery = 3,
    targetPoint = null,
    onEvent = null,
    trackTunnel = false,
  } = options;

  const flat = collect ? [{ ...state.position }] : [];
  const segments = [];
  let segment = { kind: state.phase, from: 0, to: flat.length, impacts: [] };
  segments.push(segment);

  const impacts = [];
  let collision = null;
  let children = null;
  let steps = 0;
  let tunnelPath = null;
  const recordImpact = (contact, velocity = state.velocity) => {
    const impact = impactFromCollision(contact);
    if (options.trackVelocity) impact.velocity = { ...velocity };
    impacts.push(impact);
    segment.impacts.push(impact);
  };

  while (state.time < maxTime) {
    const event = advanceProjectile(state, BALLISTICS.fixedStep, {
      context,
      ammo,
      ignoreTankId,
      targetPoint,
    });
    steps += 1;
    if (trackTunnel) {
      if (event?.type === 'transition' && state.phase === PHASE.DIGGING) tunnelPath = [{ ...event.collision.point }];
      else if (tunnelPath && event?.type !== 'impact') tunnelPath.push({ ...state.position });
    }
    if (collect && !event && !state.ray && steps % sampleEvery === 0) flat.push({ ...state.position });

    if (event) {
      onEvent?.(event);
      if (event.type === 'trigger') {
        if (collect) flat.push({ ...state.position });
        continue;
      }
      if (event.type === 'bounce' || event.type === 'transition') {
        if (event.collision?.continues) recordImpact(event.collision, event.impactVelocity);
        if (collect && event.collision) flat.push({ ...event.collision.point });
        segment.to = flat.length;
        segment = { kind: state.phase, from: flat.length, to: flat.length, impacts: [] };
        segments.push(segment);
        continue;
      }
      if (event.type === 'split') {
        children = event.children;
        if (collect) flat.push({ ...state.position });
      }
      if (event.type === 'impact') {
        collision = event.collision;
        if (collision) recordImpact(collision);
        for (const scheduled of event.scheduled ?? []) recordImpact(scheduled.collision);
        if (collect && collision?.point) {
          if (collision.beam && !state.ray) flat.push({ ...collision.beam.from });
          flat.push({ ...collision.point });
        }
      }
      break;
    }
  }

  segment.to = flat.length;
  // Without sampling there is nothing to slice; report the phase the shell
  // ended in so callers can still describe the shot.
  const shaped = collect ? segments.filter((entry) => entry.to > entry.from) : [segments[segments.length - 1]];
  return {
    trajectory: flat,
    segments: shaped.map((entry) => ({
      kind: entry.kind,
      trajectory: collect ? flat.slice(entry.from, entry.to) : [],
      impacts: entry.impacts,
    })),
    impacts,
    collision,
    splitPoint: children ? { ...state.position } : null,
    children,
    duration: collision ? Math.max(state.time, impacts.at(-1)?.time ?? 0) : state.time,
    steps,
    timedOut: !collision && !children,
    tunnelPath,
  };
}

function impactFromCollision(collision) {
  return { ...collision, point: { ...collision.point } };
}

function rayEnd(position, direction, range) {
  let distance = range;
  for (const [axis, low, high] of [['x', WORLD.minX, WORLD.maxX], ['z', WORLD.minZ, WORLD.maxZ], ['y', -Infinity, BALLISTICS.maxAltitude]]) {
    const speed = direction[axis];
    const boundary = speed < 0 ? low : high;
    if (speed !== 0) distance = Math.min(distance, (boundary - position[axis]) / speed);
  }
  const length = Math.max(0, distance);
  return pointAt(position, { x: position.x + direction.x, y: position.y + direction.y, z: position.z + direction.z }, length);
}

export function createShotLaunches(shot, ammo = shot.ammo) {
  const pattern = ammo?.launch ?? {};
  const count = pattern.count ?? 1;
  const spread = count > 1 && (pattern.elevationSpread || pattern.azimuthSpread);
  const yaw = spread ? Math.atan2(shot.direction.z, shot.direction.x) : 0;
  const elevation = spread ? Math.atan2(shot.direction.y, Math.hypot(shot.direction.x, shot.direction.z)) : 0;
  return Array.from({ length: count }, (_, index) => {
    const offset = index - (count - 1) / 2;
    const angle = elevation + offset * (pattern.elevationSpread ?? 0) * Math.PI / 180;
    const heading = yaw + offset * (pattern.azimuthSpread ?? 0) * Math.PI / 180;
    const aim = spread ? {
      x: Math.cos(angle) * Math.cos(heading), y: Math.sin(angle), z: Math.cos(angle) * Math.sin(heading),
    } : shot.direction;
    const state = createProjectileState({
      position: shot.position,
      direction: aim,
      speed: shot.speed,
      gravity: ammo?.flight === 'straight' ? 0 : (shot.gravity ?? WORLD.gravity) * (ammo?.gravityScale ?? 1),
      ammo,
      wind: shot.wind ?? null,
    });
    if (payloadOf(ammo, 'tracer')) state.angleOffset = offset * (pattern.elevationSpread ?? 0);
    state.seed = shot.seed == null ? projectileSeed(state.position, state.velocity) : (shot.seed + index) >>> 0;
    if (ammo?.delivery === 'hitscan') {
      state.ray = { end: rayEnd(state.position, normalizeVector(aim), pattern.range ?? WORLD.maxX - WORLD.minX) };
    }
    const interval = ammo?.delivery === 'barrage' ? pattern.interval ?? 0 : 0;
    const delaySteps = Math.round(index * interval / BALLISTICS.fixedStep);
    return { state, delaySteps };
  });
}

/** Walks the same launch pattern and split tree used by ProjectileSystem. */
export function simulateShot({
  shot, context, ignoreTankId = null, maxTime = BALLISTICS.maxFlightTime,
  collect = true, sampleEvery = 3, targetPoint = null, trackTunnel = false,
}) {
  const ammo = shot.ammo ?? null;
  if (ammo?.delivery === 'self') {
    const owner = context.tanks.find((tank) => tank?.id === ignoreTankId);
    return previewTankJump(planTankJump({ shot, ...context, owner }), { collect, sampleEvery });
  }
  const result = {
    trajectory: [], segments: [], bombletPaths: [], additionalPaths: [], impacts: [],
    splitPoint: null, splitVelocity: null, duration: 0, outOfBounds: false,
  };
  const queue = createShotLaunches(shot, ammo).map(({ state, delaySteps }) => ({
    state, start: delaySteps * BALLISTICS.fixedStep,
  }));
  for (let index = 0; index < queue.length; index += 1) {
    const { state, start } = queue[index];
    const run = runProjectilePhases(state, context, { ammo, ignoreTankId, maxTime, collect, sampleEvery, targetPoint, trackTunnel, trackVelocity: ammo?.terrain?.chevron != null });
    const stage = state.stage ?? 0;
    const impact = run.collision && { ...run.collision, stage };
    if (index === 0) {
      if (trackTunnel) result.tunnelPath = run.tunnelPath;
      result.trajectory = run.trajectory;
      result.segments = run.segments;
      result.splitPoint = run.splitPoint;
      if (run.splitPoint) result.splitVelocity = { ...state.velocity };
    } else {
      const paths = stage > 0 ? result.bombletPaths : result.additionalPaths;
      paths.push({ trajectory: run.trajectory, segments: run.segments, impact, stage, splitPoint: run.splitPoint });
    }
    for (const contact of run.impacts) {
      if (contact.type !== 'out') result.impacts.push({ ...contact, stage });
    }
    result.duration = Math.max(result.duration, start + run.duration);
    for (const child of run.children ?? []) queue.push({ state: child, start: start + run.duration });
  }
  result.outOfBounds = result.impacts.length === 0;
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
    safe: prediction.impacts.some((impact) => !impact.dud && !impact.trace && impact.type !== 'out' && impact.type !== 'expired'),
  };
}

export function clampPower(power) {
  return clamp(power, BALLISTICS.minPower, BALLISTICS.maxPower);
}