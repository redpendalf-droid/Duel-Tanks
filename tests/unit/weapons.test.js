import { describe, expect, it } from 'vitest';
import { directionFromAngles, simulateShot } from '../../src/gameplay/Ballistics.js';
import { AMMO } from '../../src/gameplay/AmmoCatalog.js';
import { createContext, createHeightfield, createTank } from './helpers.js';

const flat = () => createHeightfield({ ground: 0, ridge: 0 });
const bumpy = () => createHeightfield({ ground: 0, ridge: 6, ridgeAt: -12, ridgeWidth: 6 });

function shotFor(ammo, { position = { x: -50, y: 1.2, z: 0 }, elevation = 18, speed = 46 } = {}) {
  return { position, direction: directionFromAngles(elevation, 0, 1), speed, ammo };
}

const kinds = (result) => result.segments.map((segment) => segment.kind);

describe('ricochet behavior', () => {
  it('reflects off the ground instead of detonating on the first contact', () => {
    const context = createContext([], flat());
    const plain = simulateShot({ shot: shotFor(AMMO.standard), context, collect: true });
    const bounced = simulateShot({ shot: shotFor(AMMO.ricochet), context, collect: true });
    expect(kinds(plain)).toEqual(['ballistic']);
    expect(kinds(bounced).length).toBe(AMMO.ricochet.bounce.count + 1);
    expect(bounced.impacts[0].point.x).toBeGreaterThan(plain.impacts[0].point.x + 10);
  });

  it('clears a crest that stops a plain shell', () => {
    const context = createContext([], bumpy());
    const plain = simulateShot({ shot: shotFor(AMMO.standard), context, collect: false });
    const bounced = simulateShot({ shot: shotFor(AMMO.ricochet), context, collect: false });
    expect(plain.impacts[0].point.x).toBeLessThan(-12);
    expect(bounced.impacts[0].point.x).toBeGreaterThan(plain.impacts[0].point.x);
  });

  it('is bit-for-bit repeatable', () => {
    const context = createContext([], flat());
    const first = simulateShot({ shot: shotFor(AMMO.ricochet), context, collect: true, sampleEvery: 1 });
    const second = simulateShot({ shot: shotFor(AMMO.ricochet), context, collect: true, sampleEvery: 1 });
    expect(first.duration).toBe(second.duration);
    expect(first.trajectory).toEqual(second.trajectory);
    expect(first.segments.map((segment) => segment.trajectory.length)).toEqual(
      second.segments.map((segment) => segment.trajectory.length),
    );
  });

  it('detonates immediately when the catalog grants no bounces', () => {
    const context = createContext([], flat());
    const noBounce = { ...AMMO.ricochet, bounce: { ...AMMO.ricochet.bounce, count: 0 } };
    const result = simulateShot({ shot: shotFor(noBounce), context, collect: true });
    expect(kinds(result)).toEqual(['ballistic']);
    expect(result.impacts).toHaveLength(1);
  });
});

describe('rolling behavior', () => {
  it('rolls along the surface and stops when the budget runs out', () => {
    const context = createContext([], flat());
    const plain = simulateShot({ shot: shotFor(AMMO.standard), context, collect: false });
    const rolled = simulateShot({ shot: shotFor(AMMO.roller), context, collect: true });
    expect(kinds(rolled)).toEqual(['ballistic', 'rolling']);
    expect(rolled.impacts[0].rolled).toBe(true);
    const landing = rolled.segments[0].trajectory[rolled.segments[0].trajectory.length - 1];
    expect(rolled.impacts[0].point.x - landing.x).toBeGreaterThan(5);
    expect(rolled.impacts[0].point.x).toBeLessThan(rolled.impacts[0].point.x + AMMO.roller.roll.distance + 1);
    expect(rolled.impacts[0].point.x).toBeGreaterThan(plain.impacts[0].point.x);
  });

  it('spends no more than its distance budget after landing', () => {
    const context = createContext([], flat());
    const result = simulateShot({ shot: shotFor(AMMO.roller, { elevation: 12 }), context, collect: true });
    const landing = result.segments[0].trajectory[result.segments[0].trajectory.length - 1];
    expect(result.impacts[0].point.x - landing.x).toBeLessThanOrEqual(AMMO.roller.roll.distance + 1);
  });

  it('detonates on a tank it rolls into', () => {
    const target = createTank({ id: 'enemy', x: 0, width: 4, height: 4 });
    const context = createContext([target], flat());
    const result = simulateShot({ shot: shotFor(AMMO.roller, { elevation: 12 }), context, collect: true });
    expect(kinds(result)).toEqual(['ballistic', 'rolling']);
    expect(result.impacts[0].type).toBe('tank');
    expect(result.impacts[0].tankId).toBe('enemy');
    expect(result.impacts[0].rolled).toBe(true);
  });

  it('is bit-for-bit repeatable', () => {
    const context = createContext([], flat());
    const first = simulateShot({ shot: shotFor(AMMO.roller), context, collect: true, sampleEvery: 1 });
    const second = simulateShot({ shot: shotFor(AMMO.roller), context, collect: true, sampleEvery: 1 });
    expect(first.trajectory).toEqual(second.trajectory);
  });
});

describe('digging behavior', () => {
  it('burrows under the surface and detonates below ground', () => {
    const terrain = flat();
    const context = createContext([], terrain);
    const result = simulateShot({ shot: shotFor(AMMO.digger, { elevation: 30 }), context, collect: true });
    expect(kinds(result)).toEqual(['ballistic', 'digging']);
    const impact = result.impacts[0];
    expect(impact.underground).toBe(true);
    expect(impact.type).toBe('terrain');
    expect(impact.point.y).toBeLessThan(terrain.heightAt(impact.point.x, impact.point.z));
  });

  it('travels a bounded distance below the surface', () => {
    const terrain = flat();
    const context = createContext([], terrain);
    const result = simulateShot({ shot: shotFor(AMMO.digger, { elevation: 30 }), context, collect: true });
    const entry = result.segments[0].trajectory[result.segments[0].trajectory.length - 1];
    const distance = Math.hypot(
      result.impacts[0].point.x - entry.x,
      result.impacts[0].point.y - entry.y,
    );
    expect(distance).toBeGreaterThan(1);
    expect(distance).toBeLessThan(AMMO.digger.dig.depth + 3);
  });

  it('is bit-for-bit repeatable', () => {
    const context = createContext([], flat());
    const first = simulateShot({ shot: shotFor(AMMO.digger, { elevation: 30 }), context, collect: true, sampleEvery: 1 });
    const second = simulateShot({ shot: shotFor(AMMO.digger, { elevation: 30 }), context, collect: true, sampleEvery: 1 });
    expect(first.trajectory).toEqual(second.trajectory);
    expect(first.duration).toBe(second.duration);
  });

  it('keeps the whole family of ground phases inside the arena', () => {
    for (const ammo of [AMMO.standard, AMMO.ricochet, AMMO.roller, AMMO.digger]) {
      for (const elevation of [4, 18, 35, 60, 80]) {
        const result = simulateShot({ shot: shotFor(ammo, { elevation }), context: createContext([], flat()), collect: false });
        const point = result.impacts[0]?.point;
        if (!point) continue;
        expect(point.x).toBeGreaterThanOrEqual(-76);
        expect(point.x).toBeLessThanOrEqual(76);
      }
    }
  });
});