import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AI, BALLISTICS, IDENTITIES, MOVE, WORLD } from '../../src/core/GameConfig.js';
import { AIController } from '../../src/gameplay/AIController.js';
import { AMMO, powerToSpeed } from '../../src/gameplay/AmmoCatalog.js';
import { minAimElevation } from '../../src/gameplay/WeaponSpec.js';
import { Game } from '../../src/core/Game.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { HazardSystem } from '../../src/gameplay/HazardSystem.js';
import { ProjectileSystem } from '../../src/world/ProjectileSystem.js';
import { Tank } from '../../src/world/Tank.js';
import { Terrain } from '../../src/world/Terrain.js';
import { installCanvasStub } from './helpers.js';

let restore;
beforeEach(() => { restore = installCanvasStub(); });
afterEach(() => { restore(); });

const classic = { scored: true, remaining: 6, ahead: true };
const duel = { scored: false, remaining: Infinity, ahead: false };
const noop = () => {};
const effects = new Proxy({}, { get: () => noop });

function board(hand, { targetX = 28, health = 120 } = {}) {
  const scene = new THREE.Scene();
  const terrain = new Terrain(scene);
  terrain.heights.fill(8);
  terrain.updateGeometry();
  const tank = (id, x, facingSign) => new Tank({ scene, terrain, identity: IDENTITIES[id], id, side: id, x, z: 0, facingSign });
  const shooter = tank('enemy', -28, 1);
  const target = tank('player', targetX, -1);
  shooter.health = health;
  shooter.hand = hand;
  shooter.inventory = Object.fromEntries(hand.map((id) => [id, 1]));
  shooter.opponents = [target];
  const tanks = [shooter, target];
  const bus = { emit: noop };
  const combat = new CombatSystem({ terrain, tanks, bus, effects });
  const hazards = new HazardSystem({ scene, terrain, tanks, combat, effects, bus });
  const ai = new AIController({ shooter, target, terrain, combat, hazards, tanks });
  const projectiles = new ProjectileSystem({ scene, terrain, tanks, combat, effects });
  return { terrain, shooter, target, ai, hazards, projectiles };
}

function shotPlan(ai, tactics) {
  let plan = ai.planShot({ tactics });
  for (let frame = 0; plan.truncated && frame < 200; frame += 1) plan = ai.resumePlanning();
  expect(plan.truncated).toBe(false);
  return plan;
}

function fire({ shooter, projectiles }, plan) {
  const ammo = AMMO[plan.ammoId];
  const shot = {
    position: null, direction: null, gravity: WORLD.gravity, ammo, power: plan.power,
    speed: powerToSpeed(plan.power, ammo, BALLISTICS),
  };
  shooter.setAim(plan.elevation, plan.azimuth, true, minAimElevation(ammo));
  const muzzle = shooter.getMuzzleState();
  shot.position = muzzle.origin;
  shot.direction = muzzle.direction;
  let volley;
  projectiles.launch({ ownerTank: shooter, ammo, shot, onComplete: (result) => { volley = result; } });
  for (let i = 0; i < 600 && !volley; i += 1) projectiles.update(1 / 60);
  expect(volley).toBeTruthy();
}

describe('tactical enemy turn', () => {
  it('excavates a buried hull through the normal turn handler without consuming a round', () => {
    const { terrain, shooter, ai } = board(['standard']);
    terrain.bury(shooter);
    shooter.settle(0, true);
    expect(shooter.buried).toBe(true);
    const game = {
      state: 'enemy_thinking', enemy: shooter, ai, enemyTactics: () => classic,
      excavateTurn: Game.prototype.excavateTurn, world: { terrain, preview: { hide: noop } },
      hud: { setPhase: noop, showBanner: noop }, clearTimers: noop, syncHud: noop, schedule: noop,
    };
    Game.prototype.beginEnemyManeuver.call(game);
    expect(game.state).toBe('resolving');
    expect(shooter.buried).toBe(false);
    expect(shooter.inventory.standard).toBe(1);
  });

  it('buries the opponent with a planned mound', () => {
    const world = board(['builder', 'digger'], { health: 24, targetX: 21 });
    const plan = shotPlan(world.ai, duel);
    expect(plan.tactic, JSON.stringify(plan)).toBe('bury');
    fire(world, plan);
    world.target.settle(0, true);
    expect(world.target.buried).toBe(true);
  });

  it('places a wall between the two hulls when defending', () => {
    const world = board(['magicwall', 'standard'], { health: 24 });
    const plan = shotPlan(world.ai, duel);
    expect(plan.tactic).toBe('wall');
    fire(world, plan);
    expect(world.terrain.firstWallHit(world.shooter.getDamageCenter(), world.target.getDamageCenter())).not.toBeNull();
  });

  it('drills a reachable tunnel with a planned shot', () => {
    const world = board(['digger']);
    const { terrain, shooter } = world;
    const plan = shotPlan(world.ai, classic);
    expect(plan.tactic).toBe('tunnel');
    fire(world, plan);
    expect(terrain.volume.columns.size).toBeGreaterThan(0);
    for (let step = 0; step < 3 && !shooter.inTunnel; step += 1) {
      expect(shooter.beginStep(1)).toBeTruthy();
      for (let frame = 0; frame < 40; frame += 1) shooter.update(1 / 60);
    }
    expect(shooter.inTunnel, JSON.stringify({ plan, x: shooter.x, y: shooter.baseY, support: terrain.tankSupport(shooter.x, shooter.z, shooter.baseY) })).toBe(true);
  });

  it('moves out of fire using a legal step and keeps the live hull untouched during planning', () => {
    const { terrain, shooter, hazards, ai } = board(['standard', 'napalm']);
    hazards.spawn({ position: shooter.getDamageCenter(), ammo: AMMO.napalm, ownerTank: shooter });
    // Block the forward step, leaving the backward step as the only escape.
    terrain.raiseWall(shooter.x + MOVE.stepDistance, shooter.z, 8);
    const snapshots = () => [shooter.x, shooter.baseY, shooter.moveSteps, { ...shooter.aim }, terrain.revision];
    const before = snapshots();
    let plan = ai.startTurn(classic, 0);
    expect(plan.truncated).toBe(true);
    for (let frame = 0; plan.truncated && frame < 200; frame += 1) plan = ai.resumeTurn();
    expect(plan).toMatchObject({ action: 'move', direction: -1, truncated: false });
    expect(snapshots()).toEqual(before);
    expect(shooter.beginStep(plan.direction)).toBeTruthy();
    for (let i = 0; i < 40; i += 1) shooter.update(1 / 60);
    expect(shooter.moveSteps).toBe(before[2] - 1);
  });

  it('uses duel finishing and abandons ammunition economy on the final scored volley', () => {
    const { ai, shooter, target } = board(['standard', 'heavy']);
    target.health = 20;
    const position = { shooter };
    const candidates = [{ ammoId: 'standard', score: 40, damage: 17 }, { ammoId: 'heavy', score: 42, damage: 25 }];
    expect(ai.chooseAmmo(candidates, ai.tacticalSituation(position, duel)).ammoId).toBe('heavy');
    expect(ai.chooseAmmo(candidates, ai.tacticalSituation(position, classic)).ammoId).toBe('standard');
    expect(ai.chooseAmmo(candidates, ai.tacticalSituation(position, { ...classic, remaining: 1 })).ammoId).toBe('heavy');
    expect(ai.cache.size).toBeLessThanOrEqual(AI.cacheLimit);
  });
});
