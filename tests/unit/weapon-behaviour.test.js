import { defineWeapon, payloadOf } from '../../src/gameplay/WeaponSpec.js';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BALLISTICS, PREVIEW, WORLD } from '../../src/core/GameConfig.js';
import { AMMO_ORDER, getAmmo, getStageAmmo, powerToSpeed } from '../../src/gameplay/AmmoCatalog.js';
import {
  advanceProjectile,
  createProjectileState,
  directionFromAngles,
  runProjectilePhases,
  segmentAabbEntry,
  simulateShot,
} from '../../src/gameplay/Ballistics.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { HazardSystem } from '../../src/gameplay/HazardSystem.js';
import { ProjectileSystem } from '../../src/world/ProjectileSystem.js';
import { Terrain } from '../../src/world/Terrain.js';
import { createHeightfield, createTank, installCanvasStub } from './helpers.js';

const noop = () => {};
let restoreCanvas = () => {};

beforeAll(() => {
  // The builder deforms a real heightfield, and Terrain paints a texture.
  restoreCanvas = installCanvasStub();
});

afterAll(() => {
  restoreCanvas();
});

/**
 * A battle on the analytic heightfield, which is all ballistics needs, or on
 * the real deformable Terrain when a test has to look at the ground itself.
 */
function createBattle({
  real = false,
  ground = 0,
  ridge = 0,
  ridgeWidth = 12,
  shooterX = -40,
  targetX = 14,
} = {}) {
  const terrain = real
    ? new Terrain(new THREE.Scene(), {})
    : createHeightfield({ ground, ridge, ridgeWidth });
  const shooter = createTank({ id: 'player', x: shooterX, z: 0, height: 2.4 });
  const target = createTank({ id: 'enemy', x: targetX, z: 0, height: 2.4 });
  const tanks = [shooter, target];
  const events = [];
  const effects = {
    explosion: noop,
    smoke: noop,
    trail: noop,
    airburst: noop,
    addLight: noop,
    flame: noop,
  };
  const bus = { emit: (type, payload) => events.push({ type, payload }), on() {} };
  const combat = new CombatSystem({ terrain, tanks, effects, scenery: null, bus });
  const hazards = new HazardSystem({ scene: new THREE.Scene(), terrain, tanks, combat, effects, bus });
  return { terrain, shooter, target, tanks, effects, bus, events, combat, hazards };
}

function makeShot(battle, ammo, elevation = 40, power = 70) {
  return {
    position: {
      x: battle.shooter.x,
      y: battle.shooter.getMuzzleState().origin.y,
      z: battle.shooter.z,
    },
    direction: directionFromAngles(elevation, 0, 1),
    speed: powerToSpeed(power, ammo, BALLISTICS),
    ammo,
  };
}

function contextOf(battle) {
  return { terrain: battle.terrain, tanks: battle.tanks };
}

/** Raw fixed-step flight: the preview's sampling is too coarse for turn tests. */
function flyRaw(battle, shot, { targetPoint = null, steps = 900 } = {}) {
  const ammo = shot.ammo;
  const state = createProjectileState({
    position: shot.position,
    direction: shot.direction,
    speed: shot.speed,
    gravity: WORLD.gravity * (ammo.gravityScale ?? 1),
    ammo,
  });
  const path = [];
  for (let index = 0; index < steps; index += 1) {
    const velocity = { ...state.velocity };
    const event = advanceProjectile(state, BALLISTICS.fixedStep, {
      context: contextOf(battle),
      ammo,
      ignoreTankId: battle.shooter.id,
      targetPoint,
    });
    path.push({
      x: state.position.x,
      y: state.position.y,
      z: state.position.z,
      vx: velocity.x,
      vy: velocity.y,
      event,
    });
    if (event) break;
  }
  return path;
}

function flightDistance(index) {
  return BALLISTICS.fixedStep * index;
}

function distanceToHull(point, hull) {
  const center = hull.getDamageCenter();
  return Math.hypot(point.x - center.x, point.y - center.y, point.z - center.z);
}

