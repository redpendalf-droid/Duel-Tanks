import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BALLISTICS, WIND } from '../../src/core/GameConfig.js';
import { AMMO_ORDER, getAmmo, powerToSpeed } from '../../src/gameplay/AmmoCatalog.js';
import {
  createProjectileState,
  createStageStates,
  directionFromAngles,
  simulateShot,
  stepProjectile,
} from '../../src/gameplay/Ballistics.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import { ProjectileSystem } from '../../src/world/ProjectileSystem.js';
import { createHeightfield, createTank, installCanvasStub } from './helpers.js';

const noop = () => {};
let restoreCanvas = () => {};

beforeAll(() => {
  restoreCanvas = installCanvasStub();
});

afterAll(() => {
  restoreCanvas();
});

/** Flat valley: any horizontal shift of the impact is wind and nothing else. */
function makeField() {
  const terrain = createHeightfield({ ground: 4, ridge: 0, ridgeWidth: 10 });
  const shooter = createTank({ id: 'player', x: -46, z: 0, baseY: 4 });
  const target = createTank({ id: 'enemy', x: 16, z: 0, baseY: 4 });
  const tanks = [shooter, target];
  return { terrain, shooter, target, tanks };
}

function makeShot(field, { wind = null, ammo = getAmmo('standard'), elevation = 24, power = 62 } = {}) {
  return {
    position: { x: field.shooter.x, y: field.shooter.getMuzzleState().origin.y + 4, z: 0 },
    direction: directionFromAngles(elevation, 0, 1),
    speed: powerToSpeed(power, ammo, BALLISTICS),
    power,
    gravity: 26,
    wind,
    ammo,
  };
}

function predict(field, shot) {
  return simulateShot({
    shot,
    context: { terrain: field.terrain, tanks: field.tanks },
    ignoreTankId: field.shooter.id,
    collect: true,
    sampleEvery: 1,
    targetPoint: field.target.getDamageCenter(),
  });
}

function makeLiveSystem(field) {
  const scene = new THREE.Scene();
  const effects = {
    trace: noop, explosion: noop, smoke: noop, trail: noop, airburst: noop,
    addLight: noop, flame: noop, muzzleFlash: noop, addDecal: noop, hailBurst: noop,
    earthBurst: noop, beam: noop,
  };
  const combat = new CombatSystem({
    terrain: field.terrain,
    tanks: field.tanks,
    effects,
    scenery: null,
    bus: { emit: noop },
  });
  return new ProjectileSystem({ scene, terrain: field.terrain, tanks: field.tanks, effects, combat });
}

function runLive(projectiles, field, shot, ammo) {
  const impacts = [];
  const volley = projectiles.launch({
    shot,
    ammo,
    ownerTank: field.shooter,
    targetPoint: field.target.getDamageCenter(),
    onImpact: (impact) => impacts.push(impact),
  });
  let frames = 0;
  while (!volley.done && frames < 1200) {
    projectiles.update(1 / 60);
    frames += 1;
  }
  return impacts;
}

const keyed = (impacts) => impacts
  .map(({ type, tankId, point }) => JSON.stringify([type, tankId ?? null, point.x, point.y, point.z]))
  .sort();

