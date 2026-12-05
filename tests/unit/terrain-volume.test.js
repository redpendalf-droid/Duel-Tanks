import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Game } from '../../src/core/Game.js';
import { IDENTITIES } from '../../src/core/GameConfig.js';
import { AMMO } from '../../src/gameplay/AmmoCatalog.js';
import { findCollision, simulateShot } from '../../src/gameplay/Ballistics.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { Terrain } from '../../src/world/Terrain.js';
import { Tank } from '../../src/world/Tank.js';
import { ProjectileSystem } from '../../src/world/ProjectileSystem.js';
import { installCanvasStub } from './helpers.js';

let restore;
beforeEach(() => { restore = installCanvasStub(); });
afterEach(() => { restore(); });

function createBoard() {
  const scene = new THREE.Scene();
  const terrain = new Terrain(scene);
  terrain.heights.fill(8);
  terrain.updateGeometry();
  const tank = new Tank({ scene, terrain, identity: IDENTITIES.player, id: 'player', side: 'player', x: 0, z: 0, facingSign: 1 });
  const effects = { explosion() {}, trail() {}, smoke() {}, muzzleFlash() {}, craterDust() {} };
  const combat = new CombatSystem({ terrain, tanks: [tank], effects, bus: { emit() {} } });
  return { scene, terrain, tank, effects, combat };
}

const point = (x, y, z = 0) => ({ x, y, z });

function fireSegment(terrain, from, to, tanks = []) {
  return findCollision({ previous: from, position: to, time: 0.1 }, { terrain, tanks });
}

function drive(tank, direction) {
  expect(tank.beginStep(direction), `at x=${tank.x}, y=${tank.baseY}, direction=${direction}`).not.toBeNull();
  for (let i = 0; i < 40; i += 1) tank.update(1 / 60);
}

