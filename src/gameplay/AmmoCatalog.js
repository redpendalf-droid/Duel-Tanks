/**
 * Ammunition definitions. All ballistics, damage and behaviour data live here
 * so the trajectory preview, the AI and combat resolution use a single source
 * of truth.
 *
 * Behaviour is declared with data, never with `id` or `kind` checks scattered
 * through gameplay code:
 *   behavior    – which phase engine drives the shell (see Ballistics.js);
 *                 `kind` is kept as a legacy alias for `behavior`.
 *   fuse        – `impact` detonates on contact, `apex` detonates in the air at
 *                 the top of the arc and is a dud if it lands before that.
 *   trail       – presentation tuning read by ProjectileSystem and Game.
 *   scoreWeight – points multiplier in the classic "10 volleys" mode.
 *   ammoLimit   – rounds per hand; Infinity means the shell never runs out.
 */
export const AMMO = Object.freeze({
  standard: Object.freeze({
    id: 'standard',
    kind: 'standard',
    behavior: 'ballistic',
    fuse: 'impact',
    name: 'ОБЫЧНЫЙ',
    code: 'AP-42',
    description: 'Сбалансированный снаряд. Прямое попадание наносит высокий урон.',
    damage: 36,
    blastRadius: 5.0,
    craterRadius: 3.7,
    craterDepth: 1.25,
    speedFactor: 1,
    gravityScale: 1,
    projectileScale: 1,
    trailColor: 0xffd27a,
    shellColor: 0xffb347,
    uiColor: '#ffd27a',
    ammoLimit: Infinity,
    scoreWeight: 1,
    audioProfile: 'standard',
    trail: Object.freeze({ sampleThreshold: 1.1, smokeEvery: 0, flashScale: 1, shakeScale: 0.16 }),
    stats: Object.freeze({ damage: 36 }),
  }),
  heavy: Object.freeze({
    id: 'heavy',
    kind: 'heavy',
    behavior: 'ballistic',
    fuse: 'impact',
    name: 'ТЯЖЁЛЫЙ',
    code: 'HE-88',
    description: 'Тяжёлый фугас. Огромная воронка и серьёзный урон по площади.',
    damage: 55,
    blastRadius: 7.4,
    craterRadius: 5.8,
    craterDepth: 2.7,
    speedFactor: 0.9,
    gravityScale: 1.02,
    projectileScale: 1.45,
    trailColor: 0xff935c,
    shellColor: 0xff7845,
    uiColor: '#ff935c',
    ammoLimit: 3,
    scoreWeight: 1.05,
    audioProfile: 'heavy',
    trail: Object.freeze({ sampleThreshold: 1.5, smokeEvery: 3, flashScale: 1.35, shakeScale: 0.26 }),
    stats: Object.freeze({ damage: 55 }),
  }),
  cluster: Object.freeze({
    id: 'cluster',
    kind: 'cluster',
    behavior: 'staged',
    fuse: 'apex',
    name: 'КАССЕТНЫЙ',
    code: 'CL-9',
    description: 'Разбрасывает пять суббоеприпасов в верхней точке траектории.',
    damage: 8,
    blastRadius: 3.8,
    craterRadius: 2.2,
    craterDepth: 0.7,
    speedFactor: 0.97,
    gravityScale: 1,
    projectileScale: 1.05,
    trailColor: 0x9df7e4,
    shellColor: 0x7bf0d6,
    uiColor: '#9df7e4',
    ammoLimit: 2,
    bombletCount: 5,
    scoreWeight: 1.1,
    audioProfile: 'cluster',
    trail: Object.freeze({ sampleThreshold: 1.1, smokeEvery: 0, flashScale: 0.9, shakeScale: 0.16 }),
    stats: Object.freeze({ damage: 40 }),
  }),
});

export const AMMO_ORDER = Object.freeze(['standard', 'heavy', 'cluster']);

export const AMMO_LIST = AMMO_ORDER.map((id) => AMMO[id]);

/** Fresh inventory for the given shell ids, keyed by id as `Tank` expects. */
export function createAmmoInventory(ids = AMMO_ORDER) {
  const inventory = {};
  for (const id of ids) inventory[id] = getAmmo(id).ammoLimit;
  return inventory;
}

export function powerToSpeed(power, ammo, config) {
  const normalized = Math.min(1, Math.max(0, (power - config.minPower) / (config.maxPower - config.minPower)));
  return (config.baseSpeed + normalized * (config.maxPower - config.minPower) * config.speedPerPower) * ammo.speedFactor;
}

export function getAmmo(id) {
  return AMMO[id] ?? AMMO.standard;
}