describe('seeker lock', () => {
  const ammo = getAmmo('seeker');

  it('flies straight until the hull enters the capture radius, then corrects', () => {
    const battle = createBattle();
    const shot = makeShot(battle, ammo, 34, 66);
    const center = battle.target.getDamageCenter();
    const free = flyRaw(battle, shot);
    const locked = flyRaw(battle, shot, { targetPoint: center });

    const distances = free.map((step) => distanceToHull(step, battle.target));
    const entered = distances.findIndex((distance) => distance <= ammo.homing.captureRadius);
    let firstCorrection = -1;
    for (let index = 0; index < Math.min(free.length, locked.length); index += 1) {
      if (free[index].x !== locked[index].x || free[index].y !== locked[index].y) {
        firstCorrection = index;
        break;
      }
    }

    // Outside the capture radius the lock is silent, and the declared delay has
    // to pass before the first correction regardless.
    expect(entered).toBeGreaterThan(0);
    expect(firstCorrection).toBeGreaterThanOrEqual(Math.ceil(ammo.homing.startDelay / BALLISTICS.fixedStep));
    expect(firstCorrection).toBeGreaterThanOrEqual(entered);
    expect(firstCorrection).toBeLessThanOrEqual(entered + 2);
  });

  it('turns a plain miss into a hit', () => {
    const battle = createBattle();
    const shot = makeShot(battle, ammo, 20, 60);
    const center = battle.target.getDamageCenter();
    const free = simulateShot({ shot, context: contextOf(battle), ignoreTankId: battle.shooter.id });
    const locked = simulateShot({
      shot,
      context: contextOf(battle),
      ignoreTankId: battle.shooter.id,
      targetPoint: center,
    });
    const freeMiss = distanceToHull(free.impacts[0].point, battle.target);
    const lockedHit = distanceToHull(locked.impacts[0].point, battle.target);
    expect(freeMiss).toBeGreaterThan(payloadOf(ammo, 'explosion').radius * 2);
    expect(lockedHit).toBeLessThan(payloadOf(ammo, 'explosion').radius);
    // The lock is what makes the difference: without it the same shot is a miss.
    expect(
      battle.combat.estimateVolleyDamage({
        impacts: locked.impacts,
        ammo,
        targetTank: battle.target,
      }),
    ).toBeGreaterThan(0);
  });

  it('is bit-for-bit repeatable with a lock', () => {
    const first = createBattle();
    const second = createBattle();
    const centreA = first.target.getDamageCenter();
    const centreB = second.target.getDamageCenter();
    const one = flyRaw(first, makeShot(first, ammo, 40, 72), { targetPoint: centreA });
    const two = flyRaw(second, makeShot(second, ammo, 40, 72), { targetPoint: centreB });
    expect(two.map((step) => [step.x, step.y, step.z])).toEqual(
      one.map((step) => [step.x, step.y, step.z]),
    );
  });

  it('never bends the horizontal speed of an unlocked shell', () => {
    const battle = createBattle();
    // 34 degrees and 66 power is a shot the lock actually grabs.
    const free = flyRaw(battle, makeShot(battle, ammo, 34, 66));
    const locked = flyRaw(battle, makeShot(battle, ammo, 34, 66), {
      targetPoint: battle.target.getDamageCenter(),
    });
    const spread = (path) => {
      const values = path.map((step) => step.vx);
      return Math.max(...values) - Math.min(...values);
    };
    expect(spread(free)).toBeLessThan(1e-12);
    expect(spread(locked)).toBeGreaterThan(1);
  });
});

