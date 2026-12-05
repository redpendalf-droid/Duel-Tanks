import { DUEL_LOADOUT, SHOP } from '../core/GameConfig.js';
import { defineWeapon, payloadOf } from './WeaponSpec.js';

// Shared presentation and damage fields for the light rounds in wave A.
function lightRound({ damage, radius, color, scale, ...spec }) {
  return {
    speedFactor: 1,
    gravityScale: 1,
    uses: 2,
    ...spec,
    payload: [{ type: 'explosion', damage, radius }, ...(spec.payload ?? [])],
    stats: { damage },
    uiColor: `#${color.toString(16).padStart(6, '0')}`,
    presentation: {
      trailColor: color,
      shellColor: color,
      projectileScale: scale,
      audioProfile: spec.delivery === 'barrage' ? 'barrage' : 'cluster',
      trail: { sampleThreshold: 0.85, smokeEvery: 0, flashScale: scale, shakeScale: 0.12 },
    },
    ai: { role: 'area', cost: 0.07, preferWhen: 'area', ...spec.ai },
  };
}

function terrainRound({ damage = 0, radius, color, role, ...spec }) {
  return {
    speedFactor: 1,
    gravityScale: 1,
    uses: 2,
    craterDepth: 0,
    score: { weight: 1 },
    ...spec,
    payload: [{ type: 'explosion', damage, radius }],
    stats: { damage },
    uiColor: `#${color.toString(16).padStart(6, '0')}`,
    presentation: {
      trailColor: color,
      shellColor: color,
      projectileScale: 1.1,
      audioProfile: 'heavy',
      trail: { sampleThreshold: 1.3, smokeEvery: 3, flashScale: 1, shakeScale: 0.17 },
    },
    ai: { role, cost: 0.1, preferWhen: role },
  };
}

function burrowingRound({ name, code, id, description, dig, damage, radius, boreRadius, color, label, ...spec }) {
  const round = terrainRound({
    id, name, code, description, damage, radius, color, role: 'trench',
    flight: 'tunnel', dig: { entryRetention: 0.68, decay: 0.18, gravityScale: 0, exitOnSurface: true, ...dig },
    craterRadius: radius,
    terrain: { mode: 'tunnel', boreRadius, label },
    ...spec,
  });
  return {
    ...round,
    presentation: { ...round.presentation, trail: { ...round.presentation.trail, surfaceDust: true } },
  };
}

function precisionRound({ damage = 0, color, scale = 0.9, fixed = false, ...spec }) {
  return {
    uses: 2,
    speedFactor: 1,
    gravityScale: 1,
    terrain: { mode: 'none' },
    craterRadius: 0,
    craterDepth: 0,
    score: { weight: 1 },
    ...spec,
    payload: [...(damage ? [{ type: 'explosion', damage, radius: 0, fixed }] : []), ...(spec.payload ?? [])],
    stats: { damage },
    uiColor: `#${color.toString(16).padStart(6, '0')}`,
    presentation: {
      trailColor: color,
      shellColor: color,
      projectileScale: scale,
      audioProfile: 'standard',
      trail: { sampleThreshold: 0.85, smokeEvery: 0, flashScale: scale, shakeScale: 0.08 },
      ...spec.presentation,
    },
    ai: { role: 'ranged', cost: 0.09, preferWhen: 'far', ...spec.ai },
  };
}

