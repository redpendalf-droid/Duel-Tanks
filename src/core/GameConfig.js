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
  /** Steps a tank may spend before it has to aim and fire. */
  stepsPerRound: 4,
  /** Length of one step in world units along the tank's facing axis. */
  stepDistance: 3.5,
  /** Seconds a single step animation takes (fire is locked until it ends). */
  duration: 0.55,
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

export const BALLISTICS = Object.freeze({
  fixedStep: 1 / 120,
  maxFlightTime: 18,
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
});

export const COMBAT = Object.freeze({
  maxHealth: 120,
  directHitMultiplier: 1.25,
  blockedLineOfSightMultiplier: 0.62,
  minDamage: 1,
  settlingDelay: 0.95,
});

export const TURN = Object.freeze({
  aiThinkDelay: 900,
  aiAimDuration: 1500,
  volleySettleDelay: 900,
  gameOverDelay: 1400,
  // Tests can accelerate presentation delays with the ?test=1 query flag.
  testDelayScale: 0.08,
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
    scoreDirectBonus: 1.25,
    tagline: 'Бой до полного уничтожения машины',
    rule: 'БРОНЯ РЕШАЕТ',
  }),
  classic: Object.freeze({
    id: 'classic',
    title: '10 ЗАЛПОВ',
    short: 'ОЧКИ',
    volleys: 10,
    scoreDirectBonus: 1.25,
    tagline: 'Десять залпов, победа по очкам',
    rule: 'ОЧКИ РЕШАЮТ',
  }),
});

export const MODE_ORDER = Object.freeze(['duel', 'classic']);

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
  planBudgetMs: 6,
  resumeBudgetMs: 4,
  cacheLimit: 512,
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
});

/**
 * Weapon hand dealt before every battle, Pocket Tanks style: a small random
 * loadout instead of a fixed arsenal. Finite rounds are spent for good, so a
 * hand that runs dry is replaced by a fresh one.
 */
export const HAND = Object.freeze({
  size: 4,
  /* Seed used while ?test=1 is set, so runs stay reproducible. */
  testSeed: 0x5eed10,
});

export const DEFAULT_MODE = 'duel';