describe('Terrain 2.0 board', () => {
  it('keeps a live Digger tunnel and lets a tank enter it and back out', () => {
    const { scene, terrain, tank, combat, effects } = createBoard();
    const projectiles = new ProjectileSystem({ scene, terrain, tanks: [], combat, effects });
    const shot = { position: point(3, 10), direction: point(1, -0.95), speed: 31, ammo: AMMO.digger };
    const prediction = simulateShot({ shot, context: { terrain, tanks: [] }, collect: true });
    const revision = terrain.revision;
    let volley;
    projectiles.launch({ ownerTank: tank, ammo: AMMO.digger, shot, onComplete: (result) => { volley = result; } });
    for (let i = 0; i < 180 && !volley; i += 1) projectiles.update(1 / 60);
    expect(volley.impacts[0].point).toEqual(prediction.impacts[0].point);
    expect(terrain.revision).toBeGreaterThan(revision);
    expect(terrain.volume.columns.size).toBeGreaterThan(0);
    expect(terrain.volumeGroup.getObjectByName('TunnelInterior')).toBeTruthy();
    drive(tank, 1);
    drive(tank, 1);
    drive(tank, 1);
    drive(tank, 1);
    expect(tank.inTunnel).toBe(true);
    expect(tank.canFire).toBe(true);
    expect(terrain.lineOfSight(point(tank.x, 13), tank.getDamageCenter())).toBe(false);
    expect(fireSegment(terrain, point(tank.x, 13), tank.getDamageCenter(), [tank]).type).toBe('terrain');
    tank.beginTurnMove();
    drive(tank, -1);
    drive(tank, -1);
    drive(tank, -1);
    drive(tank, -1);
    expect(tank.inTunnel).toBe(false);
  });

  it.each(['groundhog', 'worm', 'homingworm'])('matches preview and live travel for %s', (id) => {
    const { scene, terrain, tank, combat, effects } = createBoard();
    const owner = { id: 'enemy', facingSign: 1 };
    const ammo = AMMO[id];
    const projectiles = new ProjectileSystem({ scene, terrain, tanks: [tank], combat, effects });
    let wall;
    let shot;
    if (id === 'groundhog') {
      wall = terrain.raiseWall(-6, 0, 6, 1.5, 8);
      terrain.raiseWall(14, 0, 6, 1.5, 8);
      shot = { position: point(-9, 11), direction: point(1, 0), speed: 28, ammo };
    } else {
      if (id === 'homingworm') {
        terrain.bury(tank);
        tank.settle(0, true);
        expect(tank.buried).toBe(true);
      } else {
        terrain.carveTunnel([point(-7, 7)], 1.5, { height: 1.5 });
        expect(terrain.isSolid(-7, 7, 0)).toBe(false);
      }
      shot = { position: point(-13, 9), direction: point(1, -0.5), speed: 22, ammo };
    }
    const targetPoint = tank.getDamageCenter();
    const revision = terrain.revision;
    const preview = simulateShot({ shot, context: { terrain, tanks: [tank] }, targetPoint, sampleEvery: 1 });
    expect(terrain.revision).toBe(revision);
    const digging = preview.segments.find((segment) => segment.kind === 'digging').trajectory;
    if (id === 'groundhog') {
      expect(preview.impacts[0]).toMatchObject({ emerged: true, underground: false });
      expect(preview.impacts[0].point.x).toBeGreaterThan(wall.max.x);
    } else if (id === 'worm') {
      expect(preview.impacts[0]).toMatchObject({ emerged: true });
      expect(Math.min(...digging.map((p) => p.y))).toBeLessThan(digging[0].y);
      expect(digging.at(-1).y).toBeGreaterThan(digging.at(-2).y);
    } else {
      expect(preview.impacts[0]).toMatchObject({ type: 'tank', tankId: tank.id, underground: true });
      expect(digging.at(-1).x).toBe(digging.at(-2).x);
      const miss = simulateShot({ shot, context: { terrain, tanks: [] }, targetPoint: point(tank.x, targetPoint.y, 8) });
      expect(miss.impacts[0].point.x).toBeGreaterThan(tank.x + ammo.triggerOptions.radius);
    }
    const damage = combat.estimateVolleyDamage({ impacts: preview.impacts, ammo, targetTank: tank });
    let volley;
    projectiles.launch({ ownerTank: owner, ammo, shot, targetPoint, onComplete: (result) => { volley = result; } });
    for (let i = 0; i < 180 && !volley; i += 1) projectiles.update(1 / 60);
    expect(volley.impacts[0].point).toEqual(preview.impacts[0].point);
    expect(volley.impacts[0].summary.totalDamage).toBe(damage);
    expect(volley.impacts[0].summary.terrainEffect).toBe(ammo.terrain.label);
    expect(terrain.revision).toBeGreaterThan(revision);
    if (id === 'groundhog') expect(terrain.volume.walls.map(({ min }) => min.x)).toEqual([13.25]);
    if (id === 'homingworm') expect(damage).toBeGreaterThan(0);
  });

  it('burying a tank blocks its cannon, and Mountain Mover opens a cavity without scoring', () => {
    const { terrain, tank, combat } = createBoard();
    const initialY = tank.baseY;
    combat.resolveExplosion({ position: point(0, 8), ammo: AMMO.builder });
    tank.settle(0, true);
    expect(tank.buried).toBe(true);
    expect(tank.baseY).toBe(initialY);
    expect(tank.canFire).toBe(false);
    expect(tank.stepOptions()).toEqual({ backward: false, forward: false });
    const result = combat.resolveExplosion({ position: point(0, terrain.heightAt(0, 0)), ammo: AMMO.mountainmover });
    tank.settle(0, true);
    expect(result.totalDamage).toBe(0);
    expect(tank.buried).toBe(false);
    expect(tank.canFire).toBe(true);
  });

  it('cuts a trench along the horizontal impact velocity and removes a tank-sized mound', () => {
    const { terrain, tank, combat } = createBoard();
    terrain.bury(tank);
    tank.settle(0, true);
    expect(tank.buried).toBe(true);
    const before = terrain.heightAt(0, 7);
    const beside = terrain.heightAt(7, 0);
    const behind = terrain.heightAt(0, -7);
    const result = combat.resolveExplosion({
      position: point(0, terrain.heightAt(0, 0)), ammo: AMMO.dirtmover, impactVelocity: point(0, -8, 25),
    });
    tank.settle(0, true);
    expect(result.totalDamage).toBe(0);
    expect(tank.canFire).toBe(true);
    expect(terrain.heightAt(0, 7)).toBeLessThan(before - 3);
    expect(terrain.heightAt(7, 0)).toBe(beside);
    expect(terrain.heightAt(0, -7)).toBe(behind);
  });

  it('sinks a tank into the Pile Driver pit with a small direct hit', () => {
    const { terrain, tank, combat } = createBoard();
    const initialY = tank.baseY;
    const result = combat.resolveExplosion({ position: point(0, 8), ammo: AMMO.piledriver, directTankId: tank.id });
    tank.settle(0, true);
    expect(tank.baseY).toBeLessThan(initialY - 4);
    expect(tank.buried).toBe(false);
    expect(terrain.heightAt(0, 0)).toBeCloseTo(terrain.heightAt(1.5, 0), 1);
    expect(terrain.heightAt(7, 0)).toBe(8);
    expect(result.totalDamage).toBeGreaterThan(0);
    expect(result.totalDamage).toBeLessThan(15);
  });

  it('raises both arms of Dirt Slinger around an open centre and buries the tank at the vertex', () => {
    const { terrain, tank, combat } = createBoard();
    const result = combat.resolveExplosion({ position: point(0, 8), ammo: AMMO.dirtslinger });
    tank.settle(0, true);
    expect(result.totalDamage).toBe(0);
    expect(tank.buried).toBe(true);
    expect(terrain.heightAt(9, 7)).toBeGreaterThan(12);
    expect(terrain.heightAt(9, -7)).toBeGreaterThan(12);
    expect(terrain.heightAt(9, 0)).toBe(8);
  });

  it('excavates as a turn action and resolves with no shot or ammo consumed', () => {
    const { terrain, tank } = createBoard();
    terrain.bury(tank);
    tank.settle(0, true);
    const scheduled = [];
    const game = Object.assign(Object.create(Game.prototype), {
      state: 'player_aim', player: tank, timers: [], canPlayerAct: () => true,
      selectedAmmo: 'standard', stats: { playerShots: 0 },
      world: { terrain, preview: { hide() {} } }, hud: { setPhase() {}, showBanner() {} },
      syncHud() {}, schedule: (_, action) => scheduled.push(action),
    });
    game.firePlayer();
    expect(game.state).toBe('resolving');
    expect(scheduled).toHaveLength(1);
    expect(game.stats.playerShots).toBe(0);
    expect(tank.canFire).toBe(true);
  });

  it('Magic Wall blocks movement, sight and fast shells until cleared, and reset restores the board', () => {
    const { terrain, tank, combat } = createBoard();
    const from = point(0, 10);
    const to = point(9, 10);
    expect(terrain.lineOfSight(from, to)).toBe(true);
    combat.resolveExplosion({ position: point(5, 8), ammo: AMMO.magicwall });
    expect(terrain.volumeGroup.getObjectByName('TerrainWall')).toBeTruthy();
    expect(terrain.materialAt(5, 10, 0)).toBe('rock');
    expect(terrain.lineOfSight(from, to)).toBe(false);
    expect(fireSegment(terrain, from, to)).toMatchObject({ wall: true, point: point(4.625, 10) });
    expect(tank.canStep(1)).toBe(false);
    expect(combat.resolveExplosion({ position: point(5, 15), ammo: AMMO.mountainmover }).totalDamage).toBe(0);
    expect(terrain.lineOfSight(from, to)).toBe(true);
    terrain.raiseWall(5, 0, 7);
    terrain.reset();
    expect(terrain.volume.columns.size).toBe(0);
    expect(terrain.volume.walls).toHaveLength(0);
    expect(terrain.volumeGroup.children).toHaveLength(0);
  });

  it('keeps separate voids, allows shots through a tunnel and fills it locally on collapse', () => {
    const { terrain } = createBoard();
    terrain.carveTunnel([point(-8, 1), point(8, 1)], 2, { height: 2 });
    terrain.carveTunnel([point(-8, 5), point(8, 5)], 2, { height: 2 });
    expect(terrain.volume.voids(0, 0)).toEqual([[0, 2], [4, 6]]);
    expect(terrain.materialAt(0, 3, 0)).toBe('earth');
    expect(terrain.materialAt(0, 5, 0)).toBeNull();
    expect(terrain.lineOfSight(point(-7, 5), point(7, 5))).toBe(true);
    expect(fireSegment(terrain, point(-7, 5), point(7, 5))).toBeNull();
    const revision = terrain.revision;
    expect(terrain.collapse(point(0, 5), 2)).toBe(true);
    expect(terrain.revision).toBeGreaterThan(revision);
    expect(terrain.lineOfSight(point(-7, 5), point(7, 5))).toBe(false);
    expect(terrain.lineOfSight(point(-7, 1), point(7, 1))).toBe(true);
  });
});
