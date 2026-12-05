import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI, BALLISTICS, COMBAT, MODES, TERRAIN, WORLD } from '../../src/core/GameConfig.js';
import { AMMO_ORDER, getAmmo, powerToSpeed } from '../../src/gameplay/AmmoCatalog.js';
import { AIController } from '../../src/gameplay/AIController.js';
import { directionFromAngles, simulateShot } from '../../src/gameplay/Ballistics.js';
import {
  OUTCOME_REASON,
  getMode,
  resolveOutcome,
  scoreVolley,
} from '../../src/gameplay/BattleRules.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { HazardSystem } from '../../src/gameplay/HazardSystem.js';
import { ProjectileSystem } from '../../src/world/ProjectileSystem.js';
import { Terrain } from '../../src/world/Terrain.js';
import { createTank, installCanvasStub } from './helpers.js';

const noop = () => {};
let restoreCanvas = () => {};

beforeAll(() => {
  restoreCanvas = installCanvasStub();
});

afterAll(() => {
  restoreCanvas();
});

/** Everything the crew may bring; `standard` is the endless fallback. */
function fullInventory() {
  const inventory = { standard: Infinity };
  for (const id of AMMO_ORDER) inventory[id] = 3;
  return inventory;
}

/**
 * A whole battle with no renderer: the real heightfield, the real combat
 * rules, the real projectile system and the real commander. This is the seam
 * the browser smoke test used to cover, and the only place where a full match
 * runs on one ballistics path.
 */
function createBattle({ mode = 'duel', armour = COMBAT.maxHealth } = {}) {
  const scene = new THREE.Scene();
  const terrain = new Terrain(scene, {});
  const player = createTank({
    id: 'player',
    x: -WORLD.tankX,
    baseY: terrain.heightAt(-WORLD.tankX, 0),
    inventory: fullInventory(),
    groups: ['hull', 'turret'],
    maxHealth: armour,
    facingSign: 1,
  });
  const enemy = createTank({
    id: 'enemy',
    x: WORLD.tankX,
    baseY: terrain.heightAt(WORLD.tankX, 0),
    inventory: fullInventory(),
    groups: ['hull', 'turret'],
    maxHealth: armour,
    facingSign: -1,
  });
  const tanks = [player, enemy];
  const events = [];
  const listeners = new Map();
  const bus = {
    emit(type, payload) {
      events.push({ type, payload });
      for (const handler of listeners.get(type) ?? []) handler(payload);
    },
    on(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
      return () => {};
    },
  };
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
  const combat = new CombatSystem({ terrain, tanks, effects, scenery: null, bus });
  combat.preserveArmour = Boolean(getMode(mode).preserveArmour);
  const hazards = new HazardSystem({ scene, terrain, tanks, combat, effects, bus });
  const projectiles = new ProjectileSystem({ scene, terrain, tanks, effects, combat });
  const ai = new AIController({ shooter: enemy, target: player, terrain, combat, tanks });
  // Mirrors `Game.onCombatResolved`: a resolved blast is what feeds the fire.
  bus.on('combat:resolved', (summary) => {
    if (payloadOf(summary.ammo, 'hazard')) {
      hazards.spawn({ position: summary.point, ammo: summary.ammo, ownerTank: summary.owner ?? null });
    }
  });
  return { mode, scene, terrain, player, enemy, tanks, events, bus, effects, combat, hazards, projectiles, ai };
}

const ELEVATIONS = [14, 22, 30, 38, 46, 54, 62];

/**
 * The player aims the way the HUD does: a firing table ranked by a direct hit
 * first and by forecast splash second.
 */
function bestAim(battle, shooter, target, ammo) {
  let best = null;
  for (const elevation of ELEVATIONS) {
    for (let power = BALLISTICS.minPower + 4; power <= BALLISTICS.maxPower; power += 6) {
      const shot = makeShot(shooter, ammo, elevation, power);
      const preview = simulateShot({
        shot,
        context: { terrain: battle.terrain, tanks: battle.tanks },
        ignoreTankId: shooter.id,
        targetPoint: target.getDamageCenter(),
      });
      if (preview.impacts.length === 0) continue;
      const direct = preview.impacts.some(
        (impact) => impact.type === 'tank' && impact.tankId === target.id,
      );
      const weight =
        (direct ? 1000 : 0) +
        battle.combat.estimateVolleyDamage({ impacts: preview.impacts, ammo, targetTank: target });
      if (!best || weight > best.weight) {
        best = { elevation, power, direct, weight };
      }
    }
  }
  return best;
}

function makeShot(shooter, ammo, elevation, power, azimuth = 0) {
  return {
    position: { ...shooter.getMuzzleState().origin },
    direction: directionFromAngles(elevation, azimuth, 1),
    speed: powerToSpeed(power, ammo, BALLISTICS),
    power,
    ammo,
  };
}

