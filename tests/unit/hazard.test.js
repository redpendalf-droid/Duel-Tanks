import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { getAmmo } from '../../src/gameplay/AmmoCatalog.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { HazardSystem } from '../../src/gameplay/HazardSystem.js';
import { createHeightfield, createTank } from './helpers.js';

const noop = () => {};

function createHarness({ hazardTurns = null } = {}) {
  const scene = new THREE.Scene();
  const terrain = createHeightfield({ ground: 0, ridge: 0 });
  const events = [];
  const effects = {
    explosion: noop,
    smoke: noop,
    trail: noop,
    airburst: noop,
    addLight: noop,
    flame: noop,
  };
  const bus = { emit: (type, payload) => events.push({ type, payload }) };
  const tanks = [
    createTank({ id: 'player', x: 0, z: 0, height: 2.4 }),
    createTank({ id: 'enemy', x: 40, z: 0, height: 2.4 }),
  ];
  const combat = new CombatSystem({ terrain, tanks, effects, scenery: null, bus });
  const hazards = new HazardSystem({ scene, terrain, tanks, combat, effects, bus });
  const ammo = getAmmo('napalm');
  const zone = hazards.spawn({
    position: { x: 0, y: 0, z: 0 },
    ammo: hazardTurns ? { ...ammo, payload: ammo.payload.map((entry) => entry.type === 'hazard' ? { ...entry, turns: hazardTurns } : entry) } : ammo,
    ownerTank: tanks[1],
  });
  return { scene, terrain, tanks, combat, hazards, ammo, zone, events };
}

describe('HazardSystem', () => {
  it('burns every hull inside the zone at the start of a turn', () => {
    const { tanks, hazards } = createHarness();
    const summary = hazards.tickTurn();
    expect(summary.totalDamage).toBeGreaterThan(0);
    expect(tanks[0].health).toBe(120 - summary.totalDamage);
    // The far hull is untouched: a zone is a place, not a global effect.
    expect(tanks[1].health).toBe(120);
  });

  it('is declaration-driven: the catalog decides life, bite and radius', () => {
    const { hazards, ammo, zone } = createHarness();
    expect(zone.radius).toBe(payloadOf(ammo, 'hazard').radius);
    expect(zone.damagePerTurn).toBe(payloadOf(ammo, 'hazard').damagePerTurn);
    expect(zone.turnsLeft).toBe(payloadOf(ammo, 'hazard').turns);
    expect(hazards.state()[0]).toMatchObject({
      ammo: 'napalm',
      turnsLeft: payloadOf(ammo, 'hazard').turns,
      damagePerTurn: payloadOf(ammo, 'hazard').damagePerTurn,
      radius: payloadOf(ammo, 'hazard').radius,
    });
  });

  it('bites once per turn and then expires, leaving no zone behind', () => {
    const { hazards, tanks } = createHarness({ hazardTurns: 3 });
    const bites = [];
    for (let turn = 0; turn < 4; turn += 1) {
      const summary = hazards.tickTurn();
      bites.push(summary.totalDamage);
      expect(summary.zones.length).toBe(turn < 3 ? 1 : 0);
    }
    expect(bites[0]).toBeGreaterThan(0);
    expect(bites[3]).toBe(0);
    expect(hazards.zones).toHaveLength(0);
    // Three ticks, the same bite each time.
    expect(bites[0]).toBe(bites[1]);
    expect(bites[1]).toBe(bites[2]);
    expect(tanks[0].health).toBe(120 - bites[0] * 3);
  });

  it('reports the zone lifecycle on the bus', () => {
    const { hazarper, ...rest } = {};
    const harness = createHarness({ hazardTurns: 2 });
    harness.hazards.tickTurn();
    harness.hazards.tickTurn();
    const types = harness.events.map((event) => event.type);
    expect(types).toContain('hazard:spawned');
    expect(types.filter((type) => type === 'hazard:tick')).toHaveLength(2);
    expect(types).toContain('hazard:expired');
  });

  it('forecasts the same bite it will deal, and nothing from far away', () => {
    const { hazards, tanks } = createHarness();
    const forecast = hazards.forecast(tanks[0]);
    const dealt = hazards.tickTurn().totalDamage;
    expect(forecast).toBe(dealt);
    expect(hazards.forecast(tanks[1])).toBe(0);
  });

  it('bites hardest at the centre and falls off to the rim', () => {
    const { hazards } = createHarness({ hazardTurns: 2 });
    const centre = hazards.forecast(createTank({ id: 'a', x: 0, z: 0 }));
    const edge = hazards.forecast(createTank({ id: 'b', x: 3.9, z: 0 }));
    const rim = hazards.forecast(createTank({ id: 'c', x: 5.2, z: 0 }));
    expect(centre).toBeGreaterThan(edge);
    expect(edge).toBeGreaterThanOrEqual(rim);
    expect(rim).toBeGreaterThan(0);
    expect(hazards.forecast(createTank({ id: 'd', x: 26, z: 0 }))).toBe(0);
  });

  it('finds zones near a landing spot, padding included', () => {
    const { hazards } = createHarness();
    expect(hazards.zonesNear({ x: 0, z: 0 })).toHaveLength(1);
    expect(hazards.zonesNear({ x: 20, z: 0 })).toHaveLength(0);
    expect(hazards.zonesNear({ x: 20, z: 0 }, 20)).toHaveLength(1);
  });

  it('kills a hull through the same hit funnel as a shell', () => {
    const { hazards, tanks } = createHarness({ hazardTurns: 5 });
    tanks[0].health = 4;
    const summary = hazards.tickTurn();
    expect(tanks[0].alive).toBe(false);
    expect(summary.destroyed).toContain(tanks[0]);
  });

  it('leaves the field clean on clear', () => {
    const { hazards } = createHarness();
    hazards.clear();
    expect(hazards.zones).toHaveLength(0);
    expect(hazards.state()).toEqual([]);
    expect(hazards.tickTurn().totalDamage).toBe(0);
  });

  it('ignores weapons without a hazard block', () => {
    const { hazards, scene } = createHarness();
    const before = hazards.zones.length;
    const plain = hazards.spawn({ position: { x: 12, z: 0 }, ammo: getAmmo('standard') });
    expect(plain).toBeNull();
    expect(hazards.zones.length).toBe(before);
    expect(scene.children.length).toBeGreaterThan(0);
  });
});