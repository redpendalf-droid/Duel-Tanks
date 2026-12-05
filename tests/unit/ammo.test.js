import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import { describe, expect, it } from 'vitest';
import { BALLISTICS, DUEL_LOADOUT, HAND, SHOP } from '../../src/core/GameConfig.js';
import { mulberry32 } from '../../src/core/MathUtils.js';
import {
  AMMO,
  AMMO_LIST,
  AMMO_ORDER,
  HAND_POOL,
  createAmmoInventory,
  createDraft,
  dealDuelHand,
  getAmmo,
  handWithRounds,
  pickDraftRound,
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
describe('weapon loadouts', () => {
  it('deals distinct duel weapons with finite reserves', () => {
    const hand = dealDuelHand(mulberry32(HAND.testSeed));
    expect(hand.ids).toHaveLength(DUEL_LOADOUT.size);
    expect(new Set(hand.ids).size).toBe(hand.ids.length);
    expect(hand.ids).toContain('standard');
    for (const id of hand.ids) {
      expect(HAND_POOL).toContain(id);
      expect(hand.inventory[id]).toBeGreaterThanOrEqual(DUEL_LOADOUT.minRounds);
      expect(hand.inventory[id]).toBeLessThanOrEqual(DUEL_LOADOUT.maxRounds);
    }
  });

  it('draws unique classic candidates deterministically and varies across seeds', () => {
    const first = createDraft(mulberry32(1337));
    expect(first.candidates).toHaveLength(SHOP.candidates);
    expect(new Set(first.candidates).size).toBe(SHOP.candidates);
    expect(createDraft(mulberry32(1337))).toEqual(first);
    expect(createDraft(mulberry32(42)).candidates).not.toEqual(first.candidates);
  });

  it('alternates picks, assigning every candidate once and rejecting invalid picks', () => {
    const draft = createDraft(mulberry32(HAND.testSeed));
    expect(pickDraftRound(draft, 'invalid')).toBe(false);
    for (let round = 0; round < SHOP.picksPerSide; round += 1) {
      const id = draft.candidates.find((candidate) => !draft.player.includes(candidate) && !draft.enemy.includes(candidate));
      expect(pickDraftRound(draft, id)).toBe(true);
      expect(draft.player[round]).toBe(id);
      expect(draft.player).toHaveLength(draft.enemy.length);
      expect(pickDraftRound(draft, id)).toBe(false);
      expect(pickDraftRound(draft, draft.enemy[round])).toBe(false);
    }
    expect(draft.player).toHaveLength(SHOP.picksPerSide);
    expect(new Set([...draft.player, ...draft.enemy])).toEqual(new Set(draft.candidates));
    const hand = handWithRounds(draft.player, 1);
    expect(Object.keys(hand.inventory)).toEqual(draft.player);
    expect(Object.values(hand.inventory)).toEqual(Array(SHOP.picksPerSide).fill(1));
  });
});