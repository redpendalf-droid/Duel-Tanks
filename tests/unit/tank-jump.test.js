import { describe, expect, it } from 'vitest';
import { AMMO } from '../../src/gameplay/AmmoCatalog.js';
import { directionFromAngles, simulateShot } from '../../src/gameplay/Ballistics.js';
import { createHeightfield, createTank } from './helpers.js';

function forecast({ power, terrain = createHeightfield({ ground: 0, ridge: 0 }), elevation = 45 } = {}) {
  const owner = createTank({ x: -12, baseY: 0.1 });
  const shot = { ammo: AMMO.jumpjets, direction: directionFromAngles(elevation, 0), power };
  const result = simulateShot({ shot, context: { terrain, tanks: [owner] }, ignoreTankId: owner.id });
  return { result, landing: result.impacts[0], owner };
}

describe('Jump Jets', () => {
  it('starts at the hull and increases landing distance with power', () => {
    const low = forecast({ power: 50 });
    const high = forecast({ power: 100 });
    expect(high.result.trajectory[0]).toEqual({ x: -12, y: 0.1, z: 0 });
    expect(low.landing.point.x).toBeGreaterThan(low.owner.x);
    expect(high.landing.point.x).toBeGreaterThan(low.landing.point.x);
    expect(high.landing.type).toBe('landing');
    expect(high.landing.blocked).toBe(false);
  });

  it('can clear a low wall at full power and lands back at the start if blocked', () => {
    const terrain = createHeightfield({ ground: 0, ridge: 0 });
    terrain.volume = { walls: [{ min: { x: -4, y: 0, z: -8 }, max: { x: -3.5, y: 3, z: 8 } }] };
    expect(forecast({ power: 100, terrain }).landing.point.x).toBeGreaterThan(-3.5);
    const low = forecast({ power: 65, terrain });
    expect(low.landing.blocked).toBe(true);
    expect(low.landing.point).toEqual(low.result.trajectory[0]);
  });
});
