import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { COMBAT, WORLD } from '../../src/core/GameConfig.js';
import { scoreHit } from '../../src/gameplay/BattleRules.js';
import { getAmmo } from '../../src/gameplay/AmmoCatalog.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { computeDownhillFootprint, HazardSystem } from '../../src/gameplay/HazardSystem.js';
import { Effects } from '../../src/world/Effects.js';
import { createHeightfield, createTank, installCanvasStub } from './helpers.js';

const noop = () => {};

function createHarness({ hazardTurns = null, spread = null, terrain = createHeightfield({ ground: 0, ridge: 0 }) } = {}) {
  const scene = new THREE.Scene();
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
    ammo: {
      ...ammo,
      payload: ammo.payload.map((entry) => entry.type === 'hazard'
        ? { ...entry, turns: hazardTurns ?? entry.turns, spread }
        : entry),
    },
    ownerTank: tanks[1],
  });
  return { scene, terrain, tanks, combat, hazards, ammo, zone, events };
}

describe('HazardSystem', () => {
  it('burns every hull inside the zone at the start of a turn', () => {
    const { tanks, hazards } = createHarness();
    const summary = hazards.tickTurn();
    expect(summary.totalDamage).toBeGreaterThan(0);
    expect(tanks[0].health).toBe(COMBAT.maxHealth - summary.totalDamage);
    // The far hull is untouched: a zone is a place, not a global effect.
    expect(tanks[1].health).toBe(COMBAT.maxHealth);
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
    expect(tanks[0].health).toBe(COMBAT.maxHealth - bites[0] * 3);
  });

  it('reports the zone lifecycle on the bus', () => {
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

const spread = { step: 1, downhillReach: 4, maxRise: 0.3 };

function basin() {
  const terrain = createHeightfield({ ground: 0, ridge: 0 });
  terrain.heightAt = (x) => Math.max(0, 4 - x * 0.6);
  return terrain;
}

describe('downhill hazard spread', () => {
  it('reaches a low point beyond the ordinary radius and stops at a wall', () => {
    const terrain = basin();
    const position = { x: 0, y: 20, z: 0 };
    const open = computeDownhillFootprint(terrain, position, 5.4, spread);
    expect(open.origin.y).toBeCloseTo(4.12);
    expect(open.occupied.has('8,0')).toBe(true);
    expect(open.occupied.has('-2,0')).toBe(false);
    expect(computeDownhillFootprint(terrain, position, 5.4, spread)).toEqual(open);

    terrain.firstWallHit = (a, b) => (a.x < 3.5 && b.x > 3.5 ? 0.5 : null);
    const screened = computeDownhillFootprint(terrain, position, 5.4, spread);
    expect(screened.cells.every(({ x }) => x <= 3)).toBe(true);
    const edge = computeDownhillFootprint(terrain, { x: WORLD.maxX, z: WORLD.maxZ }, 5.4, spread);
    expect(edge.cells.every(({ x, z }) => x <= WORLD.maxX && z <= WORLD.maxZ)).toBe(true);
  });

  it('shares the footprint between forecast and damage while preserving burn scoring', () => {
    const terrain = basin();
    const { hazards, combat, tanks, zone } = createHarness({ terrain, spread });
    const [target, owner] = tanks;
    target.x = 8;
    target.baseY = terrain.heightAt(target.x, 0);
    owner.x = 2;
    owner.baseY = terrain.heightAt(owner.x, 0);
    combat.preserveArmour = true;
    expect(hazards.zonesNear(target)).toEqual([zone]);
    expect(hazards.zonesNear({ x: -2, z: 0 })).toHaveLength(0);
    expect(hazards.zonesNear({ x: 10, z: 0 }, 1)).toEqual([zone]);
    const expected = hazards.forecast(target);
    expect(expected).toBeGreaterThan(0);

    target.inTunnel = true;
    expect(hazards.forecast(target)).toBe(0);
    target.inTunnel = false;
    target.isAirborne = true;
    expect(hazards.forecast(target)).toBe(0);
    target.isAirborne = false;

    const { hits } = hazards.tickTurn();
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ tank: target, owner, amount: expected });
    expect(scoreHit(hits[0], hits[0].ammo)).toBeGreaterThan(0);
    expect(scoreHit(hits[1], hits[1].ammo)).toBeLessThan(0);
    expect(tanks.map((tank) => tank.health)).toEqual([COMBAT.maxHealth, COMBAT.maxHealth]);
  });

  it('drapes the same cells over terrain revisions and releases the overlay on expiry', () => {
    const terrain = basin();
    const { hazards, zone } = createHarness({ terrain, spread, hazardTurns: 1 });
    const { geometry, material } = zone.mesh.userData.surface;
    const position = geometry.getAttribute('position');
    const before = position.getY(0);
    const oldHeight = terrain.heightAt;
    terrain.heightAt = (x, z) => oldHeight(x, z) - 0.6;
    terrain.revision += 1;
    hazards.update(0.13);
    expect(position.getY(0)).toBeCloseTo(before - 0.6);
    const disposed = [];
    geometry.addEventListener('dispose', () => disposed.push(geometry));
    material.addEventListener('dispose', () => disposed.push(material));
    hazards.tickTurn();
    expect(disposed).toEqual([geometry, material]);
    expect(hazards.group.children).toHaveLength(0);
  });
});

it('emits pooled bouncing hail at the supplied ground spots', () => {
  const restoreCanvas = installCanvasStub();
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  let effects;
  try {
    effects = new Effects(new THREE.Scene(), basin());
    effects.hailBurst({ position: { x: 0, y: 9, z: 0 }, spots: [{ x: 6, y: 5, z: 1 }] });
    const hail = effects.sparks.particles.filter((particle) => particle.active);
    expect(hail).toHaveLength(180);
    expect(hail.every(({ bounce, collide }) => collide && bounce > 0)).toBe(true);
    expect(hail.every(({ position }) => Math.hypot(position.x - 6, position.z - 1) < 0.71)).toBe(true);
    expect(hail.every(({ position }) => position.y > effects.terrain.heightAt(position.x, position.z))).toBe(true);
  } finally {
    effects?.dispose();
    vi.unstubAllGlobals();
    restoreCanvas();
  }
});