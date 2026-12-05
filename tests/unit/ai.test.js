import { describe, expect, it } from 'vitest';
import { AI } from '../../src/core/GameConfig.js';
import { AIController } from '../../src/gameplay/AIController.js';
import { AMMO_ORDER } from '../../src/gameplay/AmmoCatalog.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { createHeightfield, createTank } from './helpers.js';

const noop = () => {};

/**
 * A duel staged on the analytical heightfield: real ballistics, real combat
 * funnel, stand-in hulls. Enough for the commander to plan exactly the way it
 * does in the battle.
 */
function makeWorld({
  hand = AMMO_ORDER,
  ownHealth = 120,
  targetHealth = 120,
  ridge = 0,
  ridgeWidth = 12,
  shooterX = -40,
  targetX = 20,
  difficulty = 1,
} = {}) {
  const terrain = createHeightfield({ ground: 0, ridge, ridgeWidth });
  const shooter = createTank({ id: 'enemy', x: shooterX, height: 2.4, health: ownHealth });
  const target = createTank({ id: 'player', x: targetX, height: 2.4, health: targetHealth });
  const inventory = {};
  for (const id of AMMO_ORDER) inventory[id] = 4;
  shooter.hand = hand.slice();
  shooter.inventory = inventory;
  const combat = new CombatSystem({
    terrain,
    tanks: [shooter, target],
    effects: { explosion: noop, smoke: noop, trail: noop, airburst: noop, addLight: noop, flame: noop },
    scenery: null,
    bus: { emit: noop },
  });
  const ai = new AIController({ shooter, target, terrain, combat, tanks: [shooter, target], difficulty });
  return { terrain, shooter, target, combat, ai };
}

