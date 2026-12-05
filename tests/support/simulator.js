import * as THREE from 'three';
import {
  AI,
  BALLISTICS,
  COMBAT,
  WIND,
  WORLD,
} from '../../src/core/GameConfig.js';
import { mulberry32 } from '../../src/core/MathUtils.js';
import {
  AMMO_ORDER,
  bestDraftPick,
  createDraft,
  dealDuelHand,
  getAmmo,
  handWithRounds,
  pickDraftRound,
  powerToSpeed,
} from '../../src/gameplay/AmmoCatalog.js';
import { minAimElevation, payloadOf } from '../../src/gameplay/WeaponSpec.js';
import {
  OUTCOME,
  OUTCOME_REASON,
  getMode,
  isScoredMode,
  resolveOutcome,
  scoreHit,
  scoreVolley,
} from '../../src/gameplay/BattleRules.js';
import { AIController } from '../../src/gameplay/AIController.js';
import { CombatSystem } from '../../src/gameplay/CombatSystem.js';
import { HazardSystem } from '../../src/gameplay/HazardSystem.js';
import { ProjectileSystem } from '../../src/world/ProjectileSystem.js';
import { Terrain } from '../../src/world/Terrain.js';
import { createTank, installCanvasStub } from '../unit/helpers.js';

/**
 * Headless match simulator.
 *
 * Phase 8 of the plan asks for a match simulator that reports win rate and
 * average points, so the balance of a whole release can be judged without a
 * browser. Everything here is the shipping code: the real heightfield, the real
 * combat rules, the real projectile system, the real Weapon Shop draft and the
 * real commander. Only the renderer, the audio and the HUD are stubbed out.
 *
 * The two axes a run can vary are:
 *   - `mode`     classic (10 scored volleys), duel (last hull standing), practice;
 *   - `policies` how a crew picks its rounds and its aim: `ai` (the shipped
 *     commander) or `random` (uniform legal aim / uniform draft pick).
 *
 * A run is reproducible: the board seed, the hand stream and each commander's
 * aim error all come from the run seed, so the same options replay exactly.
 */

const noop = () => {};

/** Largest number of frames a single live shell may occupy before we call it a stall. */
const MAX_VOLLEY_FRAMES = 1800;

/* -------------------------------------------------------------------------- */
/* Battlefield                                                                */
/* -------------------------------------------------------------------------- */

function eventBus(events) {
  const listeners = new Map();
  return {
    events,
    emit(type, payload) {
      events.push({ type, payload });
      for (const handler of listeners.get(type) ?? []) handler(payload);
    },
    on(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
      return () => {};
    },
  };
}

/** The effect surface `CombatSystem` and `HazardSystem` expect; all of it silent. */
function silentEffects() {
  return {
    explosion: noop,
    smoke: noop,
    trail: noop,
    airburst: noop,
    addLight: noop,
    flame: noop,
    muzzleFlash: noop,
    addDecal: noop,
  };
}

/**
 * One battlefield with two hulls on the standard platforms.
 *
 * @param {{mode?:string, seed?:number, armour?:number, wind?:object}} [options]
 */
export function createBattle({ mode = 'classic', seed = 872341, armour = COMBAT.maxHealth, wind = null } = {}) {
  const scene = new THREE.Scene();
  const terrain = new Terrain(scene, { seed });
  const player = createTank({
    id: 'player',
    x: -WORLD.tankX,
    z: WORLD.tankZ,
    baseY: terrain.heightAt(-WORLD.tankX, WORLD.tankZ),
    groups: ['hull', 'turret'],
    maxHealth: armour,
    facingSign: 1,
  });
  const enemy = createTank({
    id: 'enemy',
    x: WORLD.tankX,
    z: WORLD.tankZ,
    baseY: terrain.heightAt(WORLD.tankX, WORLD.tankZ),
    groups: ['hull', 'turret'],
    maxHealth: armour,
    facingSign: -1,
  });
  const tanks = [player, enemy];
  const events = [];
  const bus = eventBus(events);
  const effects = silentEffects();
  const combat = new CombatSystem({ terrain, tanks, effects, scenery: null, bus });
  combat.preserveArmour = Boolean(getMode(mode).preserveArmour);
  const hazards = new HazardSystem({ scene, terrain, tanks, combat, effects, bus });
  const projectiles = new ProjectileSystem({ scene, terrain, tanks, effects, combat });

  // Mirrors `Game.onCombatResolved`: a resolved blast is what leaves fire behind.
  bus.on('combat:resolved', (summary) => {
    if (payloadOf(summary.ammo, 'hazard')) {
      hazards.spawn({ position: summary.point, ammo: summary.ammo, ownerTank: summary.owner ?? null });
    }
  });

  const battle = {
    mode,
    seed,
    scene,
    terrain,
    player,
    enemy,
    tanks,
    events,
    bus,
    effects,
    combat,
    hazards,
    projectiles,
    wind: { x: Number(wind?.x) || 0, z: Number(wind?.z) || 0, level: wind?.level ?? WIND.defaultLevel },
    controllers: { player: null, enemy: null },
    // One seeded stream per commander for the human-like aim error: two crews
    // never share a stream, and a seed always replays the same error sequence.
    aim: { player: mulberry32((seed ^ 0x9e3779b9) >>> 0), enemy: mulberry32((seed ^ 0x85ebca6b) >>> 0) },
    draws: { player: [], enemy: [] },
  };
  player.moveSteps = 0;
  enemy.moveSteps = 0;
  player.opponents = [enemy];
  enemy.opponents = [player];
  return battle;
}