/**
 * One volley: forecast it with the shared ballistics, then run the live shell
 * and hand the result to the rules. Impulses are deferred to the end of the
 * volley, exactly like `Game.handleVolleyComplete`.
 */
function fireVolley(battle, { shooter, target, ammo, elevation, power, azimuth = 0 }) {
  const shot = makeShot(shooter, ammo, elevation, power, azimuth);
  const targetPoint = target.getDamageCenter();
  const context = { terrain: battle.terrain, tanks: battle.tanks };
  const preview = simulateShot({ shot, context, ignoreTankId: shooter.id, targetPoint });
  const forecast = battle.combat.estimateVolleyDamage({
    impacts: preview.impacts,
    ammo,
    targetTank: target,
  });

  const impacts = [];
  const volley = battle.projectiles.launch({
    shot,
    ammo,
    ownerTank: shooter,
    targetPoint,
    onImpact: (impact) => impacts.push(impact),
  });
  let frames = 0;
  while (!volley.done && frames < 1800) {
    battle.projectiles.update(1 / 60);
    frames += 1;
  }
  expect(volley.done).toBe(true);

  let dealt = 0;
  let selfDamage = 0;
  let impulses = 0;
  for (const impact of impacts) {
    for (const hit of impact.summary?.hits ?? []) {
      if (hit.tank === target) dealt += hit.amount;
      if (hit.tank === shooter) selfDamage += hit.amount;
    }
    for (const impulse of impact.summary?.impulses ?? []) {
      impulses += 1;
      expect(impulse.tank.applyImpulse(impulse)).toBe(true);
    }
  }
  return {
    impacts,
    preview,
    forecast,
    dealt,
    selfDamage,
    impulses,
    points: scoreVolley({ impacts, owner: shooter, ammo }),
  };
}

/** Every height on the field, as the physics sees them. */
function terrainReport(terrain) {
  let broken = 0;
  let lowest = Infinity;
  let highest = -Infinity;
  for (const height of terrain.heights) {
    if (!Number.isFinite(height)) broken += 1;
    if (height < lowest) lowest = height;
    if (height > highest) highest = height;
  }
  return { broken, lowest, highest };
}

/**
 * Plays a whole match: the player fires from a firing table, the commander
 * solves on its own, and the fire burns before every turn. Returns the summary,
 * asserting the invariants of a live battle on the way.
 */
function playMatch(battle, script) {
  const scores = { player: 0, enemy: 0 };
  const health = { player: battle.player.health, enemy: battle.enemy.health };
  const rounds = MODES.classic.volleys;
  const report = {
    volleysPlayed: 0,
    playerVolleys: 0,
    aiVolleys: 0,
    slowestPlan: 0,
    hardestHit: 0,
    parityVolleys: 0,
    outcome: null,
  };

  for (let round = 0; round < rounds; round += 1) {
    // The fire bites before anybody fires.
    battle.hazards.tickTurn({ label: `round-${round}` });

    const ammoId = script[round % script.length];
    const ammo = getAmmo(ammoId);
    const aim = bestAim(battle, battle.player, battle.enemy, ammo);
    expect(aim, `no firing solution with ${ammoId}`).not.toBeNull();
    const playerVolley = fireVolley(battle, {
      shooter: battle.player,
      target: battle.enemy,
      ammo,
      elevation: aim.elevation,
      power: aim.power,
    });
    report.playerVolleys += 1;
    scores.player += playerVolley.points;
    // Parity inside a live battle: what the HUD forecasts is what lands. Only
    // a wrecked hull can eat less than the forecast, because it stops counting.
    if (battle.enemy.alive) {
      expect(playerVolley.dealt).toBe(playerVolley.forecast);
      report.parityVolleys += 1;
    } else {
      expect(playerVolley.dealt).toBeLessThanOrEqual(playerVolley.forecast);
    }

    if (!battle.player.alive || !battle.enemy.alive) break;

    // The commander solves on the same ballistics, inside its frame budget.
    const started = performance.now();
    const plan = battle.ai.planShot();
    report.slowestPlan = Math.max(report.slowestPlan, performance.now() - started);
    expect(plan.ammoId).toBeTruthy();
    expect(Number.isFinite(plan.elevation)).toBe(true);
    expect(Number.isFinite(plan.power)).toBe(true);
    const aiVolley = fireVolley(battle, {
      shooter: battle.enemy,
      target: battle.player,
      ammo: plan.ammo ?? getAmmo(plan.ammoId),
      elevation: plan.elevation,
      power: plan.power,
      azimuth: plan.azimuth ?? 0,
    });
    report.aiVolleys += 1;
    report.volleysPlayed += 1;
    scores.enemy += aiVolley.points;
    battle.ai.notifyResult({ totalDamage: aiVolley.dealt });
    report.hardestHit = Math.max(report.hardestHit, playerVolley.dealt, aiVolley.dealt);

    // Nothing heals, nothing leaves the arena, nothing turns into NaN.
    expect(battle.player.health).toBeLessThanOrEqual(health.player);
    expect(battle.enemy.health).toBeLessThanOrEqual(health.enemy);
    health.player = battle.player.health;
    health.enemy = battle.enemy.health;
    const report2 = terrainReport(battle.terrain);
    expect(report2.broken).toBe(0);
    expect(report2.lowest).toBeGreaterThanOrEqual(TERRAIN.floor - 1e-3);
    expect(report2.highest).toBeLessThanOrEqual(TERRAIN.ceiling + 1e-3);
  }

  report.outcome = resolveOutcome({
    mode: battle.mode,
    alive: { player: battle.player.alive, enemy: battle.enemy.alive },
    scores,
    volleysPlayed: report.volleysPlayed,
  });
  report.scores = scores;
  return report;
}