describe('shrapnel staged tree', () => {
  const ammo = getAmmo('shrapnel');

  it('walks the declared tree: three fragments, three splinters each', () => {
    const battle = createBattle();
    const preview = simulateShot({
      shot: makeShot(battle, ammo, 44, 74),
      context: contextOf(battle),
      ignoreTankId: battle.shooter.id,
      targetPoint: battle.target.getDamageCenter(),
    });
    const stages = preview.bombletPaths.map((path) => path.stage);
    expect(stages.filter((stage) => stage === 1)).toHaveLength(payloadOf(ammo, 'submunitions').stages[0].count);
    expect(stages.filter((stage) => stage === 2)).toHaveLength(
      payloadOf(ammo, 'submunitions').stages[0].count * payloadOf(ammo, 'submunitions').stages[1].count,
    );
    expect(preview.splitPoint).not.toBeNull();
    expect(preview.impacts.every((impact) => impact.stage >= 1)).toBe(true);
  });

  it('is bit-for-bit repeatable across two levels of splitting', () => {
    const battle = createBattle();
    const shot = makeShot(battle, ammo, 44, 74);
    const once = simulateShot({ shot, context: contextOf(battle), ignoreTankId: battle.shooter.id });
    const twice = simulateShot({ shot, context: contextOf(battle), ignoreTankId: battle.shooter.id });
    expect(JSON.stringify(twice.impacts)).toBe(JSON.stringify(once.impacts));
    expect(JSON.stringify(twice.bombletPaths.map((path) => path.stage))).toBe(
      JSON.stringify(once.bombletPaths.map((path) => path.stage)),
    );
  });

  it('chips a healthy hull instead of deleting it', () => {
    const battle = createBattle();
    let best = 0;
    for (let elevation = 30; elevation <= 70; elevation += 5) {
      for (let power = 50; power <= 95; power += 5) {
        const preview = simulateShot({
          shot: makeShot(battle, ammo, elevation, power),
          context: contextOf(battle),
          ignoreTankId: battle.shooter.id,
        });
        best = Math.max(
          best,
          battle.combat.estimateVolleyDamage({
            impacts: preview.impacts,
            ammo,
            targetTank: battle.target,
          }),
        );
      }
    }
    expect(best).toBeGreaterThan(0);
    expect(best).toBeLessThan(battle.target.maxHealth * 0.6);
    // Every generation is scaled down, so a splinter bites softer than the
    // fragment that dropped it.
    expect(payloadOf(getStageAmmo(ammo, 1), 'explosion').damage).toBeGreaterThan(payloadOf(getStageAmmo(ammo, 2), 'explosion').damage);
    expect(payloadOf(getStageAmmo(ammo, 1), 'explosion').radius).toBeGreaterThan(payloadOf(getStageAmmo(ammo, 2), 'explosion').radius);
  });
});

describe('builder terrain', () => {
  const ammo = getAmmo('builder');

  it('piles earth instead of digging a crater', () => {
    const battle = createBattle({ real: true });
    const pristine = battle.terrain.heightAt(0, 0);
    const summary = battle.combat.resolveExplosion({
      position: { x: 0, y: pristine, z: 0 },
      ammo,
      ownerTank: battle.shooter,
    });

    expect(summary.crater).toBe(true);
    expect(battle.terrain.moundCount).toBe(1);
    expect(battle.terrain.craterCount).toBe(0);
    expect(battle.terrain.heightAt(0, 0) - pristine).toBeCloseTo(ammo.terrain.height, 1);
    const raised = battle.events.filter((event) => event.type === 'terrain:raised');
    expect(raised).toHaveLength(1);
    expect(raised[0].payload.height).toBeCloseTo(ammo.terrain.height, 1);
    expect(raised[0].payload.radius).toBeCloseTo(ammo.craterRadius * ammo.terrain.radiusScale, 1);
    expect(battle.events.some((event) => event.type === 'terrain:crater')).toBe(false);
  });

  it('piles less earth when the shell bursts high above the ground', () => {
    const ground = createBattle({ real: true });
    const sky = createBattle({ real: true });
    const groundBase = ground.terrain.heightAt(0, 0);
    const skyBase = sky.terrain.heightAt(0, 0);
    ground.combat.resolveExplosion({
      position: { x: 0, y: groundBase, z: 0 },
      ammo,
      ownerTank: ground.shooter,
    });
    sky.combat.resolveExplosion({
      position: { x: 0, y: skyBase + 4.5, z: 0 },
      ammo,
      ownerTank: sky.shooter,
    });
    const fullRise = ground.terrain.heightAt(0, 0) - groundBase;
    const skyRise = sky.terrain.heightAt(0, 0) - skyBase;
    // `craterStrength = 1 - height / 9`, so a 4.5 m high burst piles half.
    expect(fullRise).toBeGreaterThan(skyRise);
    expect(skyRise / fullRise).toBeCloseTo(0.5, 1);
  });

  it('stacks two walls on top of each other', () => {
    const battle = createBattle({ real: true });
    const pristine = battle.terrain.heightAt(0, 0);
    const heights = [];
    for (let shot = 0; shot < 2; shot += 1) {
      battle.combat.resolveExplosion({
        position: { x: 0, y: battle.terrain.heightAt(0, 0), z: 0 },
        ammo,
        ownerTank: battle.shooter,
      });
      heights.push(battle.terrain.heightAt(0, 0));
    }
    expect(battle.terrain.moundCount).toBe(2);
    expect(heights[0] - pristine).toBeCloseTo(ammo.terrain.height, 1);
    expect(heights[1] - heights[0]).toBeGreaterThan(ammo.terrain.height * 0.5);
    expect(Number.isFinite(heights[1])).toBe(true);
  });
});