// Delivery, flight, trigger and payload are independent parts of each weapon.
const SPECS = {
  standard: {
    id: 'standard',
    flight: 'ballistic',
    trigger: 'impact',
    name: 'ОДИНОЧНЫЙ',
    code: 'AP-42',
    description: 'Один точный снаряд со средним радиусом. Укрытие ослабляет непрямое попадание.',
    payload: [{ type: 'explosion', damage: 36, radius: 5.0 }],
    craterRadius: 3.7,
    craterDepth: 1.25,
    speedFactor: 1,
    gravityScale: 1,
    uiColor: '#ffd27a',
    uses: Infinity,
    score: { weight: 1 },
    stats: Object.freeze({ damage: 36 }),
    // Commander valuation. `role`/`preferWhen` are read by AIController, `cost`
    // discounts the round by scarcity, `minTargetRatio` holds it for later.
    presentation: {
      trailColor: 0xffd27a,
      shellColor: 0xffb347,
      projectileScale: 1,
      audioProfile: 'standard',
      trail: Object.freeze({ sampleThreshold: 1.1, smokeEvery: 0, flashScale: 1, shakeScale: 0.16 }),
    },
    ai: Object.freeze({ role: 'baseline', cost: 0, preferWhen: 'baseline', minTargetRatio: 0, baselineBonus: 1.2 }),
  },
  heavy: {
    id: 'heavy',
    flight: 'ballistic',
    trigger: 'impact',
    name: 'ТЯЖЁЛЫЙ',
    code: 'HE-88',
    description: 'Большая воронка и широкий взрыв. В классике точное попадание ценится выше у одиночного снаряда.',
    payload: [{ type: 'explosion', damage: 55, radius: 7.4 }],
    craterRadius: 5.8,
    craterDepth: 2.7,
    speedFactor: 0.9,
    gravityScale: 1.02,
    uiColor: '#ff935c',
    uses: 3,
    score: { weight: 0.55 },
    stats: Object.freeze({ damage: 55 }),
    presentation: {
      trailColor: 0xff935c,
      shellColor: 0xff7845,
      projectileScale: 1.45,
      audioProfile: 'heavy',
      trail: Object.freeze({ sampleThreshold: 1.5, smokeEvery: 3, flashScale: 1.35, shakeScale: 0.26 }),
    },
    ai: Object.freeze({ role: 'finisher', cost: 0.1, preferWhen: 'finisher', finishRatio: 0.42, finishBonus: 2.5 }),
  },
  threeshot: lightRound({
    id: 'threeshot', name: 'ТРОЙНОЙ ЗАЛП', code: '3S-1',
    description: 'Три снаряда веером по дальности. Укрытие защищает от крайних разрывов.',
    launch: { count: 3, elevationSpread: 5, azimuthSpread: 1.25 },
    damage: 16, radius: 3.7, craterRadius: 2.7, craterDepth: 0.7,
    color: 0xb9dc7e, scale: 0.82, score: { weight: 0.9 },
  }),
  fiveshot: lightRound({
    id: 'fiveshot', name: 'ПЯТЕРНОЙ ЗАЛП', code: '5S-1',
    description: 'Пять лёгких снарядов широким веером. Каждый наносит мало урона.',
    launch: { count: 5, elevationSpread: 5, azimuthSpread: 1.6 },
    damage: 11, radius: 3.25, craterRadius: 2.3, craterDepth: 0.48,
    color: 0xf6d76a, scale: 0.72, score: { weight: 0.75 },
  }),
  tommygun: lightRound({
    id: 'tommygun', name: 'ОЧЕРЕДЬ', code: 'TG-6',
    description: 'Шесть быстрых пуль узкой очередью. Гребень перехватывает пули, если прицел слишком низкий.',
    delivery: 'barrage', launch: { count: 6, interval: 0.12, elevationSpread: 0.9, azimuthSpread: 0.34 },
    speedFactor: 1.16, damage: 7, radius: 2.65, craterRadius: 1.7, craterDepth: 0.3,
    color: 0x80e6ff, scale: 0.58, score: { weight: 0.85 },
  }),
  scattershot: lightRound({
    id: 'scattershot', name: 'ВЕРХНИЙ ВЕЕР', code: 'SS-5',
    description: 'При попадании выбрасывает вверх пять зарядов. Они могут перелететь через гребень.',
    payload: [{ type: 'submunitions', stages: [{
      count: 5, headingRelative: true, horizontalRetention: 0.08, spread: 3.6,
      lift: 13, drift: 0, rise: 0, spawnLift: 0.28, trailColor: 0xffc2f1,
    }] }],
    damage: 12, radius: 3.3, craterRadius: 2.25, craterDepth: 0.55,
    color: 0xe6a1ef, scale: 0.94, score: { weight: 0.82 },
  }),
  firecracker: lightRound({
    id: 'firecracker', name: 'ПЕТАРДА', code: 'FC-5',
    description: 'При попадании разбрасывает пять зарядов низко вдоль земли. Вал может прервать цепочку с одной стороны.',
    payload: [{ type: 'submunitions', stages: [{
      count: 5, headingRelative: true, horizontalRetention: 0, spread: 12,
      lift: 1.8, drift: 0, rise: 0, spawnLift: 0.24, trailColor: 0xffad75,
    }] }],
    damage: 13, radius: 3.3, craterRadius: 2.55, craterDepth: 0.65,
    color: 0xff8f88, scale: 0.96, score: { weight: 0.82 },
  }),
  cluster: {
    id: 'cluster',
    flight: 'ballistic',
    trigger: 'apex',
    name: 'КАССЕТНЫЙ',
    code: 'CL-9',
    description: 'Разбрасывает пять суббоеприпасов в верхней точке траектории.',
    payload: [
      { type: 'explosion', damage: 8, radius: 3.8 },
      { type: 'submunitions', stages: [{ count: 5 }] },
    ],
    craterRadius: 2.2,
    craterDepth: 0.7,
    speedFactor: 0.97,
    gravityScale: 1,
    uiColor: '#9df7e4',
    uses: 2,
    score: { weight: 1.1 },
    stats: Object.freeze({ damage: 40 }),
    presentation: {
      trailColor: 0x9df7e4,
      shellColor: 0x7bf0d6,
      projectileScale: 1.05,
      audioProfile: 'cluster',
      trail: Object.freeze({ sampleThreshold: 1.1, smokeEvery: 0, flashScale: 0.9, shakeScale: 0.16 }),
    },
    ai: Object.freeze({ role: 'area', cost: 0.07, preferWhen: 'area', finishRatio: 0.55, finishBonus: 2 }),
  },

  /* ---------------------------------------------------------------- */
  /* Ground contact weapons                                         */
  /* ---------------------------------------------------------------- */

  jackhammer: terrainRound({
    id: 'jackhammer', name: 'ОТБОЙНЫЙ МОЛОТОК', code: 'JH-5', flight: 'skip',
    description: 'Наносит пять ударов в одной точке, каждый раз подпрыгивая всё ниже. Цельтесь в танк или под его гусеницы.',
    bounce: { count: 4, verticalSpeed: 8.4, restitution: 0.72, repeatImpact: true },
    damage: 10, radius: 3.3, craterRadius: 2.35, craterDepth: 0.5,
    color: 0xfa8ca8, role: 'ground', score: { weight: 0.85 },
  }),
  ricochet: {
    id: 'ricochet',
    flight: 'skip',
    trigger: 'impact',
    name: 'СКИПЕР',
    code: 'RC-7',
    description: 'Скачет над рельефом до трёх раз и взрывается в конце. Может перелететь через гребень.',
    payload: [{ type: 'explosion', damage: 30, radius: 4.4 }],
    craterRadius: 3.1,
    craterDepth: 1.0,
    speedFactor: 1.06,
    gravityScale: 0.97,
    uiColor: '#d8b4ff',
    uses: 3,
    bounce: Object.freeze({ count: 3, restitution: 0.6, friction: 0.82, skin: 0.07 }),
    score: { weight: 1.05 },
    stats: Object.freeze({ damage: 30 }),
    presentation: {
      trailColor: 0xd8b4ff,
      shellColor: 0xc79bff,
      projectileScale: 0.95,
      audioProfile: 'ricochet',
      trail: Object.freeze({ sampleThreshold: 1.2, smokeEvery: 0, flashScale: 0.95, shakeScale: 0.15 }),
    },
    ai: Object.freeze({ role: 'ranged', cost: 0.05, preferWhen: 'far' }),
  },
  cruiser: terrainRound({
    id: 'cruiser', name: 'КРЕЙСЕР', code: 'CR-1', flight: 'terrain-follow',
    description: 'После падения едет по рельефу, включая пологие подъёмы. Взрывается при столкновении или в конце хода.',
    roll: { distance: 26, cruiseSpeed: 11, skin: 0.34, maxSlope: 0.9 },
    damage: 20, radius: 4.2, craterRadius: 2.6, craterDepth: 0.8,
    color: 0x86dece, role: 'ground', score: { weight: 1.05 },
  }),
  roller: {
    id: 'roller',
    flight: 'terrain-follow',
    trigger: 'impact',
    name: 'КАТОК',
    code: 'RL-3',
    description: 'После падения катится вниз по склону, даже обратно к стрелку. Взрывается на ровном месте, в низине или при столкновении.',
    payload: [{ type: 'explosion', damage: 34, radius: 4.2 }],
    craterRadius: 2.6,
    craterDepth: 0.8,
    speedFactor: 0.92,
    gravityScale: 1,
    uiColor: '#ffe08a',
    uses: 3,
    roll: { distance: 26, downhill: true, minSlope: 0.025, skin: 0.34 },
    score: { weight: 1.05 },
    stats: Object.freeze({ damage: 34 }),
    presentation: {
      trailColor: 0xffe08a,
      shellColor: 0xffcf5c,
      projectileScale: 1.2,
      audioProfile: 'heavy',
      trail: Object.freeze({ sampleThreshold: 0.9, smokeEvery: 0, flashScale: 0.85, shakeScale: 0.2 }),
    },
    ai: Object.freeze({ role: 'ground', cost: 0.06, preferWhen: 'near' }),
  },
  digger: {
    id: 'digger',
    flight: 'tunnel',
    trigger: 'impact',
    name: 'КРОТ',
    code: 'DG-5',
    description: 'Прокладывает проезжую нору без урона. Крышу укрытия можно вскрыть землеройным снарядом.',
    payload: [{ type: 'explosion', damage: 0, radius: 5.6 }],
    craterRadius: 0,
    craterDepth: 0,
    speedFactor: 0.88,
    gravityScale: 1.06,
    uiColor: '#b2f0a0',
    uses: 3,
    aim: { minElevation: -45 },
    terrain: { mode: 'tunnel', label: 'ПРОЛОЖЕНА ПРОЕЗЖАЯ НОРА' },
    dig: Object.freeze({
      depth: 13,
      entryRetention: 0.72,
      decay: 0.5,
      gravityScale: 0.22,
      floor: -1.2,
    }),
    score: { weight: 0 },
    stats: { damage: 0 },
    presentation: {
      trailColor: 0xb2f0a0,
      shellColor: 0x8fe27f,
      projectileScale: 1.3,
      audioProfile: 'heavy',
      trail: Object.freeze({ sampleThreshold: 1.4, smokeEvery: 4, flashScale: 1.15, shakeScale: 0.3 }),
    },
    ai: { role: 'mobility', cost: 0.08, preferWhen: 'mobility' },
  },
  groundhog: burrowingRound({
    id: 'groundhog', name: 'СУРОК', code: 'GH-1',
    description: 'Проходит насквозь по прямой через грунт или стену и взрывается на выходе. Толстый склон может исчерпать запас хода.',
    dig: { depth: 30, entrySlope: -0.07, floor: -2.2, pierceWalls: true },
    damage: 32, radius: 4.9, boreRadius: 1.45, color: 0xd7a274, label: 'ПРОБИТ ПОДЗЕМНЫЙ ХОД',
    score: { weight: 0.9 },
  }),
  worm: burrowingRound({
    id: 'worm', name: 'ЧЕРВЬ', code: 'WR-1',
    description: 'Ныряет в грунт и загибается вверх по дуге. Чтобы достать танк снизу, цельтесь в землю перед ним.',
    dig: { depth: 25, entrySlope: -0.35, gravityScale: -1.6 },
    damage: 28, radius: 4.5, boreRadius: 1.25, color: 0xefa786, label: 'ПРОРЫТ ВОСХОДЯЩИЙ ХОД',
    score: { weight: 0.85 },
  }),
  homingworm: burrowingRound({
    id: 'homingworm', name: 'НАВОДЯЩИЙСЯ ЧЕРВЬ', code: 'HW-1',
    description: 'Ищет цель под поверхностью. Под танком поворачивает вверх. Если сменить позицию до выстрела, можно выйти из полосы поиска.',
    dig: { depth: 34, entrySlope: -0.15 },
    trigger: 'under-target', triggerOptions: { radius: 1.25, clearance: 0.6, verticalSpeed: 24 },
    damage: 29, radius: 4.3, boreRadius: 1.15, color: 0xdca0ce, label: 'ПРОРЫТ ХОД ПОД ЦЕЛЬЮ',
    score: { weight: 0.8 },
  }),
  /* ---------------------------------------------------------------- */
  /* Phase 5 weapons: builder, seeker, shrapnel, napalm, jumpjets     */
  /* ---------------------------------------------------------------- */

  dirtmover: terrainRound({
    id: 'dirtmover', name: 'ЗЕМЛЕРОЙ', code: 'DM-1',
    description: 'Срезает грунт полосой по направлению полёта. Прочищает вход в окоп и убирает земляные валы.',
    craterRadius: 3.6, craterDepth: 4.8, radius: 3, color: 0xcdaa76, role: 'trench',
    terrain: { mode: 'crater', run: 10, flatBottom: 0.5, rim: false, label: 'ПРОРЕЗАНА ТРАНШЕЯ' },
  }),
  piledriver: terrainRound({
    id: 'piledriver', name: 'СВАЕБОЙ', code: 'PD-1',
    description: 'Выбивает глубокую яму с плоским дном. Танк проседает и теряет выгодную позицию, но получает мало урона.',
    craterRadius: 5.2, craterDepth: 5.8, damage: 10, radius: 3.8, color: 0xdc9162, role: 'trench',
    score: { weight: 0.7 },
    terrain: { mode: 'crater', flatBottom: 0.52, rim: false, label: 'ВЫБИТА ГЛУБОКАЯ ЯМА' },
  }),
  dirtslinger: terrainRound({
    id: 'dirtslinger', name: 'ЗЕМЛЕМЁТ', code: 'DS-1',
    description: 'Насыпает два сходящихся вала. Цель у вершины может оказаться под завалом, а между валами остаётся проход.',
    craterRadius: 3, radius: 3.5, color: 0xbe925b, role: 'cover',
    terrain: { mode: 'raise', height: 6.6, radiusScale: 1, chevron: { run: 9, spread: 7 }, label: 'НАСЫПАН V-ОБРАЗНЫЙ ВАЛ' },
  }),
  builder: {
    id: 'builder',
    flight: 'ballistic',
    trigger: 'impact',
    name: 'СТРОИТЕЛЬ',
    code: 'BD-2',
    description: 'Засыпает башню грунтом и блокирует выстрел. Насыпь можно убрать раскопкой или землеройным снарядом.',
    payload: [{ type: 'explosion', damage: 0, radius: 3.4 }],
    craterRadius: 3.2,
    craterDepth: 0,
    speedFactor: 0.94,
    gravityScale: 1.02,
    uiColor: '#ffd9a8',
    uses: 3,
    terrain: Object.freeze({ mode: 'raise', height: 8, radiusScale: 1.35, label: 'НАСЫПАН ЗАВАЛ' }),
    score: { weight: 1 },
    stats: Object.freeze({ damage: 0 }),
    presentation: {
      trailColor: 0xffd9a8,
      shellColor: 0xf0b878,
      projectileScale: 1.1,
      audioProfile: 'heavy',
      trail: Object.freeze({ sampleThreshold: 1.3, smokeEvery: 3, flashScale: 0.7, shakeScale: 0.18 }),
    },
    ai: Object.freeze({ role: 'cover', cost: 0.09, preferWhen: 'cover', minTargetRatio: 0.25 }),
  },
  seeker: {
    id: 'seeker',
    flight: 'guided',
    trigger: 'impact',
    name: 'ТЕПЛОВОЕ НАВЕДЕНИЕ',
    code: 'SK-9',
    description: 'При сближении с противником ускоряется и доворачивает к нему. Земляной гребень может перехватить ракету.',
    payload: [{ type: 'explosion', damage: 34, radius: 4.6 }],
    craterRadius: 3.0,
    craterDepth: 0.9,
    speedFactor: 0.98,
    gravityScale: 0.86,
    uiColor: '#9fdcff',
    uses: 3,
    homing: {
      captureRadius: 40,
      turnRate: 4.2,
      duration: 3.4,
      startDelay: 0.28,
      aimLift: 0,
      minSpeed: 18,
      acceleration: 18,
    },
    score: { weight: 1.08 },
    stats: Object.freeze({ damage: 34 }),
    presentation: {
      trailColor: 0x9fdcff,
      shellColor: 0x76c8ff,
      projectileScale: 1.05,
      audioProfile: 'seeker',
      trail: Object.freeze({ sampleThreshold: 0.8, smokeEvery: 0, flashScale: 0.9, shakeScale: 0.12 }),
    },
    ai: Object.freeze({ role: 'ranged', cost: 0.08, preferWhen: 'far' }),
  },
  homingmissile: terrainRound({
    id: 'homingmissile', name: 'ПИКИРУЮЩАЯ РАКЕТА', code: 'HM-1',
    description: 'Пролетев над танком, сбрасывает горизонтальную скорость и падает прямо вниз. Стреляйте навесом, чтобы обойти стену.',
    trigger: 'over-target', triggerOptions: { radius: 0.8, clearance: 3, verticalSpeed: -16 },
    damage: 38, radius: 4.5, craterRadius: 2.8, craterDepth: 0.9,
    color: 0xd4e5ff, role: 'ranged',
  }),
  zapper: precisionRound({
    id: 'zapper', name: 'РАЗРЯДНИК', code: 'ZP-40',
    description: 'Вблизи цели выпускает направленный луч на 40 единиц урона. Стена или склон перекрывают луч.',
    trigger: 'proximity', triggerOptions: { radius: 12, armTime: 0.2, beam: true },
    damage: 40, fixed: true, color: 0xbba7ff,
    presentation: { beam: { width: 0.14, life: 0.5 }, audioProfile: 'seeker' },
  }),
  sniperrifle: precisionRound({
    id: 'sniperrifle', name: 'СНАЙПЕРСКАЯ ПУШКА', code: 'SR-1',
    description: 'Только прямое попадание наносит урон и отбрасывает танк. Даже близкий промах не даёт очков.',
    damage: 63, speedFactor: 1.16, color: 0xffddaa,
    payload: [{ type: 'impulse', directOnly: true, horizontal: 13, vertical: 7 }],
    score: { weight: 1.2 },
  }),
  cannonball: precisionRound({
    id: 'cannonball', name: 'ПУШЕЧНОЕ ЯДРО', code: 'CB-1', flight: 'skip',
    description: 'Стальное ядро отскакивает от грунта, затем катится по нему. Урон только при столкновении с танком.',
    damage: 52, color: 0xb3bfd0, scale: 1.25,
    bounce: { count: 2, restitution: 0.44, friction: 0.82, skin: 0.06 },
    roll: { distance: 25, maxSlope: 0.8, skin: 0.34 },
    presentation: { sphere: true, audioProfile: 'heavy' },
    ai: { role: 'ground', preferWhen: 'near' },
  }),
  tracer: precisionRound({
    id: 'tracer', name: 'ТРАССЕР', code: 'TR-5',
    description: 'Пять безвредных трассеров проверяют соседние углы. На следующем ходу появится поправка для одиночного выстрела с той же мощностью.',
    launch: { count: 5, elevationSpread: 2 },
    payload: [{ type: 'tracer', color: 0xfff2a2, life: 2.5, referenceAmmo: 'standard' }],
    color: 0xfff2a2, scale: 0.58, score: { weight: 0 },
    presentation: { audioProfile: 'barrage' },
    ai: { role: 'recon', preferWhen: 'recon' },
  }),
  laser: precisionRound({
    id: 'laser', name: 'ЛАЗЕР', code: 'LS-1', delivery: 'hitscan', flight: 'straight',
    description: 'Мгновенный луч из ствола наносит фиксированный урон. Наводите ствол прямо на корпус. Рельеф останавливает луч, мощность не влияет на него.',
    damage: 48, fixed: true, color: 0x8df8ff, uses: 1,
    aim: { minElevation: -15 },
    presentation: { beam: { width: 0.2, life: 0.6 }, audioProfile: 'laser' },
  }),
  shrapnel: {
    id: 'shrapnel',
    flight: 'ballistic',
    trigger: 'apex',
    name: 'ШРАПНЕЛЬ',
    code: 'SH-4',
    description: 'Раскрывается в воздухе на осколки, и каждый осколок раскрывается ещё раз.',
    payload: [
      { type: 'explosion', damage: 26, radius: 3.2 },
      {
        type: 'submunitions',
        stages: [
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
        ],
      },
    ],
    craterRadius: 1.8,
    craterDepth: 0.4,
    speedFactor: 0.95,
    gravityScale: 1,
    uiColor: '#ffb3c7',
    uses: 2,
    score: { weight: 1.02 },
    stats: Object.freeze({ damage: 26 }),
    presentation: {
      trailColor: 0xffb3c7,
      shellColor: 0xff8fb0,
      projectileScale: 1,
      audioProfile: 'cluster',
      trail: Object.freeze({ sampleThreshold: 1.1, smokeEvery: 0, flashScale: 0.8, shakeScale: 0.12 }),
    },
    ai: Object.freeze({ role: 'area', cost: 0.12, preferWhen: 'area', finishRatio: 0.6, finishBonus: 1.5 }),
  },
  napalm: {
    id: 'napalm',
    flight: 'ballistic',
    trigger: 'impact',
    name: 'НАПАЛМ',
    code: 'NP-6',
    description: 'Оставляет горящую зону: урон в начале каждого хода, пока огонь не выгорит.',
    payload: [
      { type: 'explosion', damage: 16, radius: 4.0 },
      {
        type: 'hazard',
        radius: 5.4,
        damagePerTurn: 9,
        turns: 3,
        color: 0xff7a3c,
        ignite: true,
        spread: { step: 1, downhillReach: 4, maxRise: 0.3 },
      },
    ],
    craterRadius: 3.6,
    craterDepth: 0.5,
    speedFactor: 0.9,
    gravityScale: 1,
    uiColor: '#ff9a4d',
    uses: 2,
    terrain: Object.freeze({ mode: 'crater' }),
    score: { weight: 0.95 },
    stats: Object.freeze({ damage: 16 }),
    presentation: {
      trailColor: 0xff9a4d,
      shellColor: 0xff7a3c,
      projectileScale: 1.15,
      audioProfile: 'heavy',
      trail: Object.freeze({ sampleThreshold: 1.0, smokeEvery: 2, flashScale: 1.05, shakeScale: 0.22 }),
    },
    ai: Object.freeze({ role: 'attrition', cost: 0.1, preferWhen: 'attrition', minTargetRatio: 0.3 }),
  },
  hailstorm: lightRound({
    id: 'hailstorm', name: 'ЛЕДЯНОЙ ШТОРМ', code: 'HS-16',
    description: 'Разбрасывает ледяные гранулы. Они скачут по склонам и достают цели в низинах.',
    payload: [{ type: 'submunitions', stages: [{
      count: 16, pattern: 'radial', speed: 10.4, lift: 5.4, spawnLift: 0.3,
      bounce: { count: 2, restitution: 0.55, friction: 0.86, skin: 0.08 },
      burstEffect: 'hail', projectileScale: 0.48, radiusScale: 0.8, trailColor: 0x9cdeff,
    }] }],
    terrain: { mode: 'none' }, damage: 3, radius: 2.45, craterRadius: 0, craterDepth: 0,
    color: 0x79caff, scale: 0.92, score: { weight: 0.8 },
  }),
  chainreaction: lightRound({
    id: 'chainreaction', name: 'ЦЕПНАЯ РЕАКЦИЯ', code: 'CR-7X',
    description: 'После первого удара вызывает шесть разнесённых по времени взрывов вокруг места падения.',
    payload: [{ type: 'scheduled-impacts', count: 6, radius: 8, interval: 0.16, jitter: 0.045 }],
    terrain: { mode: 'none' }, damage: 9, radius: 3.85, craterRadius: 0, craterDepth: 0,
    color: 0xffad71, scale: 1, score: { weight: 0.8 },
  }),
  pineapple: lightRound({
    id: 'pineapple', name: 'АНАНАС', code: 'PA-9', trigger: 'proximity',
    description: 'У живой цели раскрывается кольцом из девяти мелких зарядов. При ударе раскрывается даже вдали от цели.',
    triggerOptions: { radius: 5, armTime: 0.16, acquire: 'opponents' },
    payload: [{ type: 'submunitions', stages: [{
      count: 9, pattern: 'radial', speed: 6.8, lift: 1.3, impactFallback: true, trailColor: 0xffeb86,
    }] }],
    terrain: { mode: 'none' }, damage: 7, radius: 2.85, craterRadius: 0, craterDepth: 0,
    color: 0xf8cf67, scale: 0.95, score: { weight: 0.78 },
  }),
  crazyivan: lightRound({
    id: 'crazyivan', name: 'БЕШЕНЫЙ ИВАН', code: 'CI-7', trigger: 'proximity',
    description: 'Рядом с целью выпускает семь зарядов в непредсказуемых направлениях. Удар тоже раскрывает снаряд.',
    triggerOptions: { radius: 6, armTime: 0.16, acquire: 'opponents' },
    payload: [{ type: 'submunitions', stages: [{
      count: 7, pattern: 'random', speed: 13.5, lift: 6.5, impactFallback: true, trailColor: 0xffaacf,
    }] }],
    terrain: { mode: 'none' }, damage: 8, radius: 3, craterRadius: 0, craterDepth: 0,
    color: 0xf080ac, scale: 0.95, score: { weight: 0.8 },
  }),
  spider: lightRound({
    id: 'spider', name: 'ПАУК', code: 'SP-8', trigger: 'proximity',
    description: 'При сближении или ударе раскрывается веером из восьми осколков в сторону ближайшей цели.',
    triggerOptions: { radius: 7, armTime: 0.16, acquire: 'opponents' },
    payload: [{ type: 'submunitions', stages: [{
      count: 8, pattern: 'target-fan', speed: 13, lift: 0.8, angle: 1.4,
      impactFallback: true, trailColor: 0xbcf5ad,
    }] }],
    terrain: { mode: 'none' }, damage: 6, radius: 2.5, craterRadius: 0, craterDepth: 0,
    color: 0x8fde9f, scale: 0.9, score: { weight: 0.76 },
  }),
  magicwall: {
    id: 'magicwall', name: 'МАГИЧЕСКАЯ СТЕНА', code: 'MW-1', flight: 'ballistic', trigger: 'impact',
    description: 'Поднимает тонкую стену, которая перекрывает линию огня.',
    payload: [{ type: 'explosion', damage: 0, radius: 2 }], craterRadius: 2, craterDepth: 0, uses: 1,
    speedFactor: 1, gravityScale: 1, uiColor: '#bfaa8d',
    score: { weight: 1 },
    presentation: {
      trailColor: 0xbfaa8d,
      shellColor: 0xc4ae90,
      projectileScale: 1,
      audioProfile: 'heavy',
      trail: Object.freeze({ sampleThreshold: 1.3, smokeEvery: 3, flashScale: 1, shakeScale: 0.15 }),
    },
    ai: Object.freeze({ role: 'cover', cost: 0.1, preferWhen: 'cover' }),
    terrain: Object.freeze({ mode: 'wall', height: 7, label: 'ПОДНЯТА СТЕНА' }), stats: Object.freeze({ damage: 0 }),
  },
  mountainmover: {
    id: 'mountainmover', name: 'ГОРНЫЙ СРЕЗ', code: 'MM-1', flight: 'ballistic', trigger: 'impact',
    description: 'Убирает грунт и стены в радиусе попадания. Не даёт очков за попадание.',
    payload: [{ type: 'explosion', damage: 0, radius: 3 }], craterRadius: 10, craterDepth: 0, uses: 1,
    speedFactor: 0.9, gravityScale: 1, uiColor: '#f4cfaa',
    score: { weight: 1 },
    presentation: {
      trailColor: 0xf4cfaa,
      shellColor: 0xf2b987,
      projectileScale: 1.2,
      audioProfile: 'heavy',
      trail: Object.freeze({ sampleThreshold: 1.3, smokeEvery: 3, flashScale: 1, shakeScale: 0.15 }),
    },
    ai: Object.freeze({ role: 'trench', cost: 0.1, preferWhen: 'trench' }),
    terrain: Object.freeze({ mode: 'clear', label: 'ГРУНТ РАСЧИЩЕН' }), stats: Object.freeze({ damage: 0 }),
  },
  jumpjets: {
    id: 'jumpjets',
    delivery: 'self',
    name: 'ПРЫЖОК',
    code: 'JJ-1',
    description: 'Свой танк прыгает по углу и четверти мощности. Помогает выбраться из ямы или перелететь укрытие. Проверьте точку посадки.',
    payload: [{ type: 'jump', powerScale: 0.25 }],
    terrain: { mode: 'none' },
    craterRadius: 0,
    craterDepth: 0,
    speedFactor: 1,
    gravityScale: 1,
    uiColor: '#a9ffe5',
    uses: 3,
    score: { weight: 0 },
    stats: { damage: 0 },
    presentation: {
      trailColor: 0xa9ffe5,
      shellColor: 0x7ff0d0,
      projectileScale: 1.25,
      audioProfile: 'jumpjets',
      trail: Object.freeze({ sampleThreshold: 1.15, smokeEvery: 3, flashScale: 1.2, shakeScale: 0.34 }),
    },
    ai: Object.freeze({ role: 'mobility', cost: 0.1, preferWhen: 'mobility', minTargetRatio: 0.3 }),
  },
};

