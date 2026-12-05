/**
 * Ammunition definitions. All ballistics and damage values live here so the
 * trajectory preview, AI and combat resolution use a single source of truth.
 */
export const AMMO = Object.freeze({
  standard: Object.freeze({
    id: 'standard',
    kind: 'standard',
    name: 'ОБЫЧНЫЙ',
    code: 'AP-42',
    subtitle: 'Бронебойно-осколочный',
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
    accent: '#ffd27a',
    stats: { damage: 36, radius: 48, speed: 84 },
  }),
  heavy: Object.freeze({
    id: 'heavy',
    kind: 'heavy',
    name: 'ТЯЖЁЛЫЙ',
    code: 'HE-88',
    subtitle: 'Фугасный, большой радиус',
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
    accent: '#ff935c',
    stats: { damage: 55, radius: 82, speed: 64 },
  }),
  cluster: Object.freeze({
    id: 'cluster',
    kind: 'cluster',
    name: 'КАССЕТНЫЙ',
    code: 'CL-9',
    subtitle: 'Раскрывается в апогее',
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
    accent: '#9df7e4',
    stats: { damage: 40, radius: 100, speed: 78 },
  }),
});

export const AMMO_ORDER = Object.freeze(['standard', 'heavy', 'cluster']);

export const AMMO_LIST = AMMO_ORDER.map((id) => AMMO[id]);

export function createAmmoInventory() {
  return {
    standard: Infinity,
    heavy: AMMO.heavy.ammoLimit,
    cluster: AMMO.cluster.ammoLimit,
  };
}

export function powerToSpeed(power, ammo, config) {
  const normalized = Math.min(1, Math.max(0, (power - config.minPower) / (config.maxPower - config.minPower)));
  return (config.baseSpeed + normalized * (config.maxPower - config.minPower) * config.speedPerPower) * ammo.speedFactor;
}

export function getAmmo(id) {
  return AMMO[id] ?? AMMO.standard;
}