/** The commander instance that fights for `side`, created on first use. */
function controllerFor(battle, side) {
  if (battle.controllers[side]) return battle.controllers[side];
  const shooter = side === 'player' ? battle.player : battle.enemy;
  const target = side === 'player' ? battle.enemy : battle.player;
  const controller = new AIController({
    shooter,
    target,
    terrain: battle.terrain,
    combat: battle.combat,
    hazards: battle.hazards,
    tanks: battle.tanks,
    difficulty: AI.matchDifficulty,
    random: battle.aim[side],
  });
  controller.wind = battle.wind;
  battle.controllers[side] = controller;
  return controller;
}

/* -------------------------------------------------------------------------- */
/* Loadouts                                                                   */
/* -------------------------------------------------------------------------- */

function installHand(tank, hand) {
  tank.hand = [...hand.ids];
  tank.inventory = { ...hand.inventory };
}

/**
 * How the player's seat spends a shop pick. A `random` crew drafts blindly, as a
 * human who does not read the shop would; the enemy seat always answers through
 * `pickDraftRound`, which takes the strongest round left, exactly as the game does.
 */
function pickFor(draft, policy, rng) {
  const claimed = new Set([...draft.player, ...draft.enemy]);
  const free = draft.candidates.filter((id) => !claimed.has(id));
  if (!free.length) return null;
  if (policy === 'random') return free[Math.min(free.length - 1, Math.floor(rng() * free.length))];
  return bestDraftPick(draft);
}

/**
 * Deals both crews their rounds the way their mode does it.
 *
 * Classic runs the real Weapon Shop: twenty candidates, ten picks a side, one
 * round each. Duel deals two five-weapon hands with finite reserves. Practice
 * hands out everything, unlimited, as the training range does.
 *
 * `draft: 'mirror'` deals the shop as usual but gives both crews the same ten
 * rounds. It isolates what the board and the turn order are worth from what the
 * draft seat is worth, which is the difference a balance run has to name.
 *
 * @returns {{ids:string[], inventory:object}|null} the draft, when there was one
 */
export function dealLoadouts(battle, {
  policies = { player: 'ai', enemy: 'ai' },
  rng = mulberry32(1),
  draft: draftMode = 'shop',
} = {}) {
  if (battle.mode === 'practice') {
    for (const tank of battle.tanks) installHand(tank, handWithRounds(AMMO_ORDER, Infinity));
    return null;
  }
  if (battle.mode === 'duel') {
    const playerHand = dealDuelHand(rng);
    installHand(battle.player, playerHand);
    installHand(battle.enemy, draftMode === 'mirror' ? playerHand : dealDuelHand(rng));
    return null;
  }
  const draft = createDraft(rng);
  for (let pick = 0; pick < draft.picksPerSide; pick += 1) {
    const id = pickFor(draft, policies.player, rng);
    if (!id) break;
    pickDraftRound(draft, id);
  }
  installHand(battle.player, handWithRounds(draft.player, 1));
  installHand(battle.enemy, handWithRounds(draftMode === 'mirror' ? draft.player : draft.enemy, 1));
  battle.draws.player = [...draft.player];
  battle.draws.enemy = [...(draftMode === 'mirror' ? draft.player : draft.enemy)];
  return draft;
}

/* -------------------------------------------------------------------------- */
/* Aim                                                                        */
/* -------------------------------------------------------------------------- */