/** @type {Readonly<Record<string, import('./WeaponSpec.js').WeaponSpec>>} */
export const AMMO = Object.freeze(
  Object.fromEntries(Object.entries(SPECS).map(([id, shell]) => [id, defineWeapon(shell)])),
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
  'threeshot',
  'fiveshot',
  'tommygun',
  'scattershot',
  'firecracker',
  'dirtmover',
  'piledriver',
  'dirtslinger',
  'groundhog',
  'worm',
  'homingworm',
  'jackhammer',
  'cruiser',
  'homingmissile',
  'zapper',
  'sniperrifle',
  'cannonball',
  'tracer',
  'laser',
  'hailstorm',
  'chainreaction',
  'pineapple',
  'crazyivan',
  'spider',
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
    'threeshot',
    'fiveshot',
    'tommygun',
    'scattershot',
    'firecracker',
    'dirtmover',
    'piledriver',
    'dirtslinger',
    'magicwall',
    'mountainmover',
    'groundhog',
    'worm',
    'homingworm',
    'jackhammer',
    'cruiser',
    'homingmissile',
    'zapper',
    'sniperrifle',
    'cannonball',
    'tracer',
    'laser',
    'hailstorm',
    'chainreaction',
    'pineapple',
    'crazyivan',
    'spider',
  ].filter((id) => Object.prototype.hasOwnProperty.call(AMMO, id)),
);

