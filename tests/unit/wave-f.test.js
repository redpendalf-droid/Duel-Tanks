import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BALLISTICS, PREVIEW, WORLD } from '../../src/core/GameConfig.js';
import { AMMO_ORDER, HAND_POOL, getAmmo } from '../../src/gameplay/AmmoCatalog.js';
import { simulateShot } from '../../src/gameplay/Ballistics.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import { ProjectileSystem } from '../../src/world/ProjectileSystem.js';
import { createHeightfield, createTank, installCanvasStub } from './helpers.js';

const noop = () => {};
let restoreCanvas;
beforeAll(() => { restoreCanvas = installCanvasStub(); });
afterAll(() => restoreCanvas());

function makeWorld({ terrain = createHeightfield({ ground: 0, ridge: 0 }), targets = [] } = {}) {
  const shooter = createTank({ x: -30 });
  const tanks = [shooter, ...targets];
  return { terrain, tanks, shooter };
}

function drop(id, overrides = {}) {
  return {
    ammo: getAmmo(id), position: { x: 0, y: 4, z: 0 },
    direction: { x: 0, y: -1, z: 0 }, speed: 12,
    ...overrides,
  };
}

function preview(context, shot, options) {
  return simulateShot({ shot, context, ignoreTankId: context.shooter.id, sampleEvery: 1, ...options });
}

function live(context, shot, dt = BALLISTICS.fixedStep) {
  const hailBurst = vi.fn();
  const effects = { airburst: noop, trail: noop, smoke: noop, explosion: noop, addLight: noop, hailBurst };
  const combat = new CombatSystem({ ...context, effects, bus: { emit: noop } });
  const system = new ProjectileSystem({ ...context, scene: new THREE.Scene(), effects, combat });
  const contacts = [];
  const volley = system.launch({
    shot, ammo: shot.ammo, ownerTank: context.shooter,
    onImpact: (impact, current) => contacts.push({ impact, step: current.elapsedSteps }),
  });
  let gap = false;
  for (let i = 0; i < 2200 && !volley.done; i += 1) {
    system.update(dt);
    if (!volley.done && !volley.projectiles.size) {
      gap = true;
      expect(combat.activeVolleys.has(volley)).toBe(true);
      expect(system.getActiveCount()).toBeGreaterThan(0);
    }
  }
  expect(volley.done).toBe(true);
  expect(combat.activeVolleys.has(volley)).toBe(false);
  expect(system.getActiveCount()).toBe(0);
  system.dispose();
  return { contacts, gap, hailBurst };
}

function impactKey({ point, type, time, stage, tankId, scheduled }) {
  return JSON.stringify([point.x, point.y, point.z, type, time, stage, tankId ?? null, Boolean(scheduled)]);
}

function pointsMatch(prediction, contacts) {
  expect(contacts.map(({ impact }) => impactKey(impact)).sort()).toEqual(prediction.impacts.map(impactKey).sort());
}