function randomAim(shooter, rng) {
  const rounds = shooter.hand?.filter((id) => shooter.canUseAmmo(id)) ?? [];
  if (!rounds.length) return null;
  const ammoId = rounds[Math.min(rounds.length - 1, Math.floor(rng() * rounds.length))];
  const ammo = getAmmo(ammoId);
  const minimum = minAimElevation(ammo);
  const span = Math.max(0, BALLISTICS.maxElevation - minimum);
  return {
    ammoId,
    ammo,
    elevation: minimum + rng() * span,
    power: BALLISTICS.minPower + rng() * (BALLISTICS.maxPower - BALLISTICS.minPower),
    azimuth: BALLISTICS.minAzimuth + rng() * (BALLISTICS.maxAzimuth - BALLISTICS.minAzimuth),
  };
}

/**
 * Asks the shipped commander for a firing plan and lets it finish its search.
 * The game plays the search out in slices across the aim animation; here it runs
 * to completion in one call, which is also what makes a run reproducible: a
 * timing-bounded search would stop on a different candidate on a slower machine.
 */
function commanderPlan(battle, side, tactics) {
  const controller = controllerFor(battle, side);
  let plan = controller.planShot({ tactics, budgetMs: Number.POSITIVE_INFINITY });
  // A plan that is still truncated needs one more drain; loop defensively in
  // case a future search refuses to converge.
  for (let slice = 0; plan?.truncated && slice < AI.maxTurnSlices; slice += 1) {
    const sharper = controller.resumePlanning({ budgetMs: Number.POSITIVE_INFINITY });
    if (!sharper) break;
    plan = sharper;
  }
  return plan?.ammoId ? plan : null;
}

function planFor(battle, side, policy, tactics, rng) {
  const shooter = side === 'player' ? battle.player : battle.enemy;
  if (policy === 'ai') {
    const plan = commanderPlan(battle, side, tactics);
    if (plan && shooter.canUseAmmo(plan.ammoId)) return { ...plan, fallback: false };
  } else {
    const plan = randomAim(shooter, rng);
    if (plan) return plan;
  }
  // A crew that cannot plan still has to spend its turn: it fires the first
  // round it holds on a plain ballistic arc, exactly like `Game.fireEnemy`
  // does when the search comes back empty.
  const ammoId = shooter.hand?.find((id) => shooter.canUseAmmo(id));
  if (!ammoId) return null;
  return {
    ammoId,
    ammo: getAmmo(ammoId),
    elevation: BALLISTICS.initialElevation,
    power: AI.emergencyPower,
    azimuth: BALLISTICS.initialAzimuth,
    fallback: true,
  };
}

/* -------------------------------------------------------------------------- */
/* Volleys                                                                    */
/* -------------------------------------------------------------------------- */

function buildShot(battle, shooter, ammo, aim) {
  shooter.setAim(aim.elevation, aim.azimuth, true, minAimElevation(ammo));
  shooter.snapAim();
  const muzzle = shooter.getMuzzleState();
  return {
    position: ammo.delivery === 'self'
      ? { x: shooter.x, y: shooter.baseY, z: shooter.z }
      : muzzle.origin,
    direction: muzzle.direction,
    speed: powerToSpeed(aim.power, ammo, BALLISTICS),
    power: aim.power,
    gravity: WORLD.gravity,
    wind: battle.wind,
    ammo,
  };
}

/**
 * Runs one shell from the muzzle to its last impact.
 *
 * @returns {{impacts:Array, frames:number, stalled:boolean}}
 */
export function fireVolley(battle, { shooter, target, ammo, elevation, power, azimuth = 0 }) {
  const shot = buildShot(battle, shooter, ammo, { elevation, power, azimuth });
  const targetPoint = target.getDamageCenter().clone();
  const impacts = [];
  const volley = battle.projectiles.launch({
    shot,
    ammo,
    ownerTank: shooter,
    targetPoint,
    onImpact: (impact) => impacts.push(impact),
  });
  let frames = 0;
  while (!volley.done && frames < MAX_VOLLEY_FRAMES) {
    battle.projectiles.update(1 / 60);
    frames += 1;
  }
  const stalled = !volley.done;
  if (stalled) battle.projectiles.clear?.();

  let dealt = 0;
  let selfDamage = 0;
  for (const impact of impacts) {
    for (const hit of impact.summary?.hits ?? []) {
      if (hit.tank === target) dealt += hit.amount;
      if (hit.tank === shooter) selfDamage += hit.amount;
    }
    for (const impulse of impact.summary?.impulses ?? []) impulse.tank.applyImpulse(impulse);
  }
  return { shooter, target, impacts, frames, stalled, dealt, selfDamage };
}

/* -------------------------------------------------------------------------- */
/* Match                                                                      */
/* -------------------------------------------------------------------------- */