export const AMMO_LIST = AMMO_ORDER.map((id) => AMMO[id]);

/** Fresh inventory for the given shell ids, keyed by id as `Tank` expects. */
export function createAmmoInventory(ids = AMMO_ORDER) {
  const inventory = {};
  for (const id of ids) inventory[id] = getAmmo(id).uses;
  return inventory;
}

function shuffledPool(rng, pool) {
  const bag = [...pool];
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  return bag;
}

export function handWithRounds(ids, rounds) {
  return { ids: [...ids], inventory: Object.fromEntries(ids.map((id) => [id, rounds])) };
}

export function dealDuelHand(rng) {
  const { size, minRounds, maxRounds } = DUEL_LOADOUT;
  const ids = ['standard', ...shuffledPool(rng, HAND_POOL.filter((id) => id !== 'standard')).slice(0, size - 1)];
  const inventory = Object.fromEntries(ids.map((id) => [id, minRounds + Math.floor(rng() * (maxRounds - minRounds + 1))]));
  return { ids, inventory };
}

export function createDraft(rng) {
  // Legacy cluster and shrapnel remain playable in duel and practice. The
  // Classic shop draws from the 35 weapons in the planned Pocket Tanks set.
  const pool = HAND_POOL.filter((id) => id !== 'cluster' && id !== 'shrapnel');
  return { candidates: shuffledPool(rng, pool).slice(0, SHOP.candidates), player: [], enemy: [], picksPerSide: SHOP.picksPerSide };
}

