import { BALLISTICS, MOVE, TERRAIN, WORLD } from '../core/GameConfig.js';
import { clamp } from '../core/MathUtils.js';
import { payloadOf } from './WeaponSpec.js';

const { hullHalfLength, hullHalfWidth, hullHeight, hullSkin, hullCenter } = TERRAIN.volume;

export function surfaceHullY(left, right, center) {
  return (left + right + center * 1.3) / 3.3 + hullSkin;
}

function overlapsHull(point, box) {
  return point.x + hullHalfLength >= box.min.x && point.x - hullHalfLength <= box.max.x
    && point.z + hullHalfWidth >= box.min.z && point.z - hullHalfWidth <= box.max.z
    && point.y + hullHeight >= box.min.y && point.y <= box.max.y;
}

/** Compute the tank's entire manoeuvre on the same board used for the preview. */
export function planTankJump({ shot, terrain, tanks, owner }) {
  const jump = payloadOf(shot.ammo, 'jump');
  const start = { x: owner.x, y: owner.baseY, z: owner.z };
  const path = [start];
  const speed = clamp(shot.power ?? BALLISTICS.initialPower, BALLISTICS.minPower, BALLISTICS.maxPower) * jump.powerScale;
  const dt = BALLISTICS.fixedStep;
  const blockers = [...(terrain.volume?.walls ?? []), ...tanks
    .filter((tank) => tank && tank.id !== owner.id && tank.alive !== false)
    .map((tank) => tank.getHitBox())];
  let vertical = Math.max(0, shot.direction.y) * speed;
  for (let step = 0; step * dt < BALLISTICS.maxFlightTime; step += 1) {
    const previous = path[path.length - 1];
    vertical -= (shot.gravity ?? WORLD.gravity) * dt;
    const next = {
      x: previous.x + shot.direction.x * speed * dt,
      y: previous.y + vertical * dt,
      z: previous.z + shot.direction.z * speed * dt,
    };
    const support = terrain.tankSupport?.(next.x, next.z, next.y);
    const floor = support?.belowSurface ? support.y : surfaceHullY(
      terrain.heightAt(next.x - hullHalfLength, next.z),
      terrain.heightAt(next.x + hullHalfLength, next.z),
      terrain.heightAt(next.x, next.z),
    );
    const landed = vertical <= 0 && next.y <= floor;
    if (landed) next.y = floor;
    const leavesField = next.x < WORLD.minX + MOVE.edgeMargin || next.x > WORLD.maxX - MOVE.edgeMargin
      || next.z < WORLD.minZ + MOVE.edgeMargin || next.z > WORLD.maxZ - MOVE.edgeMargin;
    // A flat surface is walkable up to its first contact. A tunnel roof, a
    // wall, another hull or a sector boundary instead aborts the manoeuvre.
    const ceiling = terrain.isSolid?.(next.x, next.y + hullCenter, next.z)
      || terrain.isSolid?.(next.x, next.y + hullHeight, next.z);
    if (leavesField || blockers.some((box) => overlapsHull(next, box)) || ceiling) break;
    path.push(next);
    if (landed) return jumpPlan(path, false, owner.id);
  }
  // Retrace free space so a blocked jump finishes at a known valid position.
  const returnPath = path.slice(0, -1).reverse();
  return jumpPlan([...path, ...returnPath], true, owner.id);
}

function jumpPlan(path, blocked, tankId) {
  const duration = Math.max(1, path.length - 1) * BALLISTICS.fixedStep;
  return {
    path,
    duration,
    landing: { type: 'landing', point: path[path.length - 1], time: duration, tankId, stage: 0, blocked },
  };
}

export function previewTankJump(plan, { collect, sampleEvery }) {
  const trajectory = collect
    ? plan.path.filter((_, index) => index % sampleEvery === 0 || index === plan.path.length - 1)
    : [];
  return {
    trajectory,
    segments: [{ kind: 'jump', trajectory, impacts: [plan.landing] }],
    bombletPaths: [], additionalPaths: [], impacts: [plan.landing],
    splitPoint: null, splitVelocity: null, duration: plan.duration, outOfBounds: false,
  };
}