describe('wind as a board fact', () => {
  it('offers four arming levels with a calm default', () => {
    expect(WIND.order).toEqual(['none', 'low', 'medium', 'high']);
    expect(WIND.levels[WIND.defaultLevel].speed).toBe(0);
    for (let i = 1; i < WIND.order.length; i += 1) {
      expect(WIND.levels[WIND.order[i]].speed)
        .toBeGreaterThan(WIND.levels[WIND.order[i - 1]].speed);
    }
  });

  it('accelerates the shell sideways and leaves the vertical arc alone', () => {
    const wind = { x: 3, z: 0 };
    const calm = createProjectileState({ position: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 }, speed: 0 });
    const windy = createProjectileState({
      position: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      speed: 0,
      wind,
    });
    for (let i = 0; i < 120; i += 1) {
      stepProjectile(calm, 1 / 120);
      stepProjectile(windy, 1 / 120);
    }
    // One second of 3 u/s²: v = 3, s = 1.5 m.
    expect(windy.velocity.x).toBeCloseTo(3, 6);
    // Discrete steps add a half-step of drift: 1.5 m within a few centimetres.
    expect(windy.position.x).toBeCloseTo(1.5, 1);
    expect(windy.position.y).toBeCloseTo(calm.position.y, 9);
    expect(calm.velocity.x).toBe(0);
    expect(calm.position.x).toBe(0);
  });

  it('misses downwind of a calm shot, and by more the stronger the level is', () => {
    const field = makeField();
    const calm = predict(field, makeShot(field)).impacts[0];
    const drifts = [];
    for (const level of WIND.order.slice(1)) {
      const speed = WIND.levels[level].speed;
      const accel = speed * WIND.accelerationScale;
      const impact = predict(field, makeShot(field, { wind: { x: accel, z: 0 } })).impacts[0];
      expect(impact.point.y, level).toBeCloseTo(calm.point.y, 6);
      expect(impact.point.x, level).toBeGreaterThan(calm.point.x + 0.5);
      drifts.push(impact.point.x - calm.point.x);
    }
    for (let i = 1; i < drifts.length; i += 1) expect(drifts[i]).toBeGreaterThan(drifts[i - 1]);
  });

  it('is a pure function of the shot: the same wind predicts the same impact', () => {
    const field = makeField();
    const wind = { x: -2.2, z: 0.4 };
    const a = predict(field, makeShot(field, { wind })).impacts;
    const b = predict(field, makeShot(field, { wind })).impacts;
    expect(keyed(a)).toEqual(keyed(b));
    // The state owns a copy, so later edits of the source cannot bend a flight.
    const state = createProjectileState({
      position: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      speed: 10,
      wind,
    });
    wind.x = 40;
    expect(state.wind.x).toBeCloseTo(-2.2, 9);
  });

  it('hands the same wind to every fragment of a split shell', () => {
    const wind = { x: 1.6, z: -0.2 };
    const ammo = getAmmo('cluster');
    const stage = payloadOf(ammo, 'submunitions').stages[0];
    const state = createProjectileState({
      position: { x: -10, y: 20, z: 0 },
      direction: directionFromAngles(50, 0, 1),
      speed: 40,
      wind,
      ammo,
    });
    const children = createStageStates(state, stage, 0);
    expect(children.length).toBeGreaterThan(1);
    for (const child of children) {
      expect(child.wind).toEqual(wind);
      expect(child.wind).not.toBe(state.wind);
    }
  });

  it('keeps preview and live flight in agreement for every weapon', () => {
    const field = makeField();
    const projectiles = makeLiveSystem(field);
    const wind = { x: 1.9, z: 0.3 };
    for (const id of AMMO_ORDER) {
      const ammo = getAmmo(id);
      // A hitscan beam is drawn instantly and never flies through the air.
      if (ammo.delivery === 'hitscan') continue;
      const aimed = aimInside(field, ammo, wind);
      expect(aimed, `${id} reaches the ground inside the arena`).toBeTruthy();
      const live = runLive(projectiles, field, aimed.shot, ammo);
      expect(live.length, `${id} impacts`).toBeGreaterThan(0);
      expect(keyed(live), `${id} parity`).toEqual(keyed(aimed.preview.impacts));
    }
  });

  it('leaves an instant beam untouched: only flying shells feel the wind', () => {
    const field = makeField();
    const ammo = getAmmo('laser');
    const calm = predict(field, makeShot(field, { ammo, elevation: -4 })).impacts;
    const windy = predict(field, makeShot(field, { ammo, elevation: -4, wind: { x: 5, z: 0 } })).impacts;
    expect(calm.length).toBeGreaterThan(0);
    expect(keyed(windy)).toEqual(keyed(calm));
  });

/**
 * A weapon that rolls or skips can leave a perfectly flat arena, so each one is
 * given the first aim of a coarse ladder that actually lands in bounds. The
 * side wind makes the search miss the calm table, which is the point.
 */
function aimInside(field, ammo, wind) {
  for (const elevation of [45, 55, 65, 35, 25, 15, 0, -3]) {
    for (let power = 30; power <= 100; power += 5) {
      const shot = makeShot(field, { wind, ammo, elevation, power });
      const preview = predict(field, shot);
      if (preview.impacts.length > 0 && !preview.outOfBounds) return { shot, preview };
    }
  }
  return null;
}
});