describe('napalm zones', () => {
  it('spawns a burning pool from the resolved explosion', () => {
    const battle = createBattle({ targetX: 0 });
    const ammo = getAmmo('napalm');
    const summary = battle.combat.resolveExplosion({
      position: { x: 0, y: battle.terrain.heightAt(0, 0), z: 0 },
      ammo,
      ownerTank: battle.shooter,
    });

    // The summary carries exactly what the hazard system is fed.
    expect(payloadOf(summary.ammo, 'hazard')).toBe(payloadOf(ammo, 'hazard'));
    expect(summary.point.x).toBe(0);
    expect(summary.owner).toBe(battle.shooter);

    const zone = battle.hazards.spawn({
      position: summary.point,
      ammo: summary.ammo,
      ownerTank: summary.owner,
    });
    expect(battle.hazards.zones).toHaveLength(1);
    expect(zone.damagePerTurn).toBe(payloadOf(ammo, 'hazard').damagePerTurn);
    const health = battle.target.health;
    battle.hazards.tickTurn();
    expect(battle.target.health).toBeLessThan(health);
  });

  it('leaves no fire behind when the shell carries no hazard block', () => {
    const battle = createBattle({ targetX: 0 });
    const ammo = getAmmo('standard');
    const summary = battle.combat.resolveExplosion({
      position: { x: 0, y: battle.terrain.heightAt(0, 0), z: 0 },
      ammo,
      ownerTank: battle.shooter,
    });
    expect(payloadOf(summary.ammo, 'hazard')).toBeUndefined();
    expect(battle.hazards.spawn({ position: summary.point, ammo: summary.ammo })).toBeNull();
    expect(battle.hazards.zones).toHaveLength(0);
  });
});

