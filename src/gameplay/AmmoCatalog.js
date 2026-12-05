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
import { HAND } from '../core/GameConfig.js';
import { defineWeapon } from './WeaponSpec.js';

const SHELLS = {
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
    // Commander valuation. `role`/`preferWhen` are read by AIController, `cost`
    // discounts the round by scarcity, `minTargetRatio` holds it for later.
    ai: Object.freeze({ role: 'baseline', cost: 0, preferWhen: 'baseline', minTargetRatio: 0, baselineBonus: 1.2 }),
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
    ai: Object.freeze({ role: 'finisher', cost: 0.1, preferWhen: 'finisher', finishRatio: 0.42, finishBonus: 2.5 }),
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
    ai: Object.freeze({ role: 'area', cost: 0.07, preferWhen: 'area', finishRatio: 0.55, finishBonus: 2 }),
  }),

  /* ---------------------------------------------------------------- */
  /* Phase 4 weapons: ricochet, roller, digger                        */
  /* ---------------------------------------------------------------- */

  ricochet: Object.freeze({
    id: 'ricochet',
    kind: 'ricochet',
    behavior: 'ricochet',
    fuse: 'impact',
    name: 'РИКОШЕТ',
    code: 'RC-7',
    description: 'Отскакивает от рельефа до трёх раз: умеет доставать цели за гребнем.',
    damage: 30,
    blastRadius: 4.4,
    craterRadius: 3.1,
    craterDepth: 1.0,
    speedFactor: 1.06,
    gravityScale: 0.97,
    projectileScale: 0.95,
    trailColor: 0xd8b4ff,
    shellColor: 0xc79bff,
    uiColor: '#d8b4ff',
    ammoLimit: 3,
    bounce: Object.freeze({ count: 3, restitution: 0.6, friction: 0.82, skin: 0.07 }),
    scoreWeight: 1.05,
    audioProfile: 'ricochet',
    trail: Object.freeze({ sampleThreshold: 1.2, smokeEvery: 0, flashScale: 0.95, shakeScale: 0.15 }),
    stats: Object.freeze({ damage: 30 }),
    ai: Object.freeze({ role: 'ranged', cost: 0.05, preferWhen: 'far' }),
  }),
  roller: Object.freeze({
    id: 'roller',
    kind: 'roller',
    behavior: 'rolling',
    fuse: 'impact',
    name: 'КАТОК',
    code: 'RL-3',
    description: 'После падения катится по земле, пока не упрётся в танк или не кончится запас хода.',
    damage: 34,
    blastRadius: 4.2,
    craterRadius: 2.6,
    craterDepth: 0.8,
    speedFactor: 0.92,
    gravityScale: 1,
    projectileScale: 1.2,
    trailColor: 0xffe08a,
    shellColor: 0xffcf5c,
    uiColor: '#ffe08a',
    ammoLimit: 3,
    roll: Object.freeze({
      distance: 26,
      friction: 2.4,
      maxSpeed: 24,
      minSpeed: 0.9,
      maxSteps: 1400,
      skin: 0.34,
      entryRetention: 0.62,
    }),
    scoreWeight: 1.05,
    audioProfile: 'heavy',
    trail: Object.freeze({ sampleThreshold: 0.9, smokeEvery: 0, flashScale: 0.85, shakeScale: 0.2 }),
    stats: Object.freeze({ damage: 34 }),
    ai: Object.freeze({ role: 'ground', cost: 0.06, preferWhen: 'near' }),
  }),
  digger: Object.freeze({
    id: 'digger',
    kind: 'digger',
    behavior: 'digging',
    fuse: 'impact',
    name: 'КРОТ',
    code: 'DG-5',
    description: 'Пробивает в грунте наклонную нору, в которую можно заехать танком.',
    damage: 42,
    blastRadius: 5.6,
    craterRadius: 4.2,
    craterDepth: 1.6,
    speedFactor: 0.88,
    gravityScale: 1.06,
    projectileScale: 1.3,
    trailColor: 0xb2f0a0,
    shellColor: 0x8fe27f,
    uiColor: '#b2f0a0',
    ammoLimit: 3,
    terrain: Object.freeze({ mode: 'tunnel' }),
    dig: Object.freeze({
      depth: 13,
      entryRetention: 0.72,
      decay: 0.5,
      gravityScale: 0.22,
      floor: -1.2,
    }),
    scoreWeight: 1.08,
    audioProfile: 'heavy',
    trail: Object.freeze({ sampleThreshold: 1.4, smokeEvery: 4, flashScale: 1.15, shakeScale: 0.3 }),
    stats: Object.freeze({ damage: 42 }),
    ai: Object.freeze({ role: 'trench', cost: 0.08, preferWhen: 'trench' }),
  }),
  /* ---------------------------------------------------------------- */
  /* Phase 5 weapons: builder, seeker, shrapnel, napalm, jumpjets     */
  /* ---------------------------------------------------------------- */

  builder: Object.freeze({
    id: 'builder',
    kind: 'builder',
    behavior: 'ballistic',
    fuse: 'impact',
    name: 'СТРОИТЕЛЬ',
    code: 'BD-2',
    description: 'Насыпает грунт. Если грунт закрывает башню, танк теряет возможность стрелять.',
    damage: 9,
    blastRadius: 3.4,
    craterRadius: 3.2,
    craterDepth: 0,
    speedFactor: 0.94,
    gravityScale: 1.02,
    projectileScale: 1.1,
    trailColor: 0xffd9a8,
    shellColor: 0xf0b878,
    uiColor: '#ffd9a8',
    ammoLimit: 3,
    terrain: Object.freeze({ mode: 'raise', height: 5.6, radiusScale: 1.35 }),
    scoreWeight: 0.95,
    audioProfile: 'heavy',
    trail: Object.freeze({ sampleThreshold: 1.3, smokeEvery: 3, flashScale: 0.7, shakeScale: 0.18 }),
    stats: Object.freeze({ damage: 9 }),
    ai: Object.freeze({ role: 'cover', cost: 0.09, preferWhen: 'cover', minTargetRatio: 0.25 }),
  }),
  seeker: Object.freeze({
    id: 'seeker',
    kind: 'seeker',
    behavior: 'homing',
    fuse: 'impact',
    name: 'САМОНАВОД',
    code: 'SK-9',
    description: 'Захватывает борт противника и доворачивает на него в полёте.',
    damage: 34,
    blastRadius: 4.6,
    craterRadius: 3.0,
    craterDepth: 0.9,
    speedFactor: 0.98,
    gravityScale: 0.86,
    projectileScale: 1.05,
    trailColor: 0x9fdcff,
    shellColor: 0x76c8ff,
    uiColor: '#9fdcff',
    ammoLimit: 3,
    // Tuning note: the lock is pure pursuit (the heading is retargeted every
    // fixed step), so `turnRate` only bites during the first correction and the
    // aim lead stays at zero. Misses still happen when the shot itself falls
    // short, which keeps the round from being a guaranteed hit.
    homing: Object.freeze({
      captureRadius: 40,
      turnRate: 4.2,
      duration: 3.4,
      startDelay: 0.28,
      aimLift: 0,
      maxLead: 12,
      minSpeed: 18,
    }),
    scoreWeight: 1.08,
    audioProfile: 'seeker',
    trail: Object.freeze({ sampleThreshold: 0.8, smokeEvery: 0, flashScale: 0.9, shakeScale: 0.12 }),
    stats: Object.freeze({ damage: 34 }),
    ai: Object.freeze({ role: 'ranged', cost: 0.08, preferWhen: 'far' }),
  }),
  shrapnel: Object.freeze({
    id: 'shrapnel',
    kind: 'shrapnel',
    behavior: 'staged',
    fuse: 'apex',
    name: 'ШРАПНЕЛЬ',
    code: 'SH-4',
    description: 'Раскрывается в воздухе на осколки, и каждый осколок раскрывается ещё раз.',
    damage: 26,
    blastRadius: 3.2,
    craterRadius: 1.8,
    craterDepth: 0.4,
    speedFactor: 0.95,
    gravityScale: 1,
    projectileScale: 1,
    trailColor: 0xffb3c7,
    shellColor: 0xff8fb0,
    uiColor: '#ffb3c7',
    ammoLimit: 2,
    bombletCount: 3,
    // Three submunitions, each opening into three more: a shotgun pattern that
    // chips and blinds rather than one-shots. Per-fragment payload is small on
    // purpose - twelve fragments all landing on a hull would otherwise delete it.
    stages: Object.freeze([
      Object.freeze({
        count: 3,
        spread: 3.2,
        lift: 1.5,
        fan: 2.3,
        drift: 1.2,
        armTime: 0.22,
        damageScale: 0.42,
        radiusScale: 0.72,
        craterScale: 0.3,
        trailColor: 0xffb3c7,
      }),
      Object.freeze({
        count: 3,
        spread: 2.4,
        lift: 1.0,
        fan: 1.9,
        drift: 0.8,
        armTime: 0.32,
        damageScale: 0.26,
        radiusScale: 0.56,
        craterScale: 0.2,
        trailColor: 0xffd0dd,
      }),
    ]),
    scoreWeight: 1.02,
    audioProfile: 'cluster',
    trail: Object.freeze({ sampleThreshold: 1.1, smokeEvery: 0, flashScale: 0.8, shakeScale: 0.12 }),
    stats: Object.freeze({ damage: 26 }),
    ai: Object.freeze({ role: 'area', cost: 0.12, preferWhen: 'area', finishRatio: 0.6, finishBonus: 1.5 }),
  }),
  napalm: Object.freeze({
    id: 'napalm',
    kind: 'napalm',
    behavior: 'ballistic',
    fuse: 'impact',
    name: 'НАПАЛМ',
    code: 'NP-6',
    description: 'Оставляет горящую зону: урон в начале каждого хода, пока огонь не выгорит.',
    damage: 16,
    blastRadius: 4.0,
    craterRadius: 3.6,
    craterDepth: 0.5,
    speedFactor: 0.9,
    gravityScale: 1,
    projectileScale: 1.15,
    trailColor: 0xff9a4d,
    shellColor: 0xff7a3c,
    uiColor: '#ff9a4d',
    ammoLimit: 2,
    hazard: Object.freeze({
      radius: 5.4,
      damagePerTurn: 9,
      turns: 3,
      color: 0xff7a3c,
      ignite: true,
    }),
    terrain: Object.freeze({ mode: 'crater' }),
    scoreWeight: 0.95,
    audioProfile: 'heavy',
    trail: Object.freeze({ sampleThreshold: 1.0, smokeEvery: 2, flashScale: 1.05, shakeScale: 0.22 }),
    stats: Object.freeze({ damage: 16 }),
    ai: Object.freeze({ role: 'attrition', cost: 0.1, preferWhen: 'attrition', minTargetRatio: 0.3 }),
  }),
  magicwall: Object.freeze({
    id: 'magicwall', kind: 'magicwall', name: 'МАГИЧЕСКАЯ СТЕНА', code: 'MW-1', behavior: 'ballistic', fuse: 'impact',
    description: 'Поднимает тонкую стену, которая перекрывает линию огня.',
    damage: 0, blastRadius: 2, craterRadius: 2, craterDepth: 0, ammoLimit: 1,
    speedFactor: 1, gravityScale: 1, trailColor: 0xbfaa8d, shellColor: 0xc4ae90, uiColor: '#bfaa8d',
    projectileScale: 1, scoreWeight: 1, audioProfile: 'heavy',
    trail: Object.freeze({ sampleThreshold: 1.3, smokeEvery: 3, flashScale: 1, shakeScale: 0.15 }),
    ai: Object.freeze({ role: 'cover', cost: 0.1, preferWhen: 'cover' }),
    terrain: Object.freeze({ mode: 'wall', height: 7 }), stats: Object.freeze({ damage: 0 }),
  }),
  mountainmover: Object.freeze({
    id: 'mountainmover', kind: 'mountainmover', name: 'ГОРНЫЙ СРЕЗ', code: 'MM-1', behavior: 'ballistic', fuse: 'impact',
    description: 'Убирает грунт и стены в радиусе попадания. Не даёт очков за попадание.',
    damage: 0, blastRadius: 3, craterRadius: 10, craterDepth: 0, ammoLimit: 1,
    speedFactor: 0.9, gravityScale: 1, trailColor: 0xf4cfaa, shellColor: 0xf2b987, uiColor: '#f4cfaa',
    projectileScale: 1.2, scoreWeight: 1, audioProfile: 'heavy',
    trail: Object.freeze({ sampleThreshold: 1.3, smokeEvery: 3, flashScale: 1, shakeScale: 0.15 }),
    ai: Object.freeze({ role: 'trench', cost: 0.1, preferWhen: 'trench' }),
    terrain: Object.freeze({ mode: 'clear' }), stats: Object.freeze({ damage: 0 }),
  }),
  jumpjets: Object.freeze({
    id: 'jumpjets',
    kind: 'jumpjets',
    behavior: 'ballistic',
    fuse: 'impact',
    name: 'ПРЫЖОК',
    code: 'JJ-1',
    description: 'Волна давления: подбрасывает и отталкивает борта в радиусе взрыва, своей в том числе.',
    damage: 8,
    blastRadius: 6.2,
    craterRadius: 3.0,
    craterDepth: 0.7,
    speedFactor: 0.86,
    gravityScale: 1.08,
    projectileScale: 1.25,
    trailColor: 0xa9ffe5,
    shellColor: 0x7ff0d0,
    uiColor: '#a9ffe5',
    ammoLimit: 3,
    impulse: Object.freeze({ radius: 6.6, horizontal: 15, vertical: 15.5 }),
    scoreWeight: 0.9,
    audioProfile: 'jumpjets',
    trail: Object.freeze({ sampleThreshold: 1.15, smokeEvery: 3, flashScale: 1.2, shakeScale: 0.34 }),
    stats: Object.freeze({ damage: 8 }),
    ai: Object.freeze({ role: 'mobility', cost: 0.1, preferWhen: 'mobility', minTargetRatio: 0.3 }),
  }),
};