describe('Wave F area rounds', () => {
  it('includes all the area rounds in practice and the hand pool', () => {
    for (const id of ['napalm', 'hailstorm', 'chainreaction', 'pineapple', 'crazyivan', 'spider']) {
      expect(AMMO_ORDER).toContain(id);
      expect(HAND_POOL).toContain(id);
    }
  });

  it('keeps Hail Storm gameplay pellets bounded, previewable, and bouncing on the ground', () => {
    const terrain = createHeightfield({ ground: 0, ridge: -3, ridgeWidth: 10 });
    const context = makeWorld({ terrain });
    const shot = drop('hailstorm');
    const stage = payloadOf(shot.ammo, 'submunitions').stages[0];
    const prediction = preview(context, shot);
    expect(prediction.bombletPaths).toHaveLength(stage.count);
    expect(stage.count + 1).toBeLessThanOrEqual(PREVIEW.pathPool);
    expect(prediction.impacts).toHaveLength(stage.count);
    expect(prediction.impacts.length).toBeLessThanOrEqual(PREVIEW.markerPool);
    for (const { segments, impact } of prediction.bombletPaths) {
      expect(segments).toHaveLength(stage.bounce.count + 1);
      expect(impact.point.y).toBeCloseTo(terrain.heightAt(impact.point.x, impact.point.z), 3);
      expect(Math.hypot(impact.point.x, impact.point.z)).toBeGreaterThan(5);
    }
    const { contacts, hailBurst } = live(context, shot);
    pointsMatch(prediction, contacts);
    expect(hailBurst).toHaveBeenCalledOnce();
    expect(contacts.every(({ impact }) => impact.bounces === stage.bounce.count)).toBe(true);
  });

  it('resolves Chain Reaction on its forecast ticks and leaves its volley active between blasts', () => {
    const target = createTank({ id: 'enemy', x: 2, z: 0 });
    const context = makeWorld({ targets: [target] });
    const shot = drop('chainreaction', { seed: 55 });
    const prediction = preview(context, shot);
    const forecast = new CombatSystem({ ...context }).estimateVolleyDamage({
      impacts: prediction.impacts, ammo: shot.ammo, targetTank: target,
    });
    expect(forecast).toBeGreaterThan(0);
    expect(preview(context, shot, { collect: false }).impacts).toEqual(prediction.impacts);
    expect(preview(context, { ...shot, seed: 56 }).impacts).not.toEqual(prediction.impacts);
    const { contacts, gap } = live(context, shot, BALLISTICS.fixedStep * 4);
    const tuning = payloadOf(shot.ammo, 'scheduled-impacts');
    expect(contacts).toHaveLength(tuning.count + 1);
    expect(contacts[0].impact.scheduled).toBeUndefined();
    expect(gap).toBe(true);
    pointsMatch(prediction, contacts);
    expect(contacts.reduce((damage, { impact }) => damage + impact.summary.totalDamage, 0)).toBe(forecast);
    for (let i = 1; i < contacts.length; i += 1) {
      const { step, impact } = contacts[i];
      expect(impact.scheduled).toBe(true);
      expect(step).toBeGreaterThan(contacts[i - 1].step);
      expect(step * BALLISTICS.fixedStep).toBeCloseTo(impact.time, 12);
      expect(Math.hypot(impact.point.x, impact.point.z)).toBeLessThanOrEqual(tuning.radius);
    }
    expect(prediction.duration).toBeCloseTo(contacts.at(-1).step * BALLISTICS.fixedStep, 12);
    expect(context.terrain.craterCount).toBe(0);
  });

  it('keeps the seeded Chain Reaction footprint within the arena', () => {
    const context = makeWorld();
    const shot = drop('chainreaction', { position: { x: WORLD.maxX - 1, y: 4, z: 0 }, seed: 55 });
    const prediction = preview(context, shot);
    const count = payloadOf(shot.ammo, 'scheduled-impacts').count;
    expect(prediction.impacts.length).toBeGreaterThan(1);
    expect(prediction.impacts.length).toBeLessThan(count + 1);
    expect(prediction.impacts.every(({ point }) => point.x < WORLD.maxX)).toBe(true);
    pointsMatch(prediction, live(context, shot).contacts);
  });

  it.each(['pineapple', 'crazyivan', 'spider'])('bursts %s near a living opponent without an explicit target point', (id) => {
    const enemy = createTank({ id: 'enemy', x: 2, z: 3 });
    const dead = createTank({ id: 'dead', x: -10 });
    dead.alive = false;
    const context = makeWorld({ targets: [dead, enemy] });
    const shot = drop(id, {
      position: { x: -22, y: 2.2, z: 0 }, direction: { x: 1, y: 0, z: 0 }, speed: 42, gravity: 0,
    });
    const prediction = preview(context, shot, { targetPoint: dead.getDamageCenter() });
    expect(prediction.splitPoint.x).toBeGreaterThan(dead.x);
    const center = enemy.getDamageCenter();
    expect(Math.hypot(prediction.splitPoint.x - center.x, prediction.splitPoint.y - center.y, center.z))
      .toBeCloseTo(shot.ammo.triggerOptions.radius, 10);
    expect(prediction.bombletPaths).toHaveLength(payloadOf(shot.ammo, 'submunitions').stages[0].count);
    pointsMatch(prediction, live(context, shot).contacts);
  });

  it('uses contact fallback and a seed to vary Crazy Ivan fragments', () => {
    const context = makeWorld();
    const shot = drop('crazyivan', { seed: 23 });
    const prediction = preview(context, shot);
    expect(prediction.splitPoint.y).toBeCloseTo(0, 3);
    expect(prediction).toEqual(preview(context, shot));
    expect(preview(context, { ...shot, seed: 24 }).impacts).not.toEqual(prediction.impacts);
    pointsMatch(prediction, live(context, shot).contacts);
  });

  it('orients Spider toward the nearest living opponent in both axes', () => {
    const east = createTank({ id: 'east', x: 12 });
    const north = createTank({ id: 'north', x: 0, z: 4 });
    const context = makeWorld({ targets: [east, north] });
    const shot = drop('spider');
    const northward = preview(context, shot, { targetPoint: east.getDamageCenter() });
    const headings = (result) => result.bombletPaths.map(({ trajectory: [start, next] }) => ({
      x: next.x - start.x, z: next.z - start.z,
    }));
    expect(headings(northward).every(({ x, z }) => z > Math.abs(x))).toBe(true);
    north.alive = false;
    const eastward = preview(context, shot);
    expect(headings(eastward).every(({ x, z }) => x > Math.abs(z))).toBe(true);
  });
});
