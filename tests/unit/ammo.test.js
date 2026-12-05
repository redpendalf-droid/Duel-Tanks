import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import { describe, expect, it } from 'vitest';
import { BALLISTICS, HAND } from '../../src/core/GameConfig.js';
import { mulberry32 } from '../../src/core/MathUtils.js';
import {
  AMMO,
  AMMO_LIST,
  AMMO_ORDER,
  HAND_POOL,
  createAmmoInventory,
  dealHand,
  getAmmo,
  handHasRounds,
  powerToSpeed,
} from '../../src/gameplay/AmmoCatalog.js';

const SHELL_FIELDS = [
  'id',
  'delivery',
  'flight',
  'trigger',
  'payload',
  'name',
  'code',
  'description',
  'craterRadius',
  'craterDepth',
  'speedFactor',
  'gravityScale',
  'uiColor',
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
      expect(['projectile', 'barrage', 'self', 'hitscan']).toContain(ammo.delivery);
      if (ammo.delivery === 'self') {
        expect(payloadOf(ammo, 'jump').powerScale).toBeGreaterThan(0);
        expect(ammo.stats.damage).toBe(0);
        expect(ammo.uses).toBeGreaterThan(0);
        continue;
      }
      expect(['ballistic', 'straight', 'skip', 'terrain-follow', 'tunnel', 'guided']).toContain(ammo.flight);
      if (ammo.flight === 'skip') expect(ammo.bounce.count).toBeGreaterThan(0);
      if (ammo.flight === 'terrain-follow') expect(ammo.roll.distance).toBeGreaterThan(0);
      if (ammo.flight === 'tunnel') expect(ammo.dig.depth).toBeGreaterThan(0);
      expect(['impact', 'apex', 'under-target', 'over-target', 'proximity']).toContain(ammo.trigger);
      const { damage = 0, radius = 0 } = payloadOf(ammo, 'explosion') ?? {};
      expect(damage).toBeGreaterThanOrEqual(0);
      expect(radius).toBeGreaterThanOrEqual(0);
      expect(ammo.craterRadius).toBeGreaterThanOrEqual(0);
      expect(ammo.stats.damage > 0).toBe(damage > 0);
      expect(ammo.score.weight).toBeGreaterThanOrEqual(0);
      expect(ammo.uses).toBeGreaterThan(0);
    }
  });

  it('freezes the weapon specification and its payload', () => {
    for (const ammo of AMMO_LIST) {
      expect(ammo.terrain.mode).toBeDefined();
      expect(Object.isFrozen(ammo)).toBe(true);
      expect(Object.isFrozen(ammo.presentation)).toBe(true);
      expect(Object.isFrozen(ammo.payload)).toBe(true);
      expect(ammo.payload.every(Object.isFrozen)).toBe(true);
    }
    expect(payloadOf(AMMO.napalm, 'hazard')).toBeDefined();
    expect(payloadOf(AMMO.jumpjets, 'jump')).toBeDefined();
  });

  it('carries presentation tuning instead of kind checks', () => {
    for (const id of AMMO_ORDER) {
      const { trail } = AMMO[id].presentation;
      expect(trail, `${id}.trail`).toBeTruthy();
      expect(trail.sampleThreshold).toBeGreaterThan(0);
      expect(trail.smokeEvery).toBeGreaterThanOrEqual(0);
      expect(trail.flashScale).toBeGreaterThan(0);
      expect(trail.shakeScale).toBeGreaterThan(0);
    }
    expect(AMMO.heavy.presentation.trail.sampleThreshold).toBeGreaterThan(AMMO.standard.presentation.trail.sampleThreshold);
    expect(AMMO.heavy.presentation.trail.flashScale).toBeGreaterThan(AMMO.standard.presentation.trail.flashScale);
    expect(AMMO.cluster.trigger).toBe('apex');
    expect(payloadOf(AMMO.cluster, 'submunitions').stages[0].count).toBe(5);
  });

  it('creates independent inventories that cover the whole order', () => {
    const first = createAmmoInventory();
    const second = createAmmoInventory();
    for (const id of AMMO_ORDER) {
      expect(first[id]).toBe(AMMO[id].uses);
    }
    first.heavy = 1;
    expect(second.heavy).toBe(AMMO.heavy.uses);
    expect(createAmmoInventory(['heavy'])).toEqual({ heavy: AMMO.heavy.uses });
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
describe('weapon hand', () => {
  it('deals the configured number of distinct slots from the pool', () => {
    const hand = dealHand(mulberry32(HAND.testSeed));
    expect(hand.ids.length).toBeGreaterThanOrEqual(2);
    expect(hand.ids.length).toBeLessThanOrEqual(HAND.size + 1);
    expect(new Set(hand.ids).size).toBe(hand.ids.length);
    for (const id of hand.ids) {
      expect(HAND_POOL).toContain(id);
      expect(hand.inventory[id]).toBe(AMMO[id].uses);
    }
    // A crew must always keep one shell it cannot run out of.
    expect(hand.ids.some((id) => hand.inventory[id] === Infinity)).toBe(true);
  });

  it('is deterministic for a seeded stream and varies across seeds', () => {
    const first = dealHand(mulberry32(1337));
    const second = dealHand(mulberry32(1337));
    expect(second.ids).toEqual(first.ids);
    expect(second.inventory).toEqual(first.inventory);

    const hands = new Set();
    for (let seed = 0; seed < 24; seed += 1) hands.add(dealHand(mulberry32(seed)).ids.join(','));
    expect(hands.size).toBeGreaterThan(1);
  });

  it('keeps drawing new hands from a single stream', () => {
    const rng = mulberry32(HAND.testSeed);
    const hands = [dealHand(rng), dealHand(rng), dealHand(rng)];
    for (const hand of hands) expect(hand.ids.length).toBeGreaterThan(0);
    expect(new Set(hands.map((hand) => hand.ids.join(','))).size).toBeGreaterThan(1);
  });

  it('never deals more slots than the pool can offer', () => {
    const hand = dealHand(mulberry32(7), { size: 4, pool: ['heavy', 'cluster'] });
    expect([...hand.ids].sort()).toEqual(['cluster', 'heavy', 'standard']);
    expect(hand.inventory.standard).toBe(Infinity);
  });

  it('reports an empty hand so the arsenal can redeal', () => {
    const hand = dealHand(mulberry32(HAND.testSeed));
    const spent = Object.fromEntries(Object.keys(hand.inventory).map((id) => [id, 0]));
    expect(handHasRounds(hand.inventory)).toBe(true);
    expect(handHasRounds(spent)).toBe(false);
    expect(handHasRounds({})).toBe(false);
    expect(handHasRounds(undefined)).toBe(false);
  });
});