/** @type {Readonly<Record<string, import('./WeaponSpec.js').WeaponSpec>>} */
export const AMMO = Object.freeze(
  Object.fromEntries(Object.entries(SHELLS).map(([id, shell]) => [id, defineWeapon(shell)])),
);

export const AMMO_ORDER = Object.freeze([
  'standard',
  'heavy',
  'cluster',
  'ricochet',
  'roller',
  'digger',
  'builder',
  'seeker',
  'shrapnel',
  'napalm',
  'jumpjets',
  'magicwall',
  'mountainmover',
]);

/** Everything that may show up in a hand. Grows with every new weapon. */
export const HAND_POOL = Object.freeze(
  [
    'standard',
    'heavy',
    'cluster',
    'ricochet',
    'roller',
    'digger',
    'builder',
    'seeker',
    'shrapnel',
    'napalm',
    'jumpjets',
  ].filter((id) => Object.prototype.hasOwnProperty.call(AMMO, id)),
);

export const AMMO_LIST = AMMO_ORDER.map((id) => AMMO[id]);

/** Fresh inventory for the given shell ids, keyed by id as `Tank` expects. */
export function createAmmoInventory(ids = AMMO_ORDER) {
  const inventory = {};
  for (const id of ids) inventory[id] = getAmmo(id).ammoLimit;
  return inventory;
}