describe('explosion impulses', () => {
  const ammo = defineWeapon({
    ...getAmmo('standard'),
    payload: [
      { type: 'explosion', damage: 8, radius: 6.2 },
      { type: 'impulse', radius: 6.6, horizontal: 15, vertical: 15.5 },
    ],
  });

  it('collects a push for hulls inside the wave and moves nobody yet', () => {
    const battle = createBattle({ targetX: 3 });
    const before = battle.target.x;
    const summary = battle.combat.resolveExplosion({
      position: { x: 0, y: battle.terrain.heightAt(0, 0), z: 0 },
      ammo,
      ownerTank: battle.shooter,
    });

    expect(summary.impulses).toHaveLength(1);
    const impulse = summary.impulses[0];
    expect(impulse.tank).toBe(battle.target);
    expect(impulse.horizontal).toBeGreaterThan(0);
    expect(impulse.horizontal).toBeLessThanOrEqual(payloadOf(ammo, 'impulse').horizontal);
    expect(impulse.vertical).toBeLessThanOrEqual(payloadOf(ammo, 'impulse').vertical);
    // The blast is west of the hull, so the push points east.
    expect(impulse.directionX).toBeGreaterThan(0.9);
    // Deferred on purpose: the hull must stay where the simulation put it.
    expect(battle.target.x).toBe(before);

    // The caller (Game) applies the payload once the volley is over.
    expect(battle.target.applyImpulse(impulse)).toBe(true);
    expect(battle.target.impulses).toHaveLength(1);
  });

  it('falls off with distance and ignores hulls outside the wave', () => {
    const near = createBattle({ targetX: 1 });
    const far = createBattle({ targetX: 5.5 });
    const nearSummary = near.combat.resolveExplosion({
      position: { x: 0, y: near.terrain.heightAt(0, 0), z: 0 },
      ammo,
      ownerTank: near.shooter,
    });
    const farSummary = far.combat.resolveExplosion({
      position: { x: 0, y: far.terrain.heightAt(0, 0), z: 0 },
      ammo,
      ownerTank: far.shooter,
    });
    expect(nearSummary.impulses[0].horizontal).toBeGreaterThan(farSummary.impulses[0].horizontal);
    expect(nearSummary.impulses[0].horizontal).toBeGreaterThan(payloadOf(ammo, 'impulse').horizontal * 0.6);
    expect(farSummary.impulses[0].horizontal).toBeLessThan(payloadOf(ammo, 'impulse').horizontal * 0.25);

    const outside = createBattle({ targetX: 30 });
    const none = outside.combat.resolveExplosion({
      position: { x: 0, y: outside.terrain.heightAt(0, 0), z: 0 },
      ammo,
      ownerTank: outside.shooter,
    });
    expect(none.impulses).toHaveLength(0);
  });
});
describe('Jackhammer and Skipper', () => {
  function drop(ammo, x = 0) {
    return { ammo, position: { x, y: 8, z: 0 }, direction: { x: 0, y: -1, z: 0 }, speed: 5 };
  }

  it('records five vertical strikes in both sampled and unsampled runs', () => {
    const ammo = getAmmo('jackhammer');
    const shot = drop(ammo);
    const context = { terrain: createHeightfield({ ground: 0, ridge: 0 }), tanks: [] };
    const sampled = runProjectilePhases(createProjectileState(shot), context, { ammo, sampleEvery: 1 });
    const bare = runProjectilePhases(createProjectileState(shot), context, { ammo, collect: false });
    expect(bare.impacts).toEqual(sampled.impacts);
    expect(sampled.impacts).toHaveLength(5);
    expect(sampled.impacts.map((impact) => impact.continues === true)).toEqual([true, true, true, true, false]);
    expect(sampled.segments.flatMap((segment) => segment.impacts)).toEqual(sampled.impacts);
    expect(sampled.trajectory.every((point) => point.x === 0 && point.z === 0)).toBe(true);
    const heights = sampled.segments.slice(1).map(({ trajectory }) => Math.max(...trajectory.map(({ y }) => y)));
    for (let i = 1; i < heights.length; i += 1) expect(heights[i]).toBeLessThan(heights[i - 1]);
  });

  it('finishes all five direct strikes before resolving payloads on the live board', () => {
    const battle = createBattle({ targetX: 0 });
    const ammo = getAmmo('jackhammer');
    const shot = drop(ammo);
    const prediction = simulateShot({ shot, context: contextOf(battle), ignoreTankId: battle.shooter.id });
    const system = new ProjectileSystem({ scene: new THREE.Scene(), ...battle });
    const live = [];
    const revisionsAtBounce = [];
    const healthAtBounce = [];
    const health = battle.target.health;
    const volley = system.launch({
      shot, ammo, ownerTank: battle.shooter,
      onImpact: (impact) => live.push(impact),
      onEvent(event) {
        if (event.type === 'bounce') {
          revisionsAtBounce.push(battle.terrain.revision);
          healthAtBounce.push(battle.target.health);
        }
      },
    });
    for (let i = 0; i < 1000 && !volley.done; i += 1) system.update(BALLISTICS.fixedStep);
    system.dispose();

    expect(volley.done).toBe(true);
    expect(revisionsAtBounce).toEqual([0, 0, 0, 0]);
    expect(healthAtBounce).toEqual([health, health, health, health]);
    expect(battle.terrain.craterCount).toBe(5);
    expect(live).toHaveLength(5);
    expect(live.map((impact) => impact.tankId)).toEqual(Array(5).fill(battle.target.id));
    expect(live.every((impact) => impact.summary.totalDamage > 0)).toBe(true);
    expect(prediction.impacts.map((impact) => impact.point)).toEqual(live.map((impact) => impact.point));
  });

  it('keeps Skipper under the ricochet ID and resolves only the last contact', () => {
    const ammo = getAmmo('ricochet');
    const terrain = createHeightfield({ ground: 0, ridge: 0 });
    const shot = { ...drop(ammo, -25), direction: { x: 1, y: -1, z: 0 }, speed: 15 };
    const run = runProjectilePhases(createProjectileState(shot), { terrain, tanks: [] }, { ammo });
    expect(ammo.id).toBe('ricochet');
    expect(run.segments).toHaveLength(ammo.bounce.count + 1);
    expect(run.impacts).toHaveLength(1);
    expect(run.impacts[0].point.x).toBeGreaterThan(run.segments[0].trajectory.at(-1).x);
  });
});

