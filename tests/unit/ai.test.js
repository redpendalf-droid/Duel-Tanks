import { describe, expect, it } from 'vitest';
import { AIController } from '../../src/gameplay/AIController.js';

function createTarget({ health = 120, ratio = health / 120 } = {}) {
  return {
    health,
    alive: health > 0,
    getHealthRatio: () => ratio,
  };
}

function createShooter(inventory = { standard: Infinity, heavy: 3, cluster: 2 }) {
  return {
    inventory,
    canUseAmmo(id) {
      return this.inventory[id] > 0;
    },
    aim: { elevation: 52, azimuth: 0 },
    setAim: () => {},
    snapAim: () => {},
  };
}

function createAI(target = createTarget(), shooter = createShooter()) {
  return new AIController({
    shooter,
    target,
    terrain: { heightAt: () => 0 },
    combat: { estimateDamage: () => 0 },
    tanks: [],
    difficulty: 0.7,
  });
}

describe('AIController ammo choice', () => {
  it('prefers the damage-efficient standard shell at healthy targets', () => {
    const ai = createAI();
    const best = ai.chooseAmmo([
      { ammoId: 'standard', score: 50, damage: 40 },
      { ammoId: 'heavy', score: 50, damage: 40 },
      { ammoId: 'cluster', score: 50, damage: 40 },
    ]);
    expect(best.ammoId).toBe('standard');
  });

  it('leans into heavy and cluster rounds for a nearly dead target', () => {
    const target = createTarget({ health: 30, ratio: 0.25 });
    const ai = createAI(target);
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
    const ai = createAI();
    expect(ai.chooseAmmo([null, undefined])).toBeNull();
  });
});

describe('AIController adaptation', () => {
  it('tracks misses and relieves aim after a streak', () => {
    const ai = createAI();
    ai.notifyResult({ totalDamage: 0 });
    ai.notifyResult({ totalDamage: 0 });
    expect(ai.missStreak).toBe(2);
    ai.notifyResult({ totalDamage: 12 });
    expect(ai.missStreak).toBe(0);
    ai.reset();
    expect(ai.missStreak).toBe(0);
    expect(ai.lastPlan).toBeNull();
  });

  it('returns a safe fallback when no ammunition candidate exists', () => {
    const shooter = createShooter({ standard: 0, heavy: 0, cluster: 0 });
    const ai = createAI(createTarget(), shooter);
    const plan = ai.planShot();
    expect(plan.fallback).toBe(true);
    expect(plan.ammoId).toBe('standard');
    expect(plan.elevation).toBe(52);
    expect(plan.power).toBe(70);
  });
});
