import { describe, expect, it } from 'vitest';
import {
  createBombletStates,
  createProjectileState,
  directionFromAngles,
  estimateTrajectoryMetrics,
  findCollision,
  segmentAabbEntry,
  shouldSplitCluster,
  simulateShot,
  stepProjectile,
} from '../../src/gameplay/Ballistics.js';
import { createContext, createHeightfield, createTank } from './helpers.js';

const flat = () => createHeightfield({ ground: 0, ridge: 0 });
// Mirrors the catalog declaration: behaviour lives in data, not in `kind`.
const cluster = { id: 'cluster', kind: 'cluster', behavior: 'staged', fuse: 'apex', bombletCount: 5 };

function shot(overrides = {}) {
  return {
    position: { x: -40, y: 0.2, z: 0 },
    direction: directionFromAngles(45, 0, 1),
    speed: 40,
    ...overrides,
  };
}

describe('ballistic primitives', () => {
  it('converts elevation and azimuth into a normalised world direction', () => {
    const forward = directionFromAngles(0, 0, 1);
    expect(forward).toEqual({ x: 1, y: 0, z: 0 });
    const away = directionFromAngles(0, 0, -1);
    expect(away.x).toBe(-1);
    const high = directionFromAngles(90, 0, 1);
    expect(high.y).toBeCloseTo(1, 6);
    expect(high.x).toBeCloseTo(0, 6);
  });

  it('advances a projectile with a deterministic semi-implicit step', () => {
    const state = createProjectileState({
      position: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 1, z: 0 },
      speed: 10,
      gravity: 20,
    });
    stepProjectile(state, 0.1);
    expect(state.position.x).toBeCloseTo(10 / Math.sqrt(2) * 0.1, 6);
    expect(state.velocity.y).toBeCloseTo(10 / Math.sqrt(2) - 2, 6);
    expect(state.stepCount).toBe(1);
    expect(state.previous).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('intersects a segment with an AABB and rejects misses', () => {
    const box = { min: { x: 1, y: -1, z: -1 }, max: { x: 2, y: 1, z: 1 } };
    expect(segmentAabbEntry({ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, box)).toBeCloseTo(1 / 3, 6);
    expect(segmentAabbEntry({ x: 0, y: 3, z: 0 }, { x: 3, y: 3, z: 0 }, box)).toBe(-1);
    expect(segmentAabbEntry({ x: 0, y: 0, z: 0 }, { x: 0.5, y: 0, z: 0 }, box)).toBe(-1);
  });
});

describe('simulateShot', () => {
  it('lands on the flat ground and is bit-for-bit repeatable', () => {
    const context = createContext([], flat());
    const first = simulateShot({ shot: shot(), context, collect: true, sampleEvery: 1 });
    const second = simulateShot({ shot: shot(), context, collect: true, sampleEvery: 1 });
    expect(first.impacts).toHaveLength(1);
    expect(first.impacts[0].type).toBe('terrain');
    expect(first.impacts[0].point.y).toBeGreaterThanOrEqual(-0.25);
    expect(first.impacts[0].point.y).toBeLessThan(0.5);
    expect(first.duration).toBeGreaterThan(1);
    expect(first.trajectory.length).toBeGreaterThan(50);
    expect(first.impacts[0].point).toEqual(second.impacts[0].point);
    expect(first.duration).toBe(second.duration);
  });

  it('detects a tank hit before the ground and honours ignoreTankId', () => {
    const target = createTank({ id: 'enemy', x: -34, width: 4, height: 4 });
    const context = createContext([target], flat());
    const direct = simulateShot({
      shot: shot({ direction: directionFromAngles(2, 0, 1), position: { x: -40, y: 1.8, z: 0 } }),
      context,
      collect: false,
    });
    expect(direct.impacts[0].type).toBe('tank');
    expect(direct.impacts[0].tankId).toBe('enemy');

    const ignored = simulateShot({
      shot: shot({ direction: directionFromAngles(2, 0, 1), position: { x: -40, y: 1.8, z: 0 } }),
      context,
      ignoreTankId: 'enemy',
      collect: false,
    });
    expect(ignored.impacts[0].type).toBe('terrain');
  });

  it('reports an out-of-bounds shot without inventing an impact', () => {
    const context = createContext([], flat());
    const result = simulateShot({
      shot: shot({ position: { x: -75, y: 20, z: 0 }, direction: directionFromAngles(2, 0, -1), speed: 80 }),
      context,
      collect: false,
    });
    expect(result.outOfBounds).toBe(true);
    expect(result.impacts).toHaveLength(0);
  });

  it('reports a timeout as out of bounds', () => {
    const context = createContext([], flat());
    const result = simulateShot({ shot: shot(), context, maxTime: 0.01, collect: false });
    expect(result.outOfBounds).toBe(true);
    expect(result.impacts).toHaveLength(0);
  });

  it('splits a cluster shell at apex into five deterministic bomblets', () => {
    const context = createContext([], flat());
    const result = simulateShot({
      shot: shot({ position: { x: -40, y: 5, z: 0 }, direction: directionFromAngles(62, 0, 1), speed: 55, ammo: cluster }),
      context,
      collect: true,
      sampleEvery: 4,
    });
    expect(result.splitPoint).not.toBeNull();
    expect(result.impacts).toHaveLength(5);
    expect(result.bombletPaths).toHaveLength(5);
    expect(result.impacts.every((impact) => impact.type === 'terrain')).toBe(true);
  });

  it('marks a cluster impact before apex as a dud', () => {
    const wall = createTank({ id: 'wall', x: -36, width: 2, height: 14 });
    const context = createContext([wall], flat());
    const result = simulateShot({
      shot: shot({ position: { x: -40, y: 5, z: 0 }, direction: directionFromAngles(5, 0, 1), speed: 40, ammo: cluster }),
      context,
      collect: false,
    });
    expect(result.splitPoint).toBeNull();
    expect(result.impacts).toHaveLength(1);
    expect(result.impacts[0].dud).toBe(true);
    expect(result.impacts[0].type).toBe('tank');
  });

  it('exposes a safe flag only for real, non-dud impacts', () => {
    const context = createContext([], flat());
    const result = simulateShot({ shot: shot(), context, collect: true });
    expect(estimateTrajectoryMetrics(result).safe).toBe(true);
    expect(estimateTrajectoryMetrics({ ...result, impacts: [{ ...result.impacts[0], dud: true }] }).safe).toBe(false);
  });
});

describe('cluster helpers', () => {
  it('does not split twice and waits for the descending part of the arc', () => {
    const state = { time: 0.3, velocity: { y: 2 } };
    expect(shouldSplitCluster(state, cluster, false)).toBe(false);
    state.velocity.y = -1;
    expect(shouldSplitCluster(state, cluster, false)).toBe(true);
    expect(shouldSplitCluster(state, cluster, true)).toBe(false);
    expect(shouldSplitCluster(state, { id: 'standard', behavior: 'ballistic', fuse: 'impact' }, false)).toBe(false);
  });

  it('creates one state per bomblet with diverging lateral velocity', () => {
    const states = createBombletStates(
      { position: { x: 1, y: 20, z: 2 }, gravity: 26 },
      { x: 30, y: 0, z: 0 },
      5,
    );
    expect(states).toHaveLength(5);
    expect(new Set(states.map((entry) => entry.position.x))).toEqual(new Set([1]));
    const xs = states.map((entry) => entry.velocity.x);
    expect(Math.min(...xs)).toBeLessThan(30);
    expect(Math.max(...xs)).toBeGreaterThan(30);
  });
});