describe('Cruiser and Roller surface following', () => {
  function land(ammo, heightAt, firstWallHit) {
    const shot = {
      position: { x: 0, y: 1, z: 0 }, direction: { x: 1, y: -1, z: 0 }, speed: 10, ammo,
    };
    return simulateShot({
      shot, context: { terrain: { heightAt, firstWallHit }, tanks: [] }, sampleEvery: 1,
    });
  }

  it('sends Roller back against the launch heading and stops on a level valley floor', () => {
    const heightAt = (x) => Math.max(0, (x + 3) * 0.4, (-x - 5) * 0.4);
    const result = land(getAmmo('roller'), heightAt);
    const landing = result.segments[0].trajectory.at(-1);
    expect(result.segments.map((segment) => segment.kind)).toEqual(['ballistic', 'rolling']);
    expect(result.impacts[0].point.x).toBeLessThan(landing.x - 2);
    expect(result.impacts[0].point.x).toBeGreaterThan(-5);
    expect(result.impacts[0].point.x).toBeLessThan(-2.9);
  });

  it('stops Roller at its landing point on level ground', () => {
    const result = land(getAmmo('roller'), () => 0);
    expect(result.impacts).toHaveLength(1);
    expect(result.impacts[0].point.x).toBe(result.segments[0].trajectory.at(-1).x);
  });

  it('powers Cruiser uphill and stops at a wall on that slope', () => {
    const heightAt = (x) => x * 0.4;
    const wall = { min: { x: 7, y: 2.8, z: -2 }, max: { x: 7.1, y: 9, z: 2 } };
    const firstWallHit = (from, to) => {
      const entry = segmentAabbEntry(from, to, wall);
      return entry < 0 ? null : entry;
    };
    const ammo = getAmmo('cruiser');
    const open = land(ammo, heightAt);
    const blocked = land(ammo, heightAt, firstWallHit);
    expect(open.impacts[0].point.x).toBeGreaterThan(20);
    expect(blocked.segments.map((segment) => segment.kind)).toEqual(['ballistic', 'rolling']);
    expect(blocked.impacts[0]).toMatchObject({ type: 'terrain', wall: true, rolled: true });
    expect(blocked.impacts[0].point.x).toBeCloseTo(7);
  });
});

/** Levels of a tree: `stages` when declared, otherwise one flat bomblet level. */
function treeLevels(ammo) {
  return (payloadOf(ammo, 'submunitions')?.stages ?? []).map((stage) => stage.count);
}

describe('preview pools', () => {
  it('has room for the widest tree the catalogue can declare', () => {
    let widest = 1;
    for (const id of AMMO_ORDER) {
      let paths = 1;
      let cumulative = 1;
      for (const count of treeLevels(getAmmo(id))) {
        cumulative *= count;
        paths += cumulative;
      }
      widest = Math.max(widest, paths);
    }
    // A silently truncated branch is a lie in the aiming overlay.
    expect(widest).toBeGreaterThan(1);
    expect(PREVIEW.pathPool).toBeGreaterThanOrEqual(widest);
    expect(PREVIEW.markerPool).toBeGreaterThanOrEqual(widest);
    expect(PREVIEW.decimateStep).toBeGreaterThanOrEqual(1);
  });

  it('draws the real tree of every splitting round without dropping a branch', () => {
    for (const id of ['cluster', 'shrapnel']) {
      const ammo = getAmmo(id);
      const battle = createBattle();
      let widestTree = 0;
      for (const elevation of [20, 40, 60, 70]) {
        for (let power = 40; power <= 95; power += 5) {
          const preview = simulateShot({
            shot: makeShot(battle, ammo, elevation, power),
            context: contextOf(battle),
            ignoreTankId: battle.shooter.id,
            targetPoint: battle.target.getDamageCenter(),
          });
          // No candidate may ask the overlay for a line or a marker it cannot
          // draw: a dropped branch is a lie about where the round is going.
          expect(preview.bombletPaths.length + 1).toBeLessThanOrEqual(PREVIEW.pathPool);
          expect(preview.impacts.length).toBeLessThanOrEqual(PREVIEW.markerPool);
          widestTree = Math.max(widestTree, preview.bombletPaths.length + 1);
        }
      }
      expect(widestTree).toBeGreaterThan(1);
    }
  });
});
