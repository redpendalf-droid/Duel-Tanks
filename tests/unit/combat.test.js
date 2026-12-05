import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { COMBAT } from '../../src/core/GameConfig.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { AMMO } from '../../src/gameplay/AmmoCatalog.js';
import { EventBus } from '../../src/core/EventBus.js';

function makeTank({ id = 'target', x = 0, z = 0, health = COMBAT.maxHealth } = {}) {
  return {
    id,
    x,
    z,
    health,
    maxHealth: COMBAT.maxHealth,
    alive: true,
    parts: { groups: ['hull', 'turret', 'gun'] },
    getDamageCenter() {
      return new THREE.Vector3(x, 1.5, z);
    },
    getHealthRatio() {
      return this.health / this.maxHealth;
    },
    damage(amount) {
      if (!this.alive) return 0;
      const applied = Math.min(this.health, Math.max(0, amount));
      this.health -= applied;
      if (this.health <= 0) {
        this.health = 0;
        this.alive = false;
      }
      return applied;
    },
  };
}

function makeTerrain({ ridge = false } = {}) {
  return {
    heightAt(x) {
      return ridge && Math.abs(x - 2) < 0.9 ? 6 : 0;
    },
    normalAt() {
      return new THREE.Vector3(0, 1, 0);
    },
    carveCrater: vi.fn(),
  };
}

function makeSystem({ terrain = makeTerrain(), tanks = [] } = {}) {
  const bus = new EventBus();
  const effects = { explosion: vi.fn() };
  const scenery = { onExplosion: vi.fn(() => 0) };
  const system = new CombatSystem({ terrain, tanks, effects, scenery, bus });
  return { system, bus, effects, scenery, terrain };
}

describe('CombatSystem damage model', () => {
  it('uses direct-hit multiplier and inverse falloff', () => {
    const { system } = makeSystem();
    expect(system.damageAtDistance(0, AMMO.standard, true)).toBe(45);
    expect(system.damageAtDistance(0, AMMO.standard, false)).toBe(36);
    expect(system.damageAtDistance(payloadOf(AMMO.standard, 'explosion').radius + 1, AMMO.standard, false)).toBe(0);
    expect(system.damageAtDistance(2.5, AMMO.standard, false)).toBeLessThan(36);
  });

  it('reduces splash damage when the ridge blocks line of sight', () => {
    const flat = makeSystem({ terrain: makeTerrain(), tanks: [makeTank({ x: 4 })] });
    const blocked = makeSystem({ terrain: makeTerrain({ ridge: true }), tanks: [makeTank({ x: 4 })] });
    const flatDamage = flat.system.estimateDamage({
      position: new THREE.Vector3(0, 1, 0),
      ammo: AMMO.standard,
      targetTank: flat.system.tanks[0],
    });
    const blockedDamage = blocked.system.estimateDamage({
      position: new THREE.Vector3(0, 1, 0),
      ammo: AMMO.standard,
      targetTank: blocked.system.tanks[0],
    });
    expect(flatDamage).toBeGreaterThan(0);
    expect(blockedDamage).toBeLessThan(flatDamage);
    expect(blockedDamage).toBe(Math.round(flatDamage * 0.62));
  });

  it('ignores dud impacts when forecasting a volley', () => {
    const tank = makeTank({ x: 0 });
    const { system } = makeSystem({ tanks: [tank] });
    const impact = { type: 'terrain', point: { x: 0, y: 1.5, z: 0 } };
    expect(system.estimateVolleyDamage({ impacts: [impact], ammo: AMMO.standard, targetTank: tank })).toBe(36);
    expect(
      system.estimateVolleyDamage({
        impacts: [{ ...impact, dud: true }, impact],
        ammo: AMMO.cluster,
        targetTank: tank,
      }),
    ).toBe(8);
  });
});

describe('CombatSystem explosion resolution', () => {
  it('carves terrain, damages a tank and emits one resolved event', () => {
    const tank = makeTank({ health: 100 });
    const { system, bus, effects, scenery, terrain } = makeSystem({ tanks: [tank] });
    const resolved = vi.fn();
    const damaged = vi.fn();
    bus.on('combat:resolved', resolved);
    bus.on('tank:damaged', damaged);

    const blast = { x: 0, y: 0, z: 0 };
    const expected = system.estimateDamage({
      position: new THREE.Vector3(blast.x, blast.y, blast.z),
      ammo: AMMO.standard,
      targetTank: tank,
    });
    const summary = system.resolveExplosion({
      position: blast,
      ammo: AMMO.standard,
      ownerTank: null,
      impactType: 'terrain',
    });

    expect(expected).toBeGreaterThan(0);
    expect(summary.totalDamage).toBe(expected);
    expect(tank.health).toBe(100 - expected);
    expect(tank.alive).toBe(true);
    expect(summary.crater).toBe(true);
    expect(terrain.carveCrater).toHaveBeenCalledWith(
      expect.anything(),
      AMMO.standard.craterRadius,
      AMMO.standard.craterDepth,
      expect.objectContaining({ heading: { x: 1, z: 0 } }),
    );
    expect(effects.explosion).toHaveBeenCalledTimes(1);
    expect(scenery.onExplosion).toHaveBeenCalledTimes(1);
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(damaged).toHaveBeenCalledTimes(1);
    expect(summary.hits[0].direct).toBe(false);
  });

  it('applies direct damage and detonates a destroyed tank', () => {
    const tank = makeTank({ health: 10 });
    const owner = makeTank({ id: 'owner', x: 60 });
    const { system, bus, effects } = makeSystem({ tanks: [tank, owner] });
    const destroyed = vi.fn();
    bus.on('tank:destroyed', destroyed);

    const summary = system.resolveExplosion({
      position: { x: 0, y: 1.5, z: 0 },
      ammo: AMMO.standard,
      ownerTank: owner,
      impactType: 'tank',
      directTankId: 'target',
    });

    expect(summary.totalDamage).toBe(10);
    expect(summary.destroyed).toEqual([tank]);
    expect(tank.alive).toBe(false);
    expect(destroyed).toHaveBeenCalledTimes(1);
    expect(effects.explosion).toHaveBeenCalledTimes(5);
  });

  it('does not damage tanks outside the blast radius', () => {
    const far = makeTank({ x: 20 });
    const { system } = makeSystem({ tanks: [far] });
    const summary = system.resolveExplosion({
      position: { x: 0, y: 0, z: 0 },
      ammo: AMMO.cluster,
      ownerTank: null,
      impactType: 'terrain',
    });
    expect(summary.totalDamage).toBe(0);
    expect(summary.hits).toHaveLength(0);
    expect(far.health).toBe(COMBAT.maxHealth);
  });
});
