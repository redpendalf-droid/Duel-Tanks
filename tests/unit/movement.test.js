import { describe, expect, it } from 'vitest';
import { MOVE, WORLD } from '../../src/core/GameConfig.js';
import {
  canStep,
  canStepTo,
  hasWalkableExit,
  sampleFootprint,
  stepOptions,
  stepTarget,
} from '../../src/gameplay/Movement.js';
import { createHeightfield } from './helpers.js';
import { PROFILE_HEIGHTS, PROFILE_START_X, PROFILE_STEP_X } from './fixtures/terrain-profile.js';

/** Heightfield built from the sampled profile of the real sector (x only). */
function profileTerrain() {
  const terrain = {
    slopeAt(x, z = 0, sampleDistance = 1.1) {
      return {
        x: (terrain.heightAt(x + sampleDistance, z) - terrain.heightAt(x - sampleDistance, z)) / (2 * sampleDistance),
        z: 0,
      };
    },
    heightAt(x) {
      const index = (x - PROFILE_START_X) / PROFILE_STEP_X;
      const low = Math.max(0, Math.min(PROFILE_HEIGHTS.length - 1, Math.floor(index)));
      const high = Math.max(0, Math.min(PROFILE_HEIGHTS.length - 1, low + 1));
      const t = Math.max(0, Math.min(1, index - low));
      return PROFILE_HEIGHTS[low] + (PROFILE_HEIGHTS[high] - PROFILE_HEIGHTS[low]) * t;
    },
  };
  return terrain;
}

function makeTank(terrain, { x = -WORLD.tankX, z = 0, facingSign = 1, moveSteps = MOVE.stepsPerRound, opponents = [] } = {}) {
  return { x, z, facingSign, moveSteps, isMoving: false, terrain, opponents };
}

/** Walks repeatedly in one direction and reports how many steps were legal. */
function walk(tank, direction, steps = MOVE.stepsPerRound) {
  let moved = 0;
  for (let i = 0; i < steps; i += 1) {
    if (!canStep(tank, direction)) break;
    const to = stepTarget({ x: tank.x, z: tank.z, direction, facingSign: tank.facingSign });
    tank.x = to.x;
    tank.z = to.z;
    tank.moveSteps -= 1;
    moved += 1;
  }
  return moved;
}

describe('stepTarget', () => {
  it('walks toward the enemy when asked to go forward', () => {
    expect(stepTarget({ x: -WORLD.tankX, z: 0, direction: 1, facingSign: 1 })).toEqual({ x: -WORLD.tankX + MOVE.stepDistance, z: 0 });
    expect(stepTarget({ x: WORLD.tankX, z: 0, direction: 1, facingSign: -1 })).toEqual({ x: WORLD.tankX - MOVE.stepDistance, z: 0 });
    expect(stepTarget({ x: -WORLD.tankX, z: 0, direction: -1, facingSign: 1 })).toEqual({ x: -WORLD.tankX - MOVE.stepDistance, z: 0 });
  });

  it('never changes the lateral offset', () => {
    expect(stepTarget({ x: 0, z: 7.5, direction: 1, facingSign: 1 }).z).toBe(7.5);
  });
});

