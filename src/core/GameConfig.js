/**
 * Central tuning surface for the game. Gameplay code must not hard-code
 * magic numbers that belong here.
 */
export const WORLD = Object.freeze({
  minX: -76,
  maxX: 76,
  minZ: -30,
  maxZ: 30,
  terrainXSegments: 240,
  terrainZSegments: 44,
  tankX: 40,
  tankZ: 0,
  gravity: 26,
  fogNear: 78,
  fogFar: 225,
});

// Vertical limits of the deformable heightfield. The floor is the lowest
// point a crater may reach, the ceiling the highest point a builder mound
// may reach.
export const TERRAIN = Object.freeze({
  floor: -2.2,
  ceiling: 27,
  minDeformationRadius: 0.8,
  volume: Object.freeze({
    sampleSpacing: 0.25,
    wallThickness: 0.75,
    wallWidth: 9,
    hullHalfLength: 2.35,
    hullHalfWidth: 1.5,
    hullHeight: 3.58,
    hullSkin: 0.1,
    hullCenter: 1.75,
    tunnelRampSlope: 0.76,
    tunnelCarveRadius: 4.5,
    tunnelHeight: 4.25,
    excavationRadius: 6,
  }),
  crater: Object.freeze({
    scorchRadiusScale: 1.55, falloff: 1.45, innerRimCenter: 0.92, innerRimWidth: 0.22,
    innerRimHeight: 0.16, outerRimRadius: 1.35, outerRimCenter: 0.98,
    outerRimWidth: 0.18, outerRimHeight: 0.18,
  }),
  mound: Object.freeze({ skirtRadiusScale: 1.45, falloff: 0.85, crownHeight: 0.12, crownBase: 0.88, skirtFalloff: 1.6, skirtHeight: 0.32 }),
});

export const CAMERA = Object.freeze({
  fov: 43,
  distance: 76,
  height: 20.5,
  targetHeight: 8.4,
  minFov: 36,
  maxFov: 50,
  // The tanks live at x = ±40; a small horizontal follow keeps whichever one
  // drives off its platform inside the frame.
  followLimit: 14,
  // On narrow canvases the horizontal field of view shrinks, so the rig pulls
  // back until both hulls sit inside this fraction of the half-width.
  fitHalfWidth: 44,
  fitFill: 0.82,
});

export const MOVE = Object.freeze({
  stepsPerMatch: 4,
  stepsPerRound: 4,
  /** Length of one step in world units along the tank's facing axis. */
  stepDistance: 6,
  /** Seconds a single step animation takes (fire is locked until it ends). */
  duration: 0.5,
  /**
   * Walkability limits. Tuned against the generated heightfield: the spawn
   * platforms are flat (slope ≈ 0.04), the valley walls that must stop a tank
   * are steeper than 1.0, and the descent from the platform sits at 0.4–0.75.
   */
  maxSlope: 0.85,
  /** Steepest average gradient over one step the tank can climb. */
  maxSlopePerStep: 0.7,
  /** Vertical spread across the hull footprint that counts as a wall/ledge. */
  maxRise: 2.4,
  /** Depth of a pocket that counts as a dead end when both sides are steep. */
  maxDrop: 1.1,
  /** Half-length of the sampled hull footprint. */
  footprint: 1.7,
  /** Keep this much room between two hulls (they may never touch). */
  minEnemyDistance: 12,
  /** Margin kept inside the sector bounds so the hull never hangs off the edge. */
  edgeMargin: 7,
});

/**
 * Optional wind, as in Pocket Tanks: a pre-battle setting that bends every
 * shell sideways. `speed` is the number shown to the crews; it scales one
 * uniform horizontal acceleration (`speed * accelerationScale` world units per
 * second²) that the preview, the commander and the live shell all share, so a
 * forecast never disagrees with the shot it predicted.
 */
