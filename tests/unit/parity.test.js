import { defineWeapon, payloadOf } from '../../src/gameplay/WeaponSpec.js';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BALLISTICS } from '../../src/core/GameConfig.js';
import { AMMO_ORDER, getAmmo, powerToSpeed } from '../../src/gameplay/AmmoCatalog.js';
import { createProjectileState, directionFromAngles, segmentAabbEntry, simulateShot, stepHomingProjectile } from '../../src/gameplay/Ballistics.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { Terrain } from '../../src/world/Terrain.js';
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

function makeWorld({ ridge = 0, ridgeWidth = 12, realTerrain = false, targetX = 16 } = {}) {
  const scene = new THREE.Scene();
  const terrain = realTerrain ? new Terrain(scene) : createHeightfield({ ground: 0, ridge, ridgeWidth });
  const shooter = createTank({ id: 'player', x: -46, z: 0, height: 2.4 });
  const target = createTank({ id: 'enemy', x: targetX, z: 0, height: 2.4 });
  const tanks = [shooter, target];
  const traces = [];
  const effects = {
    trace: (trace) => traces.push(trace),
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
  return { terrain, shooter, target, tanks, combat, projectiles, traces };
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
    power,
    ammo,
  };
}

function previewShot(world, shot, { collect = false } = {}) {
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
  const elevations = ammo.aim?.minElevation < BALLISTICS.minElevation ? [-2, -1, 0, ...ELEVATIONS] : ELEVATIONS;
  for (const elevation of elevations) {
    for (let power = BALLISTICS.minPower + 4; power <= BALLISTICS.maxPower; power += 5) {
      const shot = makeShot(world, ammo, elevation, power);
      const preview = previewShot(world, shot);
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
function runLive(world, shot, ammo, onTick = () => {}, dt = 1 / 60) {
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
    world.projectiles.update(dt);
    onTick(volley);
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
      trace: impact.trace === true,
      beam: impact.beam ?? null,
      rolled: impact.rolled === true,
      underground: impact.underground === true,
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
      const preview = previewShot(world, aim.shot, { collect: true });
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
      expect(forecast > 0, `${id} forecast`).toBe((payloadOf(ammo, 'explosion')?.damage ?? 0) > 0);
      expect(live.damage, `${id} damage`).toBe(forecast);
    }
  });

  it('keeps the halves of a split tree together: same fragments, same count', () => {
    for (const id of ['cluster', 'shrapnel']) {
      const ammo = getAmmo(id);
      const world = makeWorld();
      const aim = bestShot(world, ammo);
      const preview = previewShot(world, aim.shot, { collect: true });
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
function testRound(overrides) {
  return defineWeapon({ ...getAmmo('standard'), id: 'fixture', ...overrides });
}

function aimAt({ x = -46, y = 2.4, elevation = 0, speed = 40, ammo }) {
  return { position: { x, y, z: 0 }, direction: directionFromAngles(elevation, 0), speed, ammo };
}

function checkParity(world, shot, options = {}) {
  const preview = previewShot(world, shot, { collect: true });
  expect(previewShot(world, shot, { collect: true })).toEqual(preview);
  const live = runLive(world, shot, shot.ammo, options.onTick, options.dt);
  expect(live.volley.done).toBe(true);
  expect(describeImpacts(live.impacts)).toEqual(describeImpacts(preview.impacts));
  return { preview, live };
}

describe('wave A', () => {
  it('trades some direct-hit points for the larger Big Shot splash', () => {
    const single = getAmmo('standard');
    const big = getAmmo('heavy');
    const singleBlast = payloadOf(single, 'explosion');
    const bigBlast = payloadOf(big, 'explosion');
    expect(bigBlast.radius).toBeGreaterThan(singleBlast.radius);
    expect(bigBlast.damage * big.score.weight).toBeLessThan(singleBlast.damage * single.score.weight);
  });

  it.each([['threeshot', 3], ['fiveshot', 5]])('fans %s into %i separate simultaneous impacts', (id, count) => {
    const world = makeWorld();
    const { preview, live } = checkParity(world, aimAt({ elevation: 32, ammo: getAmmo(id) }));
    expect(preview.additionalPaths).toHaveLength(count - 1);
    expect(live.impacts).toHaveLength(count);
    expect(new Set(live.impacts.map(({ point }) => point.x)).size).toBe(count);
  });

  it('fires the six small Tommy Gun rounds at their declared interval', () => {
    const world = makeWorld();
    const ammo = getAmmo('tommygun');
    const firstTicks = [];
    const { live } = checkParity(world, aimAt({ elevation: 26, ammo }), {
      dt: BALLISTICS.fixedStep,
      onTick: (volley) => firstTicks.push(volley.projectiles.size),
    });
    const secondLaunch = Math.round(ammo.launch.interval / BALLISTICS.fixedStep);
    expect(firstTicks.slice(0, secondLaunch)).toEqual(Array(secondLaunch).fill(1));
    expect(firstTicks[secondLaunch]).toBe(2);
    expect(live.impacts).toHaveLength(6);
  });

  it.each([1, -1])('fans upward and sideways from the impact when facing %i', (facing) => {
    const fire = (id) => {
      const world = makeWorld();
      return checkParity(world, {
        position: { x: 0, y: 4, z: 0 },
        direction: directionFromAngles(-15, 0, facing), speed: 30, ammo: getAmmo(id),
      }).preview;
    };
    const scatter = fire('scattershot');
    const cracker = fire('firecracker');
    for (const shot of [scatter, cracker]) {
      expect(shot.splitPoint.y).toBeCloseTo(0, 3);
      expect(shot.bombletPaths).toHaveLength(5);
      expect(shot.impacts).toHaveLength(5);
      expect(shot.impacts.every(({ stage }) => stage === 1)).toBe(true);
    }
    const maxHeight = (shot) => Math.max(...shot.bombletPaths.flatMap(({ trajectory }) => trajectory.map(({ y }) => y)));
    expect(maxHeight(scatter)).toBeGreaterThan(3);
    expect(maxHeight(cracker)).toBeLessThan(1);
    const offsets = cracker.impacts.map(({ point }) => (point.x - cracker.splitPoint.x) * facing);
    expect(offsets[0]).toBeLessThan(-3);
    expect(offsets.at(-1)).toBeGreaterThan(3);
  });
});

describe('wave E', () => {
  it('accelerates Heatseeker only within its capture envelope', () => {
    const ammo = getAmmo('seeker');
    const { homing } = ammo;
    const state = createProjectileState(aimAt({ x: 0, y: 5, ammo }));
    expect(stepHomingProjectile(state, BALLISTICS.fixedStep, { x: homing.captureRadius + 5, y: 5, z: 0 }, homing)).toBe(false);
    expect(state.velocity.x).toBe(40);
    expect(stepHomingProjectile(state, BALLISTICS.fixedStep, { x: 10, y: 5, z: 0 }, homing)).toBe(true);
    expect(Math.hypot(state.velocity.x, state.velocity.y, state.velocity.z)).toBeGreaterThan(40);
  });

  it('brings Homing Missile down vertically after it reaches the target column', () => {
    const world = makeWorld();
    const { preview, live } = checkParity(world, aimAt({ y: 30, speed: 60, ammo: getAmmo('homingmissile') }));
    const [impact] = live.impacts;
    expect(impact).toMatchObject({ type: 'tank', tankId: 'enemy' });
    const drop = preview.trajectory.filter(({ x }) => x === impact.point.x);
    expect(drop.length).toBeGreaterThan(2);
    expect(drop[0].y - impact.point.y).toBeGreaterThan(2);
  });

  it('lets a level Laser beam hit the hull at fixed damage or stop at a wall', () => {
    const ammo = getAmmo('laser');
    const world = makeWorld();
    const { live } = checkParity(world, aimAt({ y: world.target.getDamageCenter().y, ammo }));
    expect(live.impacts[0]).toMatchObject({ type: 'tank', tankId: 'enemy', time: 0 });
    expect(live.damage).toBe(payloadOf(ammo, 'explosion').damage);
    expect(world.traces).toHaveLength(1);

    const blocked = makeWorld({ realTerrain: true });
    blocked.terrain.raiseWall(-26, 0, 15);
    const result = checkParity(blocked, aimAt({ y: blocked.terrain.heightAt(-46, 0) + 3, ammo }));
    expect(result.live.impacts[0]).toMatchObject({ type: 'terrain', wall: true });
    expect(result.live.damage).toBe(0);
  });

  it('sends a Zapper beam on approach and lets a wall interrupt it', () => {
    const ammo = getAmmo('zapper');
    const world = makeWorld({ targetX: 0 });
    const shot = aimAt({ x: -19, y: 5, ammo });
    const { live } = checkParity(world, shot);
    expect(live.impacts[0]).toMatchObject({ type: 'tank', tankId: 'enemy', beam: { from: expect.any(Object) } });
    expect(live.damage).toBe(40);

    const wall = { min: { x: -3, y: 0, z: -2 }, max: { x: -2.9, y: 3, z: 2 } };
    const blocked = makeWorld({ targetX: 0 });
    blocked.terrain.firstWallHit = (from, to) => {
      const t = segmentAabbEntry(from, to, wall);
      return t < 0 ? null : t;
    };
    const result = checkParity(blocked, shot);
    expect(result.live.impacts[0]).toMatchObject({ type: 'terrain', wall: true, beam: { from: expect.any(Object) } });
    expect(result.live.damage).toBe(0);
  });

  it('pushes on a direct Sniper Rifle hit and scores nothing on a close miss', () => {
    const ammo = getAmmo('sniperrifle');
    const world = makeWorld();
    const shot = aimAt({ x: 10, y: world.target.getDamageCenter().y, ammo });
    const { live } = checkParity(world, shot);
    expect(live.impacts[0]).toMatchObject({ type: 'tank', tankId: 'enemy' });
    expect(live.impacts[0].summary.impulses[0].tank).toBe(world.target);
    expect(live.damage).toBeGreaterThan(0);
    expect(world.terrain.craterCount).toBe(0);

    const miss = makeWorld();
    const result = checkParity(miss, aimAt({ x: 13.9, y: 0.4, elevation: -80, ammo }));
    expect(result.live.damage).toBe(0);
    expect(result.live.impacts[0].summary.impulses).toHaveLength(0);
  });

  it('follows the ground after Cannon Ball skips and keeps terrain intact', () => {
    const world = makeWorld({ targetX: 60 });
    const { preview, live } = checkParity(world, aimAt({ x: -25, y: 2, elevation: -10, speed: 20, ammo: getAmmo('cannonball') }));
    expect(preview.segments.filter(({ kind }) => kind === 'ballistic').length).toBeGreaterThan(1);
    expect(preview.segments.at(-1).kind).toBe('rolling');
    expect(live.damage).toBe(0);
    expect(world.terrain.craterCount).toBe(0);
  });

  it('draws five harmless Tracer trajectories and records their endpoints', () => {
    const world = makeWorld();
    const { preview, live } = checkParity(world, aimAt({ elevation: 28, speed: 32, ammo: getAmmo('tracer') }));
    expect(preview.additionalPaths).toHaveLength(4);
    expect(live.impacts).toHaveLength(5);
    expect(live.impacts.every(({ trace }) => trace)).toBe(true);
    expect(live.damage).toBe(0);
    expect(world.terrain.craterCount).toBe(0);
    expect(world.traces).toHaveLength(5);
  });
});

describe('declarative deliveries and triggers', () => {
  it('fans several shells at launch and forecasts every impact before the board deforms', () => {
    const world = makeWorld({ realTerrain: true });
    const round = testRound({ launch: { count: 3, elevationSpread: 3 } });
    const { preview, live } = checkParity(world, aimAt({ y: 13, elevation: 40, ammo: round }), {
      onTick: (volley) => {
        if (!volley.done) expect(world.terrain.craterCount).toBe(0);
      },
    });
    expect(preview.additionalPaths).toHaveLength(2);
    expect(new Set(live.impacts.map(({ point }) => point.x)).size).toBe(3);
    expect(world.terrain.craterCount).toBe(3);
  });

  it('keeps a barrage alive between bursts even when the preceding shell has already landed', () => {
    const world = makeWorld();
    const round = testRound({ delivery: 'barrage', launch: { count: 3, interval: 0.5 } });
    const delays = [];
    const { preview, live } = checkParity(world, aimAt({ y: 0.1, elevation: -20, ammo: round }), {
      dt: BALLISTICS.fixedStep * 4,
      onTick: (volley) => {
        if (!volley.done && !volley.projectiles.size) delays.push(volley.elapsedSteps);
      },
    });
    expect(delays.length).toBeGreaterThan(0);
    expect(preview.duration).toBeGreaterThan(1);
    expect(live.impacts).toHaveLength(3);
  });

  it('casts a hitscan ray to the first hull or intervening wall and handles a clear miss', () => {
    const round = testRound({ delivery: 'hitscan', terrain: { mode: 'none' }, payload: [{ type: 'explosion', damage: 18, radius: 0 }] });
    const world = makeWorld();
    const shot = aimAt({ y: world.target.getDamageCenter().y, ammo: round });
    const { preview, live } = checkParity(world, shot);
    expect(live.impacts[0]).toMatchObject({ type: 'tank', tankId: 'enemy', time: 0 });
    expect(live.damage).toBeGreaterThan(0);
    expect(preview.trajectory).toEqual([shot.position, live.impacts[0].point]);
    expect(world.traces).toHaveLength(1);

    const blocked = makeWorld({ realTerrain: true });
    blocked.terrain.raiseWall(-26, 0, 15);
    const wallShot = aimAt({ y: blocked.terrain.heightAt(-46, 0) + 3, ammo: round });
    expect(checkParity(blocked, wallShot).live.impacts[0]).toMatchObject({ type: 'terrain', wall: true });
    expect(checkParity(makeWorld(), aimAt({ y: 40, ammo: round })).preview.outOfBounds).toBe(true);
  });

  it('detects a short proximity crossing at high speed and gives a nearer obstruction priority', () => {
    const round = testRound({ flight: 'straight', trigger: 'proximity', triggerOptions: { radius: 0.2 } });
    const world = makeWorld({ targetX: -30 });
    const target = world.target.getDamageCenter();
    const shot = aimAt({ x: -31.5, y: target.y, speed: 400, ammo: round });
    // Keep the target position for the fuse but leave the path clear of its hull.
    world.target.alive = false;
    const { live } = checkParity(world, shot);
    expect(live.impacts[0].type).toBe('air');
    expect(live.impacts[0].point.x).toBeCloseTo(target.x - 0.2, 10);
    world.target.alive = true;
    const blockedShot = aimAt({ x: -35, y: target.y, speed: 400, ammo: round });
    expect(checkParity(world, blockedShot).live.impacts[0].type).toBe('tank');
  });

  it('redirects a shell overhead and brings it down onto the target', () => {
    const world = makeWorld();
    const round = testRound({ trigger: 'over-target', triggerOptions: { radius: 0.5, clearance: 2, verticalSpeed: -4 } });
    const { live, preview } = checkParity(world, aimAt({ y: 30, speed: 60, ammo: round }));
    expect(live.impacts[0]).toMatchObject({ type: 'tank', tankId: 'enemy' });
    expect(live.impacts[0].point.x).toBeCloseTo(world.target.x - 0.5, 10);
    expect(preview.trajectory.filter((point) => point.x === live.impacts[0].point.x).length).toBeGreaterThan(1);
  });

  it('redirects a tunnelling shell upward only after it reaches the target column', () => {
    const world = makeWorld({ targetX: -31 });
    const round = testRound({
      flight: 'tunnel', dig: { depth: 30, gravityScale: 0, decay: 0, exitOnAir: true },
      trigger: 'under-target', triggerOptions: { radius: 0.5, clearance: 0.5, verticalSpeed: 14 },
    });
    const { live, preview } = checkParity(world, aimAt({ y: 1.2, elevation: -4, speed: 50, ammo: round }));
    expect(live.impacts[0]).toMatchObject({ type: 'tank', tankId: 'enemy', underground: true });
    expect(live.impacts[0].point.x).toBeCloseTo(world.target.x - 0.5, 10);
    expect(preview.segments.some((segment) => segment.kind === 'digging')).toBe(true);
  });

  it.each(['impact', 'proximity'])('spawns fragments at the %s trigger', (trigger) => {
    const world = makeWorld({ targetX: -33 });
    const round = testRound({
      trigger, triggerOptions: { radius: 7 },
      payload: [...getAmmo('standard').payload, { type: 'submunitions', stages: [{ count: 2 }] }],
    });
    const shot = trigger === 'impact' ? aimAt({ y: 2, ammo: round }) : aimAt({ y: 3, speed: 38, ammo: round });
    const { preview, live } = checkParity(world, shot);
    expect(preview.splitPoint).not.toBeNull();
    expect(preview.bombletPaths).toHaveLength(2);
    expect(live.impacts.map(({ stage }) => stage)).toEqual([1, 1]);
  });

  it('draws tracer data without any damage or terrain effects', () => {
    const world = makeWorld();
    const round = testRound({ flight: 'straight', payload: [{ type: 'tracer', life: 2 }] });
    const { preview, live } = checkParity(world, aimAt({ y: 1.2, ammo: round }));
    expect(preview.impacts[0]).toMatchObject({ trace: true, tankId: 'enemy' });
    expect(live.damage).toBe(0);
    expect(world.terrain.craterCount).toBe(0);
    expect(world.traces[0].life).toBe(2);
    expect([...world.traces[0].positions.slice(-3)]).toEqual(Object.values(live.impacts[0].point).map(Math.fround));
  });
});