describe('canStepTo', () => {
  const terrain = createHeightfield({ ground: 5, ridge: 0, ridgeAt: -100, ridgeWidth: 20 });

  it('refuses to leave the sector', () => {
    const from = { x: WORLD.minX + MOVE.edgeMargin + MOVE.stepDistance, z: 0 };
    expect(canStepTo({ terrain, from, to: { x: WORLD.minX + MOVE.edgeMargin - 0.5, z: 0 } })).toBe(false);
    expect(canStepTo({ terrain, from, to: { x: WORLD.maxX - MOVE.edgeMargin + 0.5, z: 0 } })).toBe(false);
    expect(canStepTo({ terrain, from, to: { x: 0, z: WORLD.maxZ - MOVE.edgeMargin + 0.5 } })).toBe(false);
  });

  it('refuses a step longer than one step distance', () => {
    const from = { x: 0, z: 0 };
    expect(canStepTo({ terrain, from, to: { x: MOVE.stepDistance * 2, z: 0 } })).toBe(false);
    expect(canStepTo({ terrain, from, to: { x: MOVE.stepDistance, z: 0 } })).toBe(true);
  });

  it('refuses walls, ledges and pockets', () => {
    const wall = {
      heightAt: (x) => (x > 1.2 ? 14 : 5),
      slopeAt: (x) => ({ x: x > 1.2 ? 2.6 : 0.02, z: 0 }),
    };
    expect(canStepTo({ terrain: wall, from: { x: 0, z: 0 }, to: { x: MOVE.stepDistance, z: 0 } })).toBe(false);

    const pocket = {
      heightAt: (x) => 5 - Math.max(0, 3 - Math.abs(x)) * 1.4,
      slopeAt: (x) => ({ x: Math.abs(x) < 2 ? 1.9 : 0.05, z: 0 }),
    };
    expect(hasWalkableExit(pocket, 0, 0)).toBe(false);
    expect(canStepTo({ terrain: pocket, from: { x: -6, z: 0 }, to: { x: 0, z: 0 } })).toBe(false);
  });

  it('refuses to close in on the enemy hull', () => {
    const opponents = [{ x: WORLD.tankX, z: 0, alive: true }];
    const from = { x: -WORLD.tankX, z: 0 };
    const to = { x: -WORLD.tankX + MOVE.stepDistance, z: 0 };
    expect(canStepTo({ terrain, from, to, opponents: [{ x: to.x, z: 0, alive: true }] })).toBe(false);
    expect(canStepTo({ terrain, from, to, opponents })).toBe(true);
  });

  it('ignores destroyed hulls and tanks without a position', () => {
    const from = { x: -WORLD.tankX, z: 0 };
    const to = { x: -WORLD.tankX + MOVE.stepDistance, z: 0 };
    expect(canStepTo({ terrain, from, to, opponents: [{ x: to.x, z: 0, alive: false }] })).toBe(true);
    expect(canStepTo({ terrain, from, to, opponents: [null, {}] })).toBe(true);
  });

  it('rejects malformed destinations', () => {
    const from = { x: 0, z: 0 };
    expect(canStepTo({ terrain, from, to: { x: Number.NaN, z: 0 } })).toBe(false);
    expect(canStepTo({ terrain, from, to: null })).toBe(false);
    expect(canStepTo({ terrain, from: null, to: from })).toBe(false);
    expect(canStepTo({ terrain: null, from, to: from })).toBe(false);
  });
});

describe('sampleFootprint', () => {
  it('measures the ground under the whole hull', () => {
    const slope = createHeightfield({ ground: 5, ridge: 0, ridgeAt: -100, ridgeWidth: 20 });
    const flat = sampleFootprint(slope, 0, 0);
    expect(flat.rise).toBeCloseTo(0, 6);
    expect(flat.steepest).toBeLessThan(0.2);

    const steep = createHeightfield({ ground: 5, ridge: 22, ridgeAt: 0, ridgeWidth: 6 });
    const rough = sampleFootprint(steep, 0, 0);
    expect(rough.rise).toBeGreaterThan(1);
    expect(rough.steepest).toBeGreaterThan(MOVE.maxSlope);
  });
});

describe('step budget', () => {
  const terrain = profileTerrain();

  it('cannot step with an empty budget or while already moving', () => {
    expect(canStep(makeTank(terrain, { moveSteps: 0 }), 1)).toBe(false);
    const moving = makeTank(terrain);
    moving.isMoving = true;
    expect(canStep(moving, 1)).toBe(false);
    expect(stepOptions(moving)).toEqual({ backward: false, forward: false });
  });

  it('drives off the spawn platform but not into the cliff behind it', () => {
    const tank = makeTank(terrain);
    expect(stepOptions(tank)).toEqual({ backward: false, forward: true });
    expect(walk(tank, -1, MOVE.stepsPerRound)).toBe(0);
    expect(tank.x).toBe(-WORLD.tankX);
    expect(tank.moveSteps).toBe(MOVE.stepsPerRound);
  });

  it('lets the gunners reposition forward for several steps', () => {
    const tank = makeTank(terrain);
    const moved = walk(tank, 1, MOVE.stepsPerRound);
    expect(moved).toBeGreaterThanOrEqual(3);
    expect(tank.x).toBeGreaterThan(-WORLD.tankX + MOVE.stepDistance * 2);
    expect(tank.x).toBeLessThan(0);
    expect(tank.moveSteps).toBe(MOVE.stepsPerRound - moved);
  });
});