export const WIND = Object.freeze({
  defaultLevel: 'none',
  order: Object.freeze(['none', 'low', 'medium', 'high']),
  levels: Object.freeze({
    none: Object.freeze({ id: 'none', title: 'ШТИЛЬ', short: '0', speed: 0 }),
    low: Object.freeze({ id: 'low', title: 'СЛАБЫЙ', short: '2.4', speed: 2.4 }),
    medium: Object.freeze({ id: 'medium', title: 'СРЕДНИЙ', short: '4.8', speed: 4.8 }),
    high: Object.freeze({ id: 'high', title: 'СИЛЬНЫЙ', short: '7.4', speed: 7.4 }),
  }),
  /** World units per second² of drift for one displayed unit of wind speed. */
  accelerationScale: 0.22,
  /** Share of the drift that shows up as a crosswind on the Z axis. */
  crosswindRatio: 0.22,
});

export const BALLISTICS = Object.freeze({
  fixedStep: 1 / 120,
  maxFlightTime: 18,
  maxAltitude: 160,
  boundaryMargin: 0.8,
  crossingRefinements: 9,
  crestSamples: 3,
  maxStepsPerFrame: 240,
  bounce: Object.freeze({ restitution: 0.55, friction: 0.78, skin: 0.06 }),
  roll: Object.freeze({
    skin: 0.28, entryRetention: 0.7, friction: 2.4, maxSpeed: 26,
    minSpeed: 0.9, maxSteps: 1200, minSlopeProbe: 0.4, boundaryMargin: 0.6,
  }),
  dig: Object.freeze({
    entryRetention: 0.75, decay: 0.55, gravityScale: 0.25,
    floor: -1.2, boundaryMargin: 0.4, minSpeed: 1.2,
  }),
  homing: Object.freeze({ duration: 3, nearLimit: 0.65, captureRadius: 40, aimLift: 0.3, maxLead: 14, turnRate: 1.6 }),
  fragment: Object.freeze({
    count: 5, armTime: 0.2, spread: 2.65, lift: 1.7, fan: 2.1, drift: 1.25,
    rise: 0.25, minVerticalSpeed: 1.4, verticalRetention: 0.12, spawnLift: 0.15,
  }),
  minPower: 30,
  maxPower: 100,
  baseSpeed: 28,
  speedPerPower: 0.62,
  minElevation: 8,
  maxElevation: 82,
  initialElevation: 52,
  // A deliberate near-miss for the opening shot: it lands on the enemy tracks
  // and teaches the player to fine-tune power instead of handing them a hit.
  initialPower: 54,
  initialAzimuth: 0,
  minAzimuth: -10,
  maxAzimuth: 10,
  azimuthIncrement: 0.5,
  keyboardRates: Object.freeze({ elevation: 13, power: 28, azimuth: 5.5 }),
});

export const COMBAT = Object.freeze({
  maxHealth: 120,
  directHitMultiplier: 1.25,
  blockedLineOfSightMultiplier: 0.62,
  minDamage: 1,
  splashFalloff: 1.25,
  lineOfSight: Object.freeze({ nearLimit: 0.8, minSamples: 8, maxSamples: 26, sampleSpacing: 1.4, groundClearance: 0.22 }),
  blastRadiusScale: 2.25,
  craterRadiusScale: 2.9,
  craterDepthScale: 3.4,
  flatBottomRadiusScale: 1.8,
  craterHeightScale: 9,
  craterMinStrength: 0.35,
  deformationMargin: 1.2,
  defaultMoundRadiusScale: 1.3,
  propBlastRadiusScale: 1.55,
  defaultImpulseHorizontal: 8,
  defaultImpulseVertical: 12,
  hazardEdgeDamageRatio: 0.45,
  hazardFalloffDamageRatio: 0.55,
  settlingDelay: 0.95,
});

export const TURN = Object.freeze({
  aiThinkDelay: 900,
  aiAimDuration: 1500,
  volleySettleDelay: 900,
  gameOverDelay: 1400,
  // Tests can accelerate presentation delays with the ?test=1 query flag.
  testDelayScale: 0.08,
  testTimeScale: 2.5,
  aiPlanDelay: 0.12,
  playerBannerDuration: 2200,
  enemyThinkBannerDuration: 1900,
  enemyFireBannerDuration: 1700,
  hitBannerDuration: 2100,
  missBannerDuration: 1800,
  hazardBannerDuration: 1500,
  hudSyncInterval: 0.1,
  maxFrameDelta: 0.05,
  debugStep: 1 / 60,
  minTimeScale: 0.1,
  maxTimeScale: 8,
});

