/**
 * @typedef {object} WeaponSpec
 * @property {string} id
 * @property {string} name
 * @property {string} code
 * @property {string} delivery
 * @property {string} flight
 * @property {string} trigger
 * @property {readonly object[]} payload
 * @property {object} terrain
 * @property {number} uses
 * @property {{weight: number}} score
 * @property {object} ai
 * @property {object} presentation
 */

/** Exposes the current shell as a spec while retaining its legacy engine fields. */
export function defineWeapon(shell) {
  const terrain = shell.terrain ?? Object.freeze({ mode: 'crater' });
  const payload = [Object.freeze({
    type: 'explosion', damage: shell.damage, radius: shell.blastRadius,
  })];
  if (shell.stages || shell.bombletCount) {
    payload.push(Object.freeze({ type: 'submunitions', stages: shell.stages, count: shell.bombletCount }));
  }
  if (shell.hazard) payload.push(Object.freeze({ type: 'hazard', ...shell.hazard }));
  if (shell.impulse) payload.push(Object.freeze({ type: 'impulse', ...shell.impulse }));

  return Object.freeze({
    ...shell,
    delivery: 'projectile',
    flight: shell.behavior,
    trigger: shell.fuse,
    payload: Object.freeze(payload),
    terrain,
    uses: shell.ammoLimit,
    score: Object.freeze({ weight: shell.scoreWeight }),
    presentation: Object.freeze({
      trail: shell.trail,
      trailColor: shell.trailColor,
      shellColor: shell.shellColor,
      audioProfile: shell.audioProfile,
    }),
  });
}