/** Runs the whole staged search for every usable round and ranks the results. */
function ranking(world) {
  const { ai } = world;
  const situation = ai.describeSituation();
  return ai
    .usableAmmo(situation)
    .map((id) => {
      const candidate = ai.evaluateAmmo(id, true);
      if (!candidate) return null;
      return {
        id,
        score: candidate.score,
        damage: Math.round(candidate.damage),
        adjusted: ai.chooseAmmo([candidate], situation).adjustedScore,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.adjusted - a.adjusted);
}

/**
 * Valuation-only rig: real hulls (positions and health ratios) with a combat
 * stub, so `chooseAmmo` can be exercised without ballistics.
 */
function createStubAI({ targetHealth = 120, ownHealth = 120, inventory = { standard: Infinity, heavy: 3, cluster: 2 } } = {}) {
  const shooter = createTank({ id: 'enemy', x: -40, height: 2.4, health: ownHealth });
  const target = createTank({ id: 'player', x: 20, height: 2.4, health: targetHealth });
  shooter.inventory = inventory;
  shooter.hand = Object.keys(inventory);
  return new AIController({
    shooter,
    target,
    terrain: { revision: 0, heightAt: () => 0 },
    combat: { estimateDamage: () => 0, hasLineOfSight: () => true },
    tanks: [shooter, target],
    difficulty: 0.7,
  });
}

describe('AIController valuation', () => {
  it('prefers the damage-efficient standard shell at healthy targets', () => {
    const ai = createStubAI();
    const best = ai.chooseAmmo([
      { ammoId: 'standard', score: 50, damage: 40 },
      { ammoId: 'heavy', score: 50, damage: 40 },
      { ammoId: 'cluster', score: 50, damage: 40 },
    ]);
    expect(best.ammoId).toBe('standard');
  });

  it('leans into heavy and cluster rounds for a nearly dead target', () => {
    const ai = createStubAI({ targetHealth: 30 });
    const heavy = ai.chooseAmmo([
      { ammoId: 'standard', score: 40, damage: 20 },
      { ammoId: 'heavy', score: 40, damage: 55 },
    ]);
    expect(heavy.ammoId).toBe('heavy');

    const cluster = ai.chooseAmmo([
      { ammoId: 'standard', score: 40, damage: 20 },
      { ammoId: 'cluster', score: 40, damage: 40 },
    ]);
    expect(cluster.ammoId).toBe('cluster');
  });

  it('ignores empty candidates', () => {
    const ai = createStubAI();
    expect(ai.chooseAmmo([null, undefined])).toBeNull();
  });

  it('prices every round through the catalog table instead of literals', () => {
    const ai = createStubAI();
    for (const id of AMMO_ORDER) {
      const entry = ai.ammoTable(id);
      expect(entry.role, id).toBeTypeOf('string');
      expect(entry.cost, id).toBeTypeOf('number');
      expect(entry.preferWhen, id).toBeTypeOf('string');
    }
  });

  it('holds scarce area rounds while the target is nearly finished', () => {
    const healthy = makeWorld({ targetHealth: 120 });
    const healthyIds = healthy.ai.usableAmmo(healthy.ai.describeSituation());
    expect(healthyIds).toContain('napalm');
    expect(healthyIds).toContain('builder');

    const finished = makeWorld({ targetHealth: 20 });
    const finishedIds = finished.ai.usableAmmo(finished.ai.describeSituation());
    expect(finishedIds).not.toContain('napalm');
    expect(finishedIds).not.toContain('builder');
    expect(finishedIds).toContain('heavy');
  });

  it('values the burrow round higher against a walled-in hull', () => {
    const hand = ['standard', 'groundhog'];
    const open = ranking(makeWorld({ hand }));
    const walled = ranking(makeWorld({ hand, ridge: 30, ridgeWidth: 3 }));
    const burrow = (rows) => rows.find((row) => row.id === 'groundhog');
    const bonus = (rows) => burrow(rows).adjusted - burrow(rows).score * 0.9;
    expect(bonus(walled)).toBeGreaterThan(bonus(open) + 3);
  });
});

describe('AIController situation reading', () => {
  it('reads a ridge between the duelists as a dug-in target', () => {
    const open = makeWorld();
    expect(open.ai.describeSituation().dugIn).toBe(false);
    const trench = makeWorld({ ridge: 11 });
    const situation = trench.ai.describeSituation();
    expect(situation.dugIn).toBe(true);
    expect(situation.ridgeHeight).toBeGreaterThan(1.4);
  });

  it('builds cover when trading fire is losing', () => {
    const even = ranking(makeWorld());
    const losing = ranking(makeWorld({ ownHealth: 24 }));
    const coverRounds = ['builder', 'magicwall', 'dirtslinger'];
    expect(coverRounds).toContain(losing[0].id);
    expect(even.findIndex((row) => coverRounds.includes(row.id))).toBeGreaterThan(3);
  });

  it('spends a finisher round on a nearly dead target', () => {
    const rows = ranking(makeWorld({ targetHealth: 30 }));
    expect(['heavy', 'cluster', 'shrapnel']).toContain(rows[0].id);
    expect(rows[0].damage).toBeGreaterThanOrEqual(30);
  });
});

describe('AIController budget', () => {
  it('never spends more than the frame budget in one call', () => {
    const { ai } = makeWorld();
    const start = performance.now();
    const plan = ai.planShot();
    const elapsed = performance.now() - start;
    expect(plan).toBeTruthy();
    expect(plan.ammoId).toBeTypeOf('string');
    // One grid row may overshoot the deadline, so the allowance is generous:
    // what matters is that a full eleven-round search cannot run in one frame.
    expect(elapsed).toBeLessThan(AI.planBudgetMs * 6);
    expect(plan.truncated).toBe(true);
  });

  it('finishes the search across frames and returns a sharper plan', () => {
    const { ai } = makeWorld();
    ai.planShot();
    let frames = 0;
    let plan = null;
    while (!ai.search.done && frames < 200) {
      plan = ai.resumePlanning() ?? plan;
      frames += 1;
    }
    expect(ai.search.done).toBe(true);
    expect(frames).toBeGreaterThan(1);
    expect(plan.truncated).toBe(false);
    expect(plan.ammoId).toBeTypeOf('string');
    expect(ai.resumePlanning()).toBeNull();
  });

  it('memoises identical simulations by round, angles, terrain and target', () => {
    const { ai, terrain } = makeWorld();
    ai.planShot();
    while (!ai.search.done) ai.resumePlanning();
    const first = ai.simulations;
    ai.planShot();
    while (!ai.search.done) ai.resumePlanning();
    const second = ai.simulations - first;
    expect(first).toBeGreaterThan(50);
    expect(second).toBeLessThan(first / 4);

    // A deformed terrain invalidates the memo: every shot is simulated again.
    terrain.carveCrater({ x: 0, z: 0 }, 3, 1);
    const before = ai.simulations;
    ai.planShot();
    while (!ai.search.done) ai.resumePlanning();
    expect(ai.simulations - before).toBeGreaterThan(second);
  });

  it('returns a safe fallback when no ammunition candidate exists', () => {
    const ai = createStubAI({ inventory: { standard: 0, heavy: 0, cluster: 0 } });
    const plan = ai.planShot();
    expect(plan.fallback).toBe(true);
    expect(plan.ammoId).toBe('standard');
    expect(plan.elevation).toBe(52);
    expect(plan.power).toBe(70);
  });
});

describe('AIController determinism', () => {
  it('prices the same shot identically in identical battles', () => {
    const first = makeWorld();
    const second = makeWorld();
    const a = first.ai.evaluateAmmo('standard', true);
    const b = second.ai.evaluateAmmo('standard', true);
    expect(a.score).toBe(b.score);
    expect(a.damage).toBe(b.damage);
    expect(a.elevation).toBe(b.elevation);
    expect(a.power).toBe(b.power);
    // The cached second run of the same battle agrees with the fresh one too.
    const c = first.ai.evaluateAmmo('standard', true);
    expect(c.score).toBe(a.score);
  });
});

describe('AIController adaptation', () => {
  it('tracks misses and relieves aim after a streak', () => {
    const ai = createStubAI();
    ai.notifyResult({ totalDamage: 0 });
    ai.notifyResult({ totalDamage: 0 });
    expect(ai.missStreak).toBe(2);
    ai.notifyResult({ totalDamage: 12 });
    expect(ai.missStreak).toBe(0);
    ai.reset();
    expect(ai.missStreak).toBe(0);
    expect(ai.lastPlan).toBeNull();
    expect(ai.cache.size).toBe(0);
  });

  it('plans a shot that actually damages the hull', () => {
    const world = makeWorld();
    world.ai.planShot();
    while (!world.ai.search.done) world.ai.resumePlanning();
    const plan = world.ai.lastPlan;
    expect(plan.expectedDamage).toBeGreaterThan(20);
    expect(plan.direct).toBe(true);
    expect(plan.predictedImpact).toBeTruthy();
  });
});