/**
 * What a commander expects from a round while the shop is open: its damage,
 * weighted by the points multiplier the rules pay for it. Rounds that only move
 * ground score nothing, so they rank last and are taken when nothing better is
 * left on the table.
 */
export function draftValue(id) {
  const ammo = AMMO[id];
  if (!ammo) return 0;
  return (ammo.stats?.damage ?? 0) * (ammo.score?.weight ?? 1);
}

/** The strongest round still on the table, ties broken by seeded shop order. */
export function bestDraftPick(draft, skip = null) {
  let best = null;
  let bestValue = -1;
  for (const id of draft.candidates) {
    if (id === skip || draft.player.includes(id) || draft.enemy.includes(id)) continue;
    const value = draftValue(id);
    if (value > bestValue) {
      best = id;
      bestValue = value;
    }
  }
  return best;
}

/** Complete one round of the draft, with the player taking the first pick. */
export function pickDraftRound(draft, id) {
  if (!draft || draft.player.length >= draft.picksPerSide) return false;
  const claimed = new Set([...draft.player, ...draft.enemy]);
  if (!draft.candidates.includes(id) || claimed.has(id)) return false;
  // The opponent takes the strongest round it can still get, exactly as the
  // player does: a shop where only one side drafts well is not a fair match.
  const opponentPick = bestDraftPick(draft, id);
  if (!opponentPick) return false;
  draft.player.push(id);
  draft.enemy.push(opponentPick);
  return true;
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
  const stage = payloadOf(ammo, 'submunitions')?.stages[stageIndex - 1];
  if (!stage) return ammo;
  return defineWeapon({
    ...ammo,
    payload: ammo.payload.map((entry) => entry.type === 'explosion' ? {
      ...entry,
      damage: entry.damage * (stage.damageScale ?? 1),
      radius: entry.radius * (stage.radiusScale ?? 1),
    } : entry),
    craterRadius: ammo.craterRadius * (stage.craterScale ?? 1),
    craterDepth: ammo.craterDepth * (stage.craterScale ?? 1),
    presentation: {
      ...ammo.presentation,
      trailColor: stage.trailColor ?? ammo.presentation.trailColor,
      shellColor: stage.shellColor ?? ammo.presentation.shellColor,
      projectileScale: stage.projectileScale ?? ammo.presentation.projectileScale,
    },
  });
}

export function getAmmo(id) {
  return AMMO[id] ?? AMMO.standard;
}