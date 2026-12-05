import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BALLISTICS } from '../../src/core/GameConfig.js';
import { AMMO_ORDER, getAmmo, powerToSpeed } from '../../src/gameplay/AmmoCatalog.js';
import { directionFromAngles, simulateShot } from '../../src/gameplay/Ballistics.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { ProjectileSystem } from '../../src/world/ProjectileSystem.js';
import { createHeightfield, createTank, installCanvasStub } from './helpers.js';

const noop = () => {};
let restoreCanvas = () => {};

beforeAll(() => {
  // The live shell paints its glow on a canvas: node needs a stand-in.
  restoreCanvas = installCanvasStub();
});

afterAll(() => {
  restoreCanvas();
});

function makeWorld({ ridge = 0, ridgeWidth = 12 } = {}) {
  const scene = new THREE.Scene();
  const terrain = createHeightfield({ ground: 0, ridge, ridgeWidth });
  const shooter = createTank({ id: 'player', x: -46, z: 0, height: 2.4 });
  const target = createTank({ id: 'enemy', x: 16, z: 0, height: 2.4 });
  const tanks = [shooter, target];
  const effects = {
    explosion: noop,
    smoke: noop,
    trail: noop,
    airburst: noop,
    addLight: noop,
    flame: noop,
    muzzleFlash: noop,
    addDecal: noop,
  };
  const combat = new CombatSystem({ terrain, tanks, effects, scenery: null, bus: { emit: noop } });
  const projectiles = new ProjectileSystem({ scene, terrain, tanks, effects, combat });
  return { scene, terrain, shooter, target, tanks, effects, combat, projectiles };
}

const ELEVATIONS = [20, 30, 40, 50, 60];

function makeShot(world, ammo, elevation, power) {
  return {
    position: {
      x: world.shooter.x,
      y: world.shooter.getMuzzleState().origin.y,
      z: world.shooter.z,
    },
    direction: directionFromAngles(elevation, 0, 1),
    speed: powerToSpeed(power, ammo, BALLISTICS),
    ammo,
  };
}

function previewShot(world, shot, ammo, { collect = false } = {}) {
  return simulateShot({
    shot,
    context: { terrain: world.terrain, tanks: world.tanks },
    ignoreTankId: world.shooter.id,
    collect,
    sampleEvery: 1,
    targetPoint: world.target.getDamageCenter(),
  });
}

/**
 * A firing table dense enough to actually bracket a hull 62 m away: a coarse
 * power grid can step straight over it. Candidates that leave the arena are
 * ignored, the rest are ranked the way the HUD would: a direct hit first, then
 * the nastiest splash.
 */
function bestShot(world, ammo) {
  let best = null;
  for (const elevation of ELEVATIONS) {
    for (let power = BALLISTICS.minPower + 4; power <= BALLISTICS.maxPower; power += 5) {
      const shot = makeShot(world, ammo, elevation, power);
      const preview = previewShot(world, shot, ammo);
      if (preview.impacts.length === 0) continue;
      const direct = preview.impacts.some(
        (impact) => impact.type === 'tank' && impact.tankId === world.target.id,
      );
      const weight =
        (direct ? 10000 : 0) +
        world.combat.estimateVolleyDamage({ impacts: preview.impacts, ammo, targetTank: world.target });
      if (!best || weight > best.weight) {
        best = { shot, preview, elevation, power, direct, weight };
      }
    }
  }
  if (!best) throw new Error('no firing solution reached the hull in this world');
  return best;
}

/** Runs the real live projectile to completion on the same shot. */
function runLive(world, shot, ammo) {
  const impacts = [];
  const volley = world.projectiles.launch({
    shot,
    ammo,
    ownerTank: world.shooter,
    targetPoint: world.target.getDamageCenter(),
    onImpact: (impact) => impacts.push(impact),
  });
  let frames = 0;
  while (!volley.done && frames < 1200) {
    world.projectiles.update(1 / 60);
    frames += 1;
  }
  return {
    volley,
    impacts,
    frames,
    damage: impacts.reduce((sum, impact) => sum + (impact.summary?.totalDamage ?? 0), 0),
  };
}