const SCRIPT = [
  'napalm',
  'heavy',
  'cluster',
  'builder',
  'jumpjets',
  'shrapnel',
  'seeker',
  'napalm',
  'heavy',
  'standard',
];

describe('headless full battle', () => {
  it('duels until a hull is wrecked, with no NaN and no drift anywhere', () => {
    const battle = createBattle({ mode: 'duel' });
    const report = playMatch(battle, SCRIPT);

    expect(report.outcome.finished).toBe(true);
    expect(report.outcome.reason).toBe(OUTCOME_REASON.destroyed);
    expect(battle.player.alive && battle.enemy.alive).toBe(false);
    expect(report.volleysPlayed).toBeLessThan(MODES.classic.volleys);
    expect(report.volleysPlayed).toBe(report.aiVolleys);
    expect(report.hardestHit).toBeGreaterThan(0);
    expect(report.parityVolleys).toBeGreaterThan(0);
    // The commander never stalls a frame.
    expect(report.slowestPlan).toBeLessThan(AI.planBudgetMs * 12);
    // Something shaped the battlefield: mounds, craters, or both.
    expect(battle.terrain.moundCount + battle.terrain.craterCount).toBeGreaterThan(0);
    expect(battle.events.some((event) => event.type === 'combat:resolved')).toBe(true);
  });

  it('survives the ten volleys of classic mode and ends on points', () => {
    const battle = createBattle({ mode: 'classic' });
    const report = playMatch(battle, SCRIPT);

    expect(report.volleysPlayed).toBe(MODES.classic.volleys);
    expect(report.playerVolleys).toBe(MODES.classic.volleys);
    expect(report.aiVolleys).toBe(MODES.classic.volleys);
    expect(report.outcome.finished).toBe(true);
    expect(report.outcome.reason).toBe(OUTCOME_REASON.points);
    expect(report.outcome.scores).toEqual(report.scores);
    expect(battle.tanks.map((tank) => tank.health)).toEqual([COMBAT.maxHealth, COMBAT.maxHealth]);
    expect(battle.events.some((event) => event.type === 'tank:destroyed')).toBe(false);
    expect(report.hardestHit).toBeGreaterThan(0);
    // Ten volleys of earthworks: the field really moved.
    expect(battle.terrain.craterCount + battle.terrain.moundCount).toBeGreaterThan(1);
    const finalTerrain = terrainReport(battle.terrain);
    expect(finalTerrain.broken).toBe(0);
    expect(battle.hazards.zones.length).toBeLessThanOrEqual(4);
  });

  it('burns what stands in the fire, for as many turns as the round declares', () => {
    const battle = createBattle();
    const ammo = getAmmo('napalm');
    const before = battle.enemy.health;
    const volley = fireVolley(battle, {
      shooter: battle.player,
      target: battle.enemy,
      ammo,
      elevation: bestAim(battle, battle.player, battle.enemy, ammo).elevation,
      power: bestAim(battle, battle.player, battle.enemy, ammo).power,
    });
    expect(volley.impacts.length).toBeGreaterThan(0);

    const zones = battle.hazards.zones;
    expect(zones.length).toBeGreaterThan(0);
    const zone = zones[0];
    expect(zone.damagePerTurn).toBe(payloadOf(ammo, 'hazard').damagePerTurn);
    expect(zone.turnsLeft).toBe(payloadOf(ammo, 'hazard').turns);

    // `Game` ticks the fire at the start of a turn; the forecast the HUD shows
    // is exactly what that tick deals.
    const forecast = battle.hazards.forecast(battle.enemy);
    const burn = battle.hazards.tickTurn({ label: 'player' });
    expect(burn.totalDamage).toBe(forecast);
    expect(battle.enemy.health).toBeLessThan(before + zone.damagePerTurn);

    for (let turn = 1; turn < payloadOf(ammo, 'hazard').turns; turn += 1) {
      battle.hazards.tickTurn({ label: `turn-${turn}` });
    }
    expect(battle.hazards.zones).toHaveLength(0);
    expect(battle.events.some((event) => event.type === 'hazard:expired')).toBe(true);
  });
});