/**
 * Deals one hand from a shared RNG stream: Fisher-Yates shuffle, then take the
 * first `size` ids. Deterministic for a given rng, so a fixed seed always
 * produces the same loadout for both crews.
 *
 * @returns {{ids: string[], inventory: Record<string, number>}}
 */
export function dealHand(rng, { size = HAND.size, pool = HAND_POOL, reserves = null } = {}) {
  const bag = [...pool];
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  const ids = [];
  const inventory = {};
  for (const id of bag) {
    if (ids.length >= size) break;
    if (id in inventory) continue;
    ids.push(id);
    inventory[id] = reserves?.[id] ?? getAmmo(id).ammoLimit;
  }
  // A hand that is already spent cannot fight: keep one unlimited shell.
  if (!ids.some((id) => inventory[id] === Infinity)) {
    ids.unshift('standard');
    inventory.standard = Infinity;
  }
  return { ids, inventory };
}

/** True while the hand still holds at least one usable round. */
export function handHasRounds(inventory) {
  return Object.values(inventory ?? {}).some((count) => count > 0);
}

export function powerToSpeed(power, ammo, config) {
  const normalized = Math.min(1, Math.max(0, (power - config.minPower) / (config.maxPower - config.minPower)));
  return (config.baseSpeed + normalized * (config.maxPower - config.minPower) * config.speedPerPower) * ammo.speedFactor;
}

/**
 * The same shell seen from one of its fragment stages: fragments hit softer,
 * carve smaller craters and glow in their own colour, all declared by the
 * stage entry in the catalog. Stage 0 is the shell itself.
 */
export function getStageAmmo(ammo, stageIndex = 0) {
  if (!ammo || stageIndex <= 0) return ammo;
  const stage = ammo.stages?.[stageIndex - 1];
  if (!stage) return ammo;
  return {
    ...ammo,
    damage: ammo.damage * (stage.damageScale ?? 1),
    blastRadius: ammo.blastRadius * (stage.radiusScale ?? 1),
    craterRadius: ammo.craterRadius * (stage.craterScale ?? 1),
    craterDepth: ammo.craterDepth * (stage.craterScale ?? 1),
    trailColor: stage.trailColor ?? ammo.trailColor,
    shellColor: stage.shellColor ?? ammo.shellColor,
  };
}

export function getAmmo(id) {
  return AMMO[id] ?? AMMO.standard;
}