/** Every height on the field, as the physics sees them. */
export function terrainReport(terrain) {
  let broken = 0;
  let lowest = Infinity;
  let highest = -Infinity;
  for (const height of terrain.heights) {
    if (!Number.isFinite(height)) broken += 1;
    if (height < lowest) lowest = height;
    if (height > highest) highest = height;
  }
  return { broken, lowest, highest };
}

/**
 * Plays one match to its end and returns what the balance report needs.
 *
 * @param {object} battle
 * @param {object} [options]
 * @param {{player:string, enemy:string}} [options.policies]
 * @param {Function} [options.rng]
 * @param {number} [options.maxVolleys]  hard cap; the mode's own limit wins
 */
export function playMatch(battle, {
  policies = { player: 'ai', enemy: 'ai' },
  rng = mulberry32(1),
  maxVolleys = null,
  draft = 'shop',
} = {}) {
  const mode = battle.mode;
  const rules = getMode(mode);
  const limit = Number.isFinite(rules.volleys) ? rules.volleys : Infinity;
  const hardCap = Math.max(1, Math.min(limit, maxVolleys ?? 40));
  const scored = isScoredMode(mode);
  const scores = { player: 0, enemy: 0 };
  const report = {
    mode,
    seed: battle.seed,
    policies: { ...policies },
    scores,
    volleysPlayed: 0,
    shots: { player: 0, enemy: 0 },
    fallbacks: 0,
    stalledVolleys: 0,
    dealt: { player: 0, enemy: 0 },
    selfDamage: { player: 0, enemy: 0 },
    hazardPoints: { player: 0, enemy: 0 },
    roundsFired: { player: [], enemy: [] },
    finished: false,
    outcome: null,
    reason: OUTCOME_REASON.ongoing,
    softLock: false,
    terrain: null,
    draft: battle.draws,
  };

  dealLoadouts(battle, { policies, rng, draft });

  const outcomeNow = () => resolveOutcome({
    mode,
    alive: { player: battle.player.alive, enemy: battle.enemy.alive },
    scores,
    volleysPlayed: report.volleysPlayed,
  });

  /** The fire bites at the end of every single turn, before the next one opens. */
  const burnTurn = (side) => {
    const summary = battle.hazards.tickTurn({ label: `volley-${report.volleysPlayed}-${side}` });
    if (!scored) return;
    for (const hit of summary.hits ?? []) {
      const points = scoreHit(hit, hit.ammo ?? null);
      const owner = hit.owner === battle.player ? 'player' : hit.owner === battle.enemy ? 'enemy' : null;
      if (!owner || !points) continue;
      scores[owner] += points;
      report.hazardPoints[owner] += points;
    }
  };

  for (let volley = 0; volley < hardCap; volley += 1) {
    let complete = true;
    for (const side of ['player', 'enemy']) {
      if (outcomeNow().finished) break;
      const shooter = side === 'player' ? battle.player : battle.enemy;
      const target = side === 'player' ? battle.enemy : battle.player;
      if (!shooter.alive || !target.alive) {
        complete = false;
        break;
      }
      const tactics = {
        scored,
        remaining: Number.isFinite(rules.volleys) ? rules.volleys - volley : Infinity,
        ahead: scored && scores[side] > scores[side === 'player' ? 'enemy' : 'player'],
      };
      const plan = planFor(battle, side, policies[side], tactics, rng);
      if (!plan) {
        // No round left to spend: the crew sits this volley out. Recorded so a
        // test can tell a dry hand apart from a real stall.
        complete = false;
        break;
      }
      shooter.consumeAmmo(plan.ammoId);
      if (plan.fallback) report.fallbacks += 1;
      report.shots[side] += 1;
      report.roundsFired[side].push(plan.ammoId);

      const volleyResult = fireVolley(battle, {
        shooter,
        target,
        ammo: plan.ammo ?? getAmmo(plan.ammoId),
        elevation: plan.elevation,
        power: plan.power,
        azimuth: plan.azimuth ?? 0,
      });
      if (volleyResult.stalled) report.stalledVolleys += 1;
      report.dealt[side] += volleyResult.dealt;
      report.selfDamage[side] += volleyResult.selfDamage;

      const points = scoreVolley({ impacts: volleyResult.impacts, owner: shooter, ammo: plan.ammo ?? getAmmo(plan.ammoId) });
      scores[side] += points;
      battle.controllers[side]?.notifyResult({ totalDamage: volleyResult.dealt });

      burnTurn(side);
    }

    if (!complete) break;
    report.volleysPlayed = volley + 1;
    if (outcomeNow().finished) break;
  }

  // A scored match must always reach its volley limit; a duel must always end
  // on a wreck. Anything else is the soft-lock the plan warns about. Practice is
  // the exception: a training range has no ending by design.
  const decision = outcomeNow();
  report.finished = decision.finished;
  report.outcome = decision.outcome;
  report.reason = decision.reason;
  report.terrain = terrainReport(battle.terrain);
  report.softLock = !decision.finished && !rules.training;
  report.scores = decision.scores;
  return report;
}

