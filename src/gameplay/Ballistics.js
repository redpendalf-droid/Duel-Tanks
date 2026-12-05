import { BALLISTICS, WORLD } from '../core/GameConfig.js';
import { clamp } from '../core/MathUtils.js';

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

export function createProjectileState({ position, direction, speed, gravity = WORLD.gravity, ammo = null }) {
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
    // Phase bookkeeping. Budgets come from the catalog and are consumed by the
    // phase engine, so the same numbers drive preview and live flight.
    phase: PHASE.BALLISTIC,
    bounceLeft: ammo?.bounce?.count ?? 0,
    rollLeft: ammo?.roll?.distance ?? 0,
    rollSteps: 0,
    digLeft: ammo?.dig?.depth ?? 0,
    homingLeft: ammo?.homing ? ammo.homing.duration ?? BALLISTICS.homing.duration : 0,
    underground: false,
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

  if (isOutOfBounds(position)) {
    return { type: 'out', point: { ...position }, t: 1, time: state.time };
  }

  let best = findTankCollision(state, context, ignoreTankId);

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
    for (let i = 0; i < BALLISTICS.crossingRefinements; i += 1) {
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
        time: state.time - (1 - t) * (state.time - (state.time - BALLISTICS.fixedStep)),
        point,
        surface: terrainHeightAt(context, point.x, point.z),
      };
    }
  } else {
    // Additional samples catch a sharp crest between two above-ground points.
    const spacing = 1 / (BALLISTICS.crestSamples + 1);
    for (let sample = 1; sample <= BALLISTICS.crestSamples; sample += 1) {
      const t = sample * spacing;
      const point = pointAt(previous, position, t);
      if (point.y - terrainHeightAt(context, point.x, point.z) <= 0) {
        let low = Math.max(0, t - spacing);
        let high = t;
        for (let i = 0; i < BALLISTICS.crestRefinements; i += 1) {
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

/** Keeps only the part of the velocity that runs along the surface. */
function surfaceVelocity(velocity, normal, retention = BALLISTICS.roll.entryRetention) {
  const normalSpeed = dot(velocity, normal);
  const tangent = {
    x: velocity.x - normal.x * normalSpeed,
    y: velocity.y - normal.y * normalSpeed,
    z: velocity.z - normal.z * normalSpeed,
  };
  return scaled(tangent, retention);
}

function reposition(state, point, offset = null) {
  state.position.x = point.x + (offset?.x ?? 0);
  state.position.y = point.y + (offset?.y ?? 0);
  state.position.z = point.z + (offset?.z ?? 0);
  state.previous.x = state.position.x;
  state.previous.y = state.position.y;
  state.previous.z = state.position.z;
}

function applyBounce(state, collision, ammo, terrain) {
  const bounce = ammo.bounce;
  if (!bounce || state.bounceLeft <= 0) return false;
  const normal = terrain.normalAt(collision.point.x, collision.point.z);
  const skin = bounce.skin ?? BALLISTICS.bounce.skin;
  state.velocity = bounceVelocity(state.velocity, normal, bounce);
  state.bounceLeft -= 1;
  state.phase = PHASE.BALLISTIC;
  state.underground = false;
  reposition(state, collision.point, scaled(normal, skin));
  return true;
}

function beginRolling(state, collision, ammo, terrain) {
  const roll = ammo.roll;
  if (!roll || state.rollLeft <= 0) return false;
  const normal = terrain.normalAt(collision.point.x, collision.point.z);
  const skin = roll.skin ?? BALLISTICS.roll.skin;
  state.velocity = surfaceVelocity(state.velocity, normal, roll.entryRetention ?? BALLISTICS.roll.entryRetention);
  state.phase = PHASE.ROLLING;
  state.rollSteps = 0;
  state.underground = false;
  state.position.x = collision.point.x;
  state.position.z = collision.point.z;
  state.position.y = terrain.heightAt(collision.point.x, collision.point.z) + skin;
  reposition(state, state.position);
  return true;
}

function beginDigging(state, collision, ammo) {
  const dig = ammo.dig;
  if (!dig || state.digLeft <= 0) return false;
  state.velocity = scaled(state.velocity, dig.entryRetention ?? BALLISTICS.dig.entryRetention);
  state.phase = PHASE.DIGGING;
  state.underground = true;
  reposition(state, collision.point);
  return true;
}

/**
 * Rolling phase: the shell stays glued to the heightfield. Speed is reduced by
 * friction and by the slope it is climbing, and gained while it rolls downhill.
 * A hard step budget keeps a nearly flat slope from eating the frame.
 */
function stepRollingPhase(state, dt, runtime) {
  const { ammo, context, ignoreTankId = null } = runtime;
  const roll = ammo.roll ?? {};
  const terrain = context.terrain;
  const skin = roll.skin ?? BALLISTICS.roll.skin;
  const friction = roll.friction ?? BALLISTICS.roll.friction;
  const maxSpeed = roll.maxSpeed ?? BALLISTICS.roll.maxSpeed;
  const minSpeed = roll.minSpeed ?? BALLISTICS.roll.minSpeed;
  const maxSteps = roll.maxSteps ?? BALLISTICS.roll.maxSteps;

  state.time += dt;
  state.stepCount += 1;
  state.rollSteps += 1;
  state.previous.x = state.position.x;
  state.previous.y = state.position.y;
  state.previous.z = state.position.z;

  let speed = Math.hypot(state.velocity.x, state.velocity.z);
  if (speed < EPSILON) return { type: 'impact', collision: terrainImpact(state, terrain, { rolled: true }) };

  const dirX = state.velocity.x / speed;
  const dirZ = state.velocity.z / speed;
  const probe = Math.max(BALLISTICS.roll.minSlopeProbe, speed * dt);
  const height = terrain.heightAt(state.position.x, state.position.z);
  const ahead = terrain.heightAt(state.position.x + dirX * probe, state.position.z + dirZ * probe);
  const slope = (ahead - height) / probe;
  speed = clamp(speed - (slope * state.gravity + friction) * dt, 0, maxSpeed);

  const travel = speed * dt;
  state.position.x += dirX * travel;
  state.position.z += dirZ * travel;
  state.position.y = terrain.heightAt(state.position.x, state.position.z) + skin;
  state.velocity = { x: dirX * speed, y: 0, z: dirZ * speed };
  state.rollLeft -= travel;

  if (!isPointInBounds(state.position, BALLISTICS.roll.boundaryMargin)) {
    return { type: 'impact', collision: { type: 'out', point: { ...state.position }, time: state.time } };
  }
  const tankHit = findTankCollision(state, context, ignoreTankId);
  if (tankHit) return { type: 'impact', collision: { ...tankHit, rolled: true } };
  if (state.rollLeft <= 0 || state.rollSteps >= maxSteps || speed <= minSpeed) {
    return { type: 'impact', collision: terrainImpact(state, terrain, { rolled: true }) };
  }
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

/**
 * Digging phase: the shell keeps its heading under the surface until the depth
 * budget runs out, then detonates below ground. A one-layer heightfield has no
 * tunnel ceiling, so the crater is carved from underneath and line of sight is
 * ignored for the blast (see CombatSystem.resolveExplosion).
 */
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

  state.velocity.y -= state.gravity * gravityScale * dt;
  state.velocity = scaled(state.velocity, Math.max(0, 1 - decay * dt));
  const speed = Math.hypot(state.velocity.x, state.velocity.y, state.velocity.z);

  state.position.x += state.velocity.x * dt;
  state.position.y += state.velocity.y * dt;
  state.position.z += state.velocity.z * dt;
  state.digLeft -= speed * dt;

  if (!isPointInBounds(state.position, BALLISTICS.dig.boundaryMargin)) {
    return { type: 'impact', collision: { type: 'out', point: { ...state.position }, time: state.time } };
  }
  const tankHit = findTankCollision(state, context, ignoreTankId);
  if (tankHit) return { type: 'impact', collision: { ...tankHit, underground: true } };
  if (state.digLeft <= 0 || state.position.y <= floor || speed < BALLISTICS.dig.minSpeed) {
    return { type: 'impact', collision: terrainImpact(state, terrain, { underground: true }) };
  }
  return null;
}

/**
 * Advances one fixed step and reports what happened:
 *   null          – still flying (or rolling / digging)
 *   {type:'bounce'}     – reflected off the terrain, flight continues
 *   {type:'transition'} – entered the rolling or digging phase
 *   {type:'impact'}     – detonate here (collision carries the details)
 */
export function advanceProjectile(state, dt, runtime = {}) {
  const { context, ammo = null, ignoreTankId = null, targetPoint = null } = runtime;
  const behavior = ammo?.behavior ?? 'ballistic';

  if (state.phase === PHASE.ROLLING) return stepRollingPhase(state, dt, runtime);
  if (state.phase === PHASE.DIGGING) return stepDiggingPhase(state, dt, runtime);

  if (behavior === 'homing' && targetPoint && state.homingLeft > 0) {
    const homing = ammo.homing ?? {};
    if (state.time >= (homing.startDelay ?? 0)) stepHomingProjectile(state, dt, targetPoint, homing);
    state.homingLeft = Math.max(0, state.homingLeft - dt);
  }

  stepProjectile(state, dt);

  const collision = findCollision(state, context, ignoreTankId);
  if (!collision) return null;
  if (collision.type !== 'terrain') return { type: 'impact', collision };

  if (behavior === 'ricochet' && applyBounce(state, collision, ammo, context.terrain)) {
    return { type: 'bounce', collision, count: state.bounceLeft };
  }
  if (behavior === 'rolling' && beginRolling(state, collision, ammo, context.terrain)) {
    return { type: 'transition', collision, phase: state.phase };
  }
  if (behavior === 'digging' && beginDigging(state, collision, ammo)) {
    return { type: 'transition', collision, phase: state.phase };
  }
  return { type: 'impact', collision };
}

/**
 * Steers a homing shell: the heading turns towards the target by at most
 * `turnRate` radians per second, the speed is preserved. Target acquisition is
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
  if (angle < 1e-4) return false;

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

  const turned = rotateAboutAxis(current, axis, Math.min(angle, turnRateSafe(homing)) * dt);
  state.velocity = scaled(turned, speed);
  return true;
}

function turnRateSafe(homing) {
  return homing.turnRate ?? BALLISTICS.homing.turnRate;
}

export function shouldSplitCluster(state, ammo, hasSplit = false) {
  return (
    ammo?.fuse === 'apex' &&
    !hasSplit &&
    state.time > BALLISTICS.fragment.armTime &&
    state.velocity.y <= 0
  );
}

/**
 * The split tree of a shell, declared entirely in the catalog: stage 0 is the
 * shell itself, stage 1 its first generation of fragments, and so on. A plain
 * cluster simply declares `fuse: 'apex'` plus a bomblet count.
 */
export function stageList(ammo) {
  if (!ammo) return [];
  if (Array.isArray(ammo.stages) && ammo.stages.length > 0) return ammo.stages;
  if (ammo.fuse === 'apex') return [{ count: ammo.bombletCount ?? BALLISTICS.fragment.count }];
  return [];
}

export function shouldSplitStage(state, ammo, stageIndex) {
  const stage = stageList(ammo)[stageIndex];
  if (!stage || !state) return false;
  if (state.velocity.y > 0) return false;
  return state.time >= (stage.armTime ?? BALLISTICS.fragment.armTime);
}

export function createStageVelocities(baseVelocity, stage = {}) {
  const count = stage.count ?? BALLISTICS.fragment.count;
  const spread = stage.spread ?? BALLISTICS.fragment.spread;
  const lift = stage.lift ?? BALLISTICS.fragment.lift;
  const fan = stage.fan ?? BALLISTICS.fragment.fan;
  const drift = stage.drift ?? BALLISTICS.fragment.drift;
  const rise = stage.rise ?? BALLISTICS.fragment.rise;
  const center = (count - 1) / 2;
  const result = [];
  for (let i = 0; i < count; i += 1) {
    const offset = i - center;
    result.push({
      x: baseVelocity.x + offset * spread,
      y: Math.max(BALLISTICS.fragment.minVerticalSpeed, baseVelocity.y * BALLISTICS.fragment.verticalRetention) + lift + Math.abs(offset) * rise,
      z: baseVelocity.z + Math.sin(i * fan) * drift,
    });
  }
  return result;
}

function childState(parent, velocity, stageIndex) {
  return {
    position: {
      x: parent.position.x,
      y: parent.position.y + BALLISTICS.fragment.spawnLift,
      z: parent.position.z,
    },
    previous: { ...parent.position },
    velocity: { ...velocity },
    gravity: parent.gravity,
    time: 0,
    stepCount: 0,
    phase: PHASE.BALLISTIC,
    bounceLeft: parent.bounceLeft ?? 0,
    rollLeft: 0,
    rollSteps: 0,
    digLeft: 0,
    homingLeft: 0,
    underground: false,
    stage: stageIndex,
  };
}

export function createStageStates(splitState, stage, parentStageIndex = 0) {
  return createStageVelocities(splitState.velocity, stage).map((velocity) =>
    childState(splitState, velocity, parentStageIndex + 1),
  );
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
    splitWhen = null,
    targetPoint = null,
    onEvent = null,
  } = options;

  const flat = collect ? [{ ...state.position }] : [];
  const segments = [];
  let segment = { kind: state.phase, from: 0, to: flat.length, impacts: [] };
  segments.push(segment);

  let collision = null;
  let splitPoint = null;
  let steps = 0;

  while (state.time < maxTime) {
    const event = advanceProjectile(state, BALLISTICS.fixedStep, {
      context,
      ammo,
      ignoreTankId,
      targetPoint,
    });
    steps += 1;
    if (collect && steps % sampleEvery === 0) flat.push({ ...state.position });

    if (event) {
      onEvent?.(event);
      if (event.type === 'bounce' || event.type === 'transition') {
        if (collect && event.collision) flat.push({ ...event.collision.point });
        segment.to = flat.length;
        segment = { kind: state.phase, from: flat.length, to: flat.length, impacts: [] };
        segments.push(segment);
        continue;
      }
      if (event.type === 'impact') {
        collision = event.collision;
        if (collision) segment.impacts.push(impactFromCollision(collision));
        if (collect && collision?.point) flat.push({ ...collision.point });
      }
      break;
    }

    if (splitWhen && splitWhen(state)) {
      splitPoint = { ...state.position };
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
    collision,
    splitPoint,
    duration: state.time,
    steps,
    timedOut: !collision && !splitPoint,
  };
}

function impactFromCollision(collision) {
  return { ...collision, point: { ...collision.point } };
}

function createStateFromShot(shot, ammo) {
  return createProjectileState({
    position: shot.position,
    direction: shot.direction,
    speed: shot.speed,
    gravity: (shot.gravity ?? WORLD.gravity) * (shot.ammo?.gravityScale ?? 1),
    ammo,
  });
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
  targetPoint = null,
}) {
  const ammo = shot.ammo ?? null;
  const state = createStateFromShot(shot, ammo);

  const result = {
    trajectory: [],
    segments: [],
    bombletPaths: [],
    impacts: [],
    splitPoint: null,
    splitVelocity: null,
    duration: 0,
    outOfBounds: false,
  };

  if (ammo?.fuse !== 'apex') {
    const run = runProjectilePhases(state, context, {
      ammo,
      ignoreTankId,
      maxTime,
      collect,
      sampleEvery,
      targetPoint,
    });
    result.trajectory = run.trajectory;
    result.segments = run.segments;
    result.duration = run.duration;
    if (run.collision) {
      const impact = impactFromCollision(run.collision);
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

  // Staged shell: the shell bursts into its first generation of fragments and
  // every fragment may burst again, so the whole tree is walked breadth-first.
  const stages = stageList(ammo);
  const root = runProjectilePhases(state, context, {
    ammo,
    ignoreTankId,
    maxTime,
    collect,
    sampleEvery,
    targetPoint,
    splitWhen: (current) => shouldSplitStage(current, ammo, 0),
  });
  result.trajectory = root.trajectory;
  result.segments = root.segments;
  result.duration = root.duration;
  result.splitPoint = root.splitPoint;
  if (root.splitPoint) result.splitVelocity = { ...state.velocity };

  if (root.collision) {
    if (root.collision.type === 'out') {
      result.outOfBounds = true;
    } else {
      result.impacts.push({ ...impactFromCollision(root.collision), dud: true });
    }
    return result;
  }

  if (!root.splitPoint) {
    result.outOfBounds = true;
    return result;
  }

  let longest = state.time;
  const generation = [{ state, stageIndex: 0, splitPoint: root.splitPoint }];
  for (let index = 0; index < generation.length; index += 1) {
    const parent = generation[index];
    const stage = stages[parent.stageIndex];
    if (!stage) continue;
    const children = createStageStates(parent.state, stage, parent.stageIndex);
    for (const child of children) {
      const run = runProjectilePhases(child, context, {
        ammo,
        ignoreTankId,
        maxTime: maxTime - parent.state.time + BALLISTICS.fragment.flightGrace,
        collect,
        sampleEvery,
        targetPoint,
        splitWhen: (current) => shouldSplitStage(current, ammo, parent.stageIndex + 1),
      });
      longest = Math.max(longest, parent.state.time + run.duration);
      if (collect) {
        run.trajectory.unshift({ ...parent.splitPoint });
        run.trajectory[0].y += BALLISTICS.fragment.spawnLift;
      }
      const impact = run.collision ? impactFromCollision(run.collision) : null;
      if (impact) impact.stage = parent.stageIndex + 1;
      result.bombletPaths.push({
        trajectory: run.trajectory,
        segments: run.segments,
        impact,
        stage: parent.stageIndex + 1,
        splitPoint: run.splitPoint ?? null,
      });
      if (impact && impact.type !== 'out') {
        result.impacts.push(impact);
      }
      if (run.splitPoint) {
        generation.push({
          state: child,
          stageIndex: parent.stageIndex + 1,
          splitPoint: run.splitPoint,
        });
      }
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