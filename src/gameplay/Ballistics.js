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

/* ------------------------------------------------------------------ */
/* Phase engine                                                        */
/* ------------------------------------------------------------------ */

/**
 * Reflects the shell off a surface normal: the tangential part keeps a
 * fraction of its speed, the normal part bounces back with restitution.
 */
export function bounceVelocity(velocity, normal, bounce = {}) {
  const restitution = bounce.restitution ?? 0.55;
  const friction = bounce.friction ?? 0.78;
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
function surfaceVelocity(velocity, normal, retention = 0.7) {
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
  const skin = bounce.skin ?? 0.06;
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
  const skin = roll.skin ?? 0.28;
  state.velocity = surfaceVelocity(state.velocity, normal, roll.entryRetention ?? 0.7);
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
  state.velocity = scaled(state.velocity, dig.entryRetention ?? 0.75);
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
  const skin = roll.skin ?? 0.28;
  const friction = roll.friction ?? 2.4;
  const maxSpeed = roll.maxSpeed ?? 26;
  const minSpeed = roll.minSpeed ?? 0.9;
  const maxSteps = roll.maxSteps ?? 1200;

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
  const probe = Math.max(0.4, speed * dt);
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

  if (!isPointInBounds(state.position, 0.6)) {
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
  const decay = dig.decay ?? 0.55;
  const gravityScale = dig.gravityScale ?? 0.25;
  // The heightfield floor sits at -2.2; a shell never digs through it.
  const floor = dig.floor ?? -1.2;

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

  if (!isPointInBounds(state.position, 0.4)) {
    return { type: 'impact', collision: { type: 'out', point: { ...state.position }, time: state.time } };
  }
  const tankHit = findTankCollision(state, context, ignoreTankId);
  if (tankHit) return { type: 'impact', collision: { ...tankHit, underground: true } };
  if (state.digLeft <= 0 || state.position.y <= floor || speed < 1.2) {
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
    phase: PHASE.BALLISTIC,
    bounceLeft: splitState.bounceLeft ?? 0,
    rollLeft: 0,
    rollSteps: 0,
    digLeft: 0,
    underground: false,
  }));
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

  // Staged shell (apex fuse): fly until apex or first collision.
  const run = runProjectilePhases(state, context, {
    ammo,
    ignoreTankId,
    maxTime,
    collect,
    sampleEvery,
    targetPoint,
    splitWhen: (current) => shouldSplitCluster(current, ammo, false),
  });
  result.trajectory = run.trajectory;
  result.segments = run.segments;
  result.duration = run.duration;
  result.splitPoint = run.splitPoint;
  if (run.splitPoint) result.splitVelocity = { ...state.velocity };

  if (run.collision) {
    if (run.collision.type === 'out') {
      result.outOfBounds = true;
    } else {
      result.impacts.push({ ...impactFromCollision(run.collision), dud: true });
    }
    return result;
  }

  if (!run.splitPoint) {
    result.outOfBounds = true;
    return result;
  }

  const bombletStates = createBombletStates(state, state.velocity, ammo.bombletCount ?? 5);
  let longest = state.time;
  for (const bombletState of bombletStates) {
    const bomblet = runProjectilePhases(bombletState, context, {
      ammo,
      ignoreTankId,
      maxTime: maxTime - state.time + 0.5,
      collect,
      sampleEvery,
      targetPoint,
    });
    longest = Math.max(longest, state.time + bomblet.duration);
    if (collect) {
      bomblet.trajectory.unshift({ ...run.splitPoint });
      bomblet.trajectory[0].y += 0.15;
    }
    const impact = bomblet.collision ? impactFromCollision(bomblet.collision) : null;
    result.bombletPaths.push({
      trajectory: bomblet.trajectory,
      segments: bomblet.segments,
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