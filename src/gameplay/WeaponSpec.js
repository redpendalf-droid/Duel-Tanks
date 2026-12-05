import { BALLISTICS } from '../core/GameConfig.js';

/**
 * @typedef {object} WeaponSpec
 * @property {string} id
 * @property {string} name
 * @property {string} code
 * @property {'projectile'|'barrage'|'hitscan'|'self'} delivery
 * @property {'ballistic'|'straight'|'terrain-follow'|'guided'|'tunnel'|'skip'} flight
 * @property {'impact'|'apex'|'proximity'|'over-target'|'under-target'} trigger
 * @property {{radius?: number, armTime?: number, clearance?: number, verticalSpeed?: number, beam?: boolean, acquire?: 'opponents'}} [triggerOptions]
 * @property {{minElevation?: number}} [aim]
 * @property {{count?: number, interval?: number, elevationSpread?: number, azimuthSpread?: number, range?: number}} [launch]
 * @property {readonly object[]} payload
 * @property {object} terrain
 * @property {number} uses
 * @property {{weight: number}} score
 * @property {object} ai
 * @property {object} presentation
 */

export function minAimElevation(ammo) {
  return ammo?.aim?.minElevation ?? BALLISTICS.minElevation;
}

export function payloadOf(ammo, type) {
  return ammo?.payload?.find((entry) => entry.type === type);
}

export function defineWeapon(spec) {
  return freezeData({
    delivery: 'projectile',
    flight: 'ballistic',
    trigger: 'impact',
    terrain: { mode: 'crater' },
    ...spec,
  });
}

function freezeData(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeData(child);
    Object.freeze(value);
  }
  return value;
}