/** Fragments land in finishing order live, but in launch order in the preview. */
function describeImpacts(impacts) {
  return impacts
    .map((impact) => ({
      type: impact.type,
      tankId: impact.tankId ?? null,
      stage: impact.stage ?? 0,
      dud: impact.dud === true,
      x: impact.point.x,
      y: impact.point.y,
      z: impact.point.z,
    }))
    .sort((a, b) =>
      `${a.stage}|${a.type}|${a.tankId}|${a.x.toFixed(6)}|${a.y.toFixed(6)}|${a.z.toFixed(6)}`.localeCompare(
        `${b.stage}|${b.type}|${b.tankId}|${b.x.toFixed(6)}|${b.y.toFixed(6)}|${b.z.toFixed(6)}`,
      ),
    );
}

describe('preview and live projectile parity', () => {
  it('lands the live shell exactly where the preview promised, for every weapon', () => {
    for (const id of AMMO_ORDER) {
      const ammo = getAmmo(id);
      const world = makeWorld();
      const aim = bestShot(world, ammo);
      const preview = previewShot(world, aim.shot, ammo, { collect: true });
      const live = runLive(world, aim.shot, ammo);

      expect(live.volley.done, `${id} finished`).toBe(true);
      expect(live.impacts.length, `${id} impacts`).toBeGreaterThan(0);
      expect(describeImpacts(live.impacts), `${id} at ${aim.elevation}/${aim.power}`).toEqual(
        describeImpacts(preview.impacts),
      );
    }
  });

  it('deals exactly the damage the preview promised', () => {
    for (const id of AMMO_ORDER) {
      const ammo = getAmmo(id);
      const world = makeWorld();
      const aim = bestShot(world, ammo);
      const forecast = world.combat.estimateVolleyDamage({
        impacts: aim.preview.impacts,
        ammo,
        targetTank: world.target,
      });
      const live = runLive(world, aim.shot, ammo);
      expect(forecast > 0, `${id} forecast`).toBe(ammo.damage > 0);
      expect(live.damage, `${id} damage`).toBe(forecast);
    }
  });

  it('keeps the halves of a split tree together: same fragments, same count', () => {
    for (const id of ['cluster', 'shrapnel']) {
      const ammo = getAmmo(id);
      const world = makeWorld();
      const aim = bestShot(world, ammo);
      const preview = previewShot(world, aim.shot, ammo, { collect: true });
      const live = runLive(world, aim.shot, ammo);
      const stageOf = (impacts) => impacts.map((impact) => impact.stage ?? 0).sort((a, b) => a - b);
      expect(stageOf(live.impacts), `${id} stages`).toEqual(stageOf(preview.impacts));
      // The shell burst in the air, so every impact belongs to a fragment -
      // the shell itself never reached the ground.
      expect(preview.splitPoint, `${id} split`).not.toBeNull();
      expect(Math.min(...stageOf(live.impacts)), `${id} first generation`).toBeGreaterThan(0);
      expect(preview.impacts.every((impact) => impact.dud !== true), `${id} no dud`).toBe(true);
    }
  });

  it('stays inside the arena even when a shell bounces, rolls or digs', () => {
    for (const id of ['ricochet', 'roller', 'digger']) {
      const ammo = getAmmo(id);
      const world = makeWorld({ ridge: 10, ridgeWidth: 6 });
      const aim = bestShot(world, ammo);
      const live = runLive(world, aim.shot, ammo);
      expect(live.impacts.length, id).toBeGreaterThan(0);
      for (const impact of live.impacts) {
        expect(Number.isFinite(impact.point.x), id).toBe(true);
        expect(Number.isFinite(impact.point.y), id).toBe(true);
        expect(Math.abs(impact.point.x), id).toBeLessThanOrEqual(80);
      }
    }
  });
});