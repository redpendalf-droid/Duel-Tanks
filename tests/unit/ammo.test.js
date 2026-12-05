import { describe, expect, it } from 'vitest';
import { BALLISTICS } from '../../src/core/GameConfig.js';
import {
  AMMO,
  AMMO_LIST,
  AMMO_ORDER,
  createAmmoInventory,
  getAmmo,
  powerToSpeed,
} from '../../src/gameplay/AmmoCatalog.js';

describe('ammo catalog', () => {
  it('exposes the three ordered shells with finite or unlimited limits', () => {
    expect(AMMO_ORDER).toEqual(['standard', 'heavy', 'cluster']);
    expect(AMMO_LIST).toHaveLength(3);
    expect(AMMO.standard.ammoLimit).toBe(Infinity);
    expect(AMMO.heavy.ammoLimit).toBe(3);
    expect(AMMO.cluster.ammoLimit).toBe(2);
    expect(AMMO.cluster.bombletCount).toBe(5);
  });

  it('creates independent inventories with the intended reserves', () => {
    const first = createAmmoInventory();
    const second = createAmmoInventory();
    expect(first).toEqual({ standard: Infinity, heavy: 3, cluster: 2 });
    first.heavy = 1;
    expect(second.heavy).toBe(3);
  });

  it('falls back to the standard shell for unknown ids', () => {
    expect(getAmmo('heavy')).toBe(AMMO.heavy);
    expect(getAmmo('missing')).toBe(AMMO.standard);
  });

  it('maps the full power range to the configured speed envelope', () => {
    const slowest = powerToSpeed(BALLISTICS.minPower, AMMO.standard, BALLISTICS);
    const fastest = powerToSpeed(BALLISTICS.maxPower, AMMO.standard, BALLISTICS);
    expect(slowest).toBeCloseTo(BALLISTICS.baseSpeed, 6);
    expect(fastest).toBeCloseTo(
      BALLISTICS.baseSpeed + (BALLISTICS.maxPower - BALLISTICS.minPower) * BALLISTICS.speedPerPower,
      6,
    );
    expect(powerToSpeed(BALLISTICS.maxPower, AMMO.heavy, BALLISTICS)).toBeLessThan(fastest);
    expect(powerToSpeed(BALLISTICS.maxPower, AMMO.cluster, BALLISTICS)).toBeLessThan(fastest);
  });

  it('clamps speed calculations outside the legal power range', () => {
    expect(powerToSpeed(-100, AMMO.standard, BALLISTICS)).toBe(
      powerToSpeed(BALLISTICS.minPower, AMMO.standard, BALLISTICS),
    );
    expect(powerToSpeed(999, AMMO.standard, BALLISTICS)).toBe(
      powerToSpeed(BALLISTICS.maxPower, AMMO.standard, BALLISTICS),
    );
  });
});
