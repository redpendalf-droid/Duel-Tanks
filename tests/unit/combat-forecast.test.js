import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import { describe, expect, it } from 'vitest';
import { AMMO_ORDER, getAmmo } from '../../src/gameplay/AmmoCatalog.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { createHeightfield, createTank } from './helpers.js';

const noop = () => {};

/**
 * Flat proving ground. Hulls sit on the surface, the impact is placed by hand,
 * so the forecast and the live explosion can be compared on the same blast.
 */
function makeWorld() {
  const terrain = createHeightfield({ ground: 0, ridge: 0 });
  const shooter = createTank({ id: 'player', x: -46, height: 2.4 });
  const target = createTank({ id: 'enemy', x: 0, z: 0, height: 2.4 });
  const combat = new CombatSystem({
    terrain,
    tanks: [shooter, target],
    effects: { explosion: noop, smoke: noop, trail: noop, airburst: noop, addLight: noop, flame: noop },
    scenery: null,
    bus: { emit: noop },
  });
  return { terrain, shooter, target, combat };
}

function impactAt(x, y, { underground = false, tankId = null } = {}) {
  return {
    point: { x, y, z: 0 },
    type: tankId ? 'tank' : 'terrain',
    tankId,
    stage: 0,
    underground,
  };
}

describe('CombatSystem forecasts', () => {
  it('forecasts the same damage a live explosion deals, for every weapon', () => {
    for (const id of AMMO_ORDER) {
      const { shooter, target, combat } = makeWorld();
      const ammo = getAmmo(id);
      if (!payloadOf(ammo, 'explosion')) continue;
      const impact = impactAt(1.4, 0.4);
      const forecast = combat.estimateVolleyDamage({ impacts: [impact], ammo, targetTank: target });
      const live = combat.resolveExplosion({
        position: impact.point,
        ammo,
        ownerTank: shooter,
        impactType: 'terrain',
      }).totalDamage;
      expect(forecast, id).toBe(live);
      const { damage, radius } = payloadOf(ammo, 'explosion');
      expect(forecast > 0, id).toBe(damage > 0 && radius > 0);
    }
  });

  it('passes the burrow rule on to the damage estimator', () => {
    const { target, combat } = makeWorld();
    const ammo = getAmmo('groundhog');
    const seen = [];
    const original = combat.estimateDamage.bind(combat);
    combat.estimateDamage = (args) => {
      seen.push(args);
      return original(args);
    };
    combat.estimateVolleyDamage({
      impacts: [impactAt(1.4, 0.4), impactAt(1.4, -2.4, { underground: true })],
      ammo,
      targetTank: target,
    });
    // Surface blasts can be shielded by the crest, a shell that detonated
    // under the ground cannot: its own heightfield is no longer in the way.
    expect(seen).toHaveLength(2);
    expect(seen[0].ignoreLineOfSight).toBe(false);
    expect(seen[1].ignoreLineOfSight).toBe(true);
  });

  it('does not shield a burrowed blast behind a crest', () => {
    const { shooter, target, combat } = makeWorld();
    const ammo = getAmmo('groundhog');
    // The hull is behind a crest: flat fire is blocked, the tunnel is not.
    combat.hasLineOfSight = () => false;

    const surface = impactAt(1.4, 0.4);
    const tunnel = impactAt(1.4, -2.4, { underground: true });
    const surfaceForecast = combat.estimateVolleyDamage({ impacts: [surface], ammo, targetTank: target });
    const tunnelForecast = combat.estimateVolleyDamage({ impacts: [tunnel], ammo, targetTank: target });
    const surfaceOpen = combat.estimateDamage({
      position: surface.point,
      ammo,
      targetTank: target,
      ignoreLineOfSight: true,
    });
    const tunnelOpen = combat.estimateDamage({
      position: tunnel.point,
      ammo,
      targetTank: target,
      ignoreLineOfSight: true,
    });
    // Surface fire pays the crest penalty, a burrowed shell does not.
    expect(surfaceForecast).toBeLessThan(surfaceOpen);
    expect(tunnelForecast).toBe(tunnelOpen);

    const surfaceLive = combat.resolveExplosion({
      position: surface.point,
      ammo,
      ownerTank: shooter,
      impactType: 'terrain',
    }).totalDamage;
    const tunnelLive = combat.resolveExplosion({
      position: tunnel.point,
      ammo,
      ownerTank: shooter,
      impactType: 'terrain',
      underground: true,
    }).totalDamage;
    expect(surfaceForecast).toBe(surfaceLive);
    expect(tunnelForecast).toBe(tunnelLive);
  });
});