/**
 * Frame budget. The duel is turn-based, so 60 fps is plenty and the static
 * menu is fine at 20. This matters more than it looks: a gaming panel asks for
 * 144 (or more) frames per second, and every rendered frame costs ~10 ms of
 * main-thread time (scene traversal, 500+ draw calls, post-processing) no
 * matter what the GPU is. Capping the loop is therefore the single biggest
 * lever on CPU load and on how hot the machine gets — the renderer is asked for
 * as many frames as the display can show, not as many as the game needs.
 *
 * The loop skips whole frames, so on a 144 Hz panel the effective rate lands on
 * a vsync multiple (48 fps) instead of a true 60. Override per session with
 * `?fps=30` when a machine needs to run cooler still.
 */
export const PERF = Object.freeze({
  frameCap: 60,
  // Menu and result screens show a nearly static backdrop.
  idleFrameCap: 20,
  // A shadow map refresh costs a full extra scene pass, so it runs on a timer
  // instead of every frame. 10 Hz is invisible for a slow sun and moving hulls.
  shadowRefreshInterval: 0.1,
  shadowRefreshIdle: 0.5,
  // The composer's MSAA target is resolved every frame; 2x is indistinguishable
  // from 4x here and cheaper.
  msaaSamples: 2,
});

export const IDENTITIES = Object.freeze({
  player: {
    callsign: 'ГРОМ',
    designation: 'Т-14 «АРКТУР»',
    role: 'ЭКИПАЖ 01',
    accent: 0x58e0c0,
    accentCss: '#58e0c0',
    baseColor: 0x7c927c,
    secondaryColor: 0x5f7462,
    damagedColor: 0x6d573b,
  },
  enemy: {
    callsign: 'ЦЕРБЕР',
    designation: 'K-2 «МАМОНТ»',
    role: 'НЕИЗВЕСТНЫЙ ЭКИПАЖ',
    accent: 0xff7a45,
    accentCss: '#ff7a45',
    baseColor: 0xa56b4b,
    secondaryColor: 0x7a5540,
    damagedColor: 0x6b4a39,
  },
});

export const PALETTE = Object.freeze({
  skyTop: 0x315f7c,
  skyHorizon: 0xf0c98e,
  sun: 0xffe0a4,
  fog: 0xb8b79c,
  grassLow: 0x536c37,
  grassHigh: 0x849553,
  grassDry: 0x8c844c,
  dirt: 0x6c573b,
  rock: 0x7b7462,
  scorch: 0x211b15,
  mountainBack: 0x6b8290,
  mountainMid: 0x526d75,
});

/**
 * Victory models. `duel` is the armour duel the prototype shipped with;
 * `classic` is the Pocket Tanks "10 volleys, win on points" rule set.
 */
export const MODES = Object.freeze({
  duel: Object.freeze({
    id: 'duel',
    title: 'ДУЭЛЬ БРОНИ',
    short: 'ДУЭЛЬ',
    volleys: Infinity,
    tagline: 'Бой до полного уничтожения машины',
    rule: 'БРОНЯ РЕШАЕТ',
  }),
  classic: Object.freeze({
    id: 'classic',
    title: '10 ЗАЛПОВ',
    short: 'ОЧКИ',
    volleys: 10,
    preserveArmour: true,
    scoreDirectBonus: 1.25,
    tagline: 'Десять залпов, победа по очкам',
    rule: 'ОЧКИ РЕШАЮТ',
  }),
  practice: Object.freeze({
    id: 'practice',
    title: 'ТРЕНИРОВКА',
    short: 'ПОЛИГОН',
    volleys: Infinity,
    training: true,
    preserveArmour: true,
    tagline: 'Все боеприпасы · стрельба по мишени',
    rule: 'СВОБОДНАЯ СТРЕЛЬБА',
  }),
});

export const MODE_ORDER = Object.freeze(['classic', 'duel', 'practice']);

// Firing solution overlay: how many trajectories / impact markers the pool
// can draw at once. Scatter shells already needed six; staged weapons such as
// shrapnel need one line per fragment of every generation (1 + 5 + 15).
/**
 * Opposing commander search. The commander never spends more than
 * `planBudgetMs` in a single call: it widens the net during the first frame
 * and keeps narrowing it across the aim animation, so the gunner sees a
 * gradually tightening solution instead of a frozen frame.
 */
