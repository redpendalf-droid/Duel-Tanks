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

const SHELL_FIELDS = [
  'id',
  'kind',
  'behavior',
  'fuse',
  'name',
  'code',
  'description',
  'damage',
  'blastRadius',
  'craterRadius',
  'craterDepth',
  'speedFactor',
  'gravityScale',
  'projectileScale',
  'trailColor',
  'shellColor',
  'uiColor',
  'audioProfile',
];

describe('ammo catalog', () => {
  it('describes every ordered shell with the full behaviour contract', () => {
    expect(AMMO_ORDER.length).toBeGreaterThanOrEqual(3);
    expect(AMMO_LIST).toHaveLength(AMMO_ORDER.length);
    for (const id of AMMO_ORDER) {
      const ammo = AMMO[id];
      expect(ammo, `missing shell ${id}`).toBeTruthy();
      expect(ammo.id).toBe(id);
      for (const field of SHELL_FIELDS) {
        expect(ammo[field], `${id}.${field}`).toBeDefined();
      }
      // Behaviour is data: no gameplay code may branch on `id` or `kind`.
      expect(ammo.kind).toBe(ammo.behavior === 'ballistic' ? id : ammo.kind);
      expect(['ballistic', 'staged']).toContain(ammo.behavior);
      expect(['impact', 'apex']).toContain(ammo.fuse);
      expect(ammo.damage).toBeGreaterThan(0);
      expect(ammo.blastRadius).toBeGreaterThan(0);
      expect(ammo.craterRadius).toBeGreaterThan(0);
      expect(ammo.stats.damage).toBeGreaterThan(0);
      expect(ammo.scoreWeight).toBeGreaterThan(0);
      expect(ammo.ammoLimit === Infinity || ammo.ammoLimit > 0).toBe(true);
    }
  });

  it('carries presentation tuning instead of kind checks', () => {
    for (const id of AMMO_ORDER) {
      const { trail } = AMMO[id];
      expect(trail, `${id}.trail`).toBeTruthy();
      expect(trail.sampleThreshold).toBeGreaterThan(0);
      expect(trail.smokeEvery).toBeGreaterThanOrEqual(0);
      expect(trail.flashScale).toBeGreaterThan(0);
      expect(trail.shakeScale).toBeGreaterThan(0);
    }
    expect(AMMO.heavy.trail.sampleThreshold).toBeGreaterThan(AMMO.standard.trail.sampleThreshold);
    expect(AMMO.heavy.trail.flashScale).toBeGreaterThan(AMMO.standard.trail.flashScale);
    expect(AMMO.cluster.fuse).toBe('apex');
    expect(AMMO.cluster.bombletCount).toBe(5);
  });

  it('creates independent inventories that cover the whole order', () => {
    const first = createAmmoInventory();
    const second = createAmmoInventory();
    for (const id of AMMO_ORDER) {
      expect(first[id]).toBe(AMMO[id].ammoLimit);
    }
    first.heavy = 1;
    expect(second.heavy).toBe(AMMO.heavy.ammoLimit);
    expect(createAmmoInventory(['heavy'])).toEqual({ heavy: AMMO.heavy.ammoLimit });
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