/* -------------------------------------------------------------------------- */
/* Run                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Plays `matches` matches with the same policies and folds the results into a
 * win rate, an average score and the counters a balance test asserts on.
 *
 * @param {object} [options]
 * @param {number} [options.matches]
 * @param {string} [options.mode]
 * @param {string} [options.player]  `ai` | `random`
 * @param {string} [options.enemy]   `ai` | `random`
 * @param {number} [options.seed]    run seed: board, hands and aim error
 * @param {'shop'|'mirror'} [options.draft]  mirror deals both crews the same hand
 */
export function runMatches({
  matches = 6,
  mode = 'classic',
  player = 'ai',
  enemy = 'random',
  seed = 1,
  maxVolleys = null,
  draft = 'shop',
} = {}) {
  const restore = typeof globalThis.document === 'undefined' ? installCanvasStub() : () => {};
  const results = [];
  try {
    for (let index = 0; index < matches; index += 1) {
      const rng = mulberry32((seed + index * 2654435761) >>> 0);
      // Every match gets its own board so a run never inherits a crater from the
      // previous one, and the run seed still decides which board it gets.
      const battle = createBattle({ mode, seed: (seed * 7919 + index * 104729) >>> 0 });
      results.push(playMatch(battle, {
        policies: { player, enemy },
        rng,
        maxVolleys,
        draft,
      }));
    }
  } finally {
    restore();
  }

  const tally = { player: 0, enemy: 0, draw: 0, open: 0 };
  const sum = { player: 0, enemy: 0 };
  let volleys = 0;
  let fallbacks = 0;
  let stalled = 0;
  let softLocks = 0;
  let brokenHeights = 0;
  for (const result of results) {
    // `open` is a training range that has no ending by design, not a draw.
    if (result.outcome === OUTCOME.victory) tally.player += 1;
    else if (result.outcome === OUTCOME.defeat) tally.enemy += 1;
    else if (result.outcome === OUTCOME.draw) tally.draw += 1;
    else tally.open += 1;
    sum.player += result.scores.player;
    sum.enemy += result.scores.enemy;
    volleys += result.volleysPlayed;
    fallbacks += result.fallbacks;
    stalled += result.stalledVolleys;
    if (result.softLock) softLocks += 1;
    brokenHeights += result.terrain?.broken ?? 0;
  }
  const count = results.length || 1;

  return {
    mode,
    policies: { player, enemy },
    draft,
    seed,
    matches: results.length,
    tally,
    winRate: tally.player / count,
    lossRate: tally.enemy / count,
    drawRate: tally.draw / count,
    openRate: tally.open / count,
    averagePoints: { player: sum.player / count, enemy: sum.enemy / count },
    averageVolleys: volleys / count,
    averagePointSpread: (sum.player - sum.enemy) / count,
    fallbacks,
    stalledVolleys: stalled,
    softLocks,
    brokenHeights,
    results,
  };
}

/** Human-readable one-liner per run, used by the CLI and by failing assertions. */
export function formatRun(run) {
  const pct = (value) => `${(value * 100).toFixed(0)}%`;
  const points = (value) => value.toFixed(1).padStart(5);
  return [
    `${run.mode.padEnd(8)} ${`${run.policies.player}/${run.policies.enemy}`.padEnd(13)}`,
    `${(run.draft ?? 'shop').padEnd(6)}`,
    `seed ${String(run.seed).padStart(4)}`,
    `matches ${String(run.matches).padStart(3)}`,
    `win ${pct(run.winRate).padStart(4)}`,
    `loss ${pct(run.lossRate).padStart(4)}`,
    `draw ${pct(run.drawRate).padStart(4)}`,
    `points ${points(run.averagePoints.player)} : ${points(run.averagePoints.enemy)}`,
    `spread ${run.averagePointSpread.toFixed(1).padStart(6)}`,
    `volleys ${run.averageVolleys.toFixed(1)}`,
    run.openRate ? `open ${pct(run.openRate).padStart(4)}` : '',
    run.softLocks ? `SOFT-LOCKS ${run.softLocks}` : '',
    run.stalledVolleys ? `STALLS ${run.stalledVolleys}` : '',
    run.fallbacks ? `fallbacks ${run.fallbacks}` : '',
  ].filter(Boolean).join('  ');
}