export const AI = Object.freeze({
  defaultDifficulty: 0.62,
  matchDifficulty: 0.73,
  emergencyPower: 72,
  fallbackPower: 70,
  fallbackConfidence: 0.1,
  maxEvaluationBatches: 512,
  aimError: Object.freeze({
    difficultyScale: 1.65, minMissRelief: 0.55, reliefPerMiss: 0.13,
    elevationSigma: 1.15, elevationSkillScale: 0.9,
    powerSigma: 1.5, powerSkillScale: 1.1,
    azimuthSigma: 0.4, azimuthSkillScale: 0.6,
  }),
  valuation: Object.freeze({
    ridgeShoulder: 0.22, dugInRidge: 1.4,
    effectReach: 18, outOfReach: -3,
    cover: Object.freeze({
      ownArmourThreshold: 0.5, urgencyRange: 0.25, minPlacementFactor: 0.25,
      baseValue: 12, urgencyBonus: 60, ridgeThreshold: 1.6, ridgePenalty: 3,
    }),
    trench: Object.freeze({ dugInBonus: 5.5, openBonus: 1.2, blockedBonus: 2.5 }),
    attrition: Object.freeze({ turns: 2, damage: 6, turnValue: 1.2, damageValue: 0.4, healthOffset: 0.5, dugInBonus: 2.5 }),
    area: Object.freeze({ nearDistance: 28, nearPenalty: -2.5, distantBonus: 1.4, ridgeThreshold: 2.5, ridgePenalty: 2 }),
    far: Object.freeze({ distance: 62, bonus: 2.4, penalty: -0.6 }),
    near: Object.freeze({ distance: 34, bonus: 2.2 }),
    mobilityPenalty: -2.5, lastRoundCost: 0.06, lethalBonus: 8,
    directBonus: 10, noImpactDistance: 120, maxMissPenalty: 9, missPenaltyPerUnit: 0.055,
    bounceFlightPenalty: 0.12, flightPenalty: 0.42, maxFlightPenalty: 4,
    clearanceBaseline: 0.6, clearanceBonusPerUnit: 0.22, maxClearanceBonus: 2.4,
    lowAngleThreshold: 24, lowAnglePenaltyPerDegree: 0.09, selfDamagePenalty: 1.6,
    baseConfidence: 0.48, confidenceScoreScale: 85, minConfidence: 0.35, maxConfidence: 0.96,
  }),
  planBudgetMs: 6,
  resumeBudgetMs: 4,
  cacheLimit: 1024,
  positionSample: 8,
  moveCost: Object.freeze({ classic: 3.5, duel: 1.5 }),
  maxTurnSlices: 90,
  // Pass 1: a wide, cheap net over every usable round in the hand.
  coarseElevations: [14, 26, 38, 50, 62, 76],
  coarsePowers: [56, 68, 80, 92],
  coarseSample: 12,
  // Pass 2: only the most promising rounds get a local sweep.
  refineWeapons: 3,
  refineElevation: 7,
  refineElevationStep: 2,
  refinePower: 8,
  refinePowerStep: 2.6,
  refineSample: 5,
  // Pass 3: the winner gets a micro-grid for a precise impact.
  polishElevation: 2,
  polishElevationStep: 1,
  polishPower: 3,
  polishPowerStep: 1,
  polishSample: 2,
  // Sanity cap on how many rounds one commander is willing to price.
  maxWeapons: 12,
});

export const PREVIEW = Object.freeze({
  pathPool: 24,
  markerPool: 24,
  decimateStep: 180,
  playerSample: 3,
  refreshInterval: 0.16,
});

export const SHOP = Object.freeze({
  candidates: 20,
  picksPerSide: MODES.classic.volleys,
});

export const DUEL_LOADOUT = Object.freeze({ size: 5, minRounds: 5, maxRounds: 8 });

export const HAND = Object.freeze({
  /* Seed used while ?test=1 is set, so runs stay reproducible. */
  testSeed: 0x5eed11,
});

export const DEFAULT_MODE = 'classic';