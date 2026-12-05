import { COMBAT, DEFAULT_MODE, MODES } from '../core/GameConfig.js';

/**
 * The single place where a match decides its outcome. Both victory models
 * (`duel`: armour, `classic`: ten volleys scored by points) run through
 * `resolveOutcome`, so the game loop, the HUD and the tests cannot drift apart.
 *
 * Every function here is pure: no DOM, no Three.js, no randomness.
 */

export const OUTCOME = Object.freeze({
  victory: 'victory',
  defeat: 'defeat',
  draw: 'draw',
});

export const OUTCOME_REASON = Object.freeze({
  ongoing: 'ongoing',
  destroyed: 'destroyed',
  points: 'points',
});

export function getMode(modeId) {
  return Object.hasOwn(MODES, modeId) ? MODES[modeId] : MODES[DEFAULT_MODE];
}

/** Signed points for one hit, before adding it to the shooter's score. */
export function scoreHit(hit, ammo, { directBonus = COMBAT.directHitMultiplier } = {}) {
  const amount = Number(hit?.scoreBase ?? hit?.amount) || 0;
  if (amount <= 0) return 0;
  const proximity = hit.direct ? directBonus : 1;
  const weight = ammo?.score?.weight ?? ammo?.scoreWeight ?? 1;
  const points = Math.round(amount * proximity * weight);
  return hit.self && points ? -points : points;
}

/**
 * Net points from a crew's shot, including all submunition hits and penalties.
 *
 * @param {{impacts?:Array, owner?:object, ammo?:object}} result  volley result
 */
export function scoreVolley(result = {}, { directBonus } = {}) {
  const owner = result.owner ?? null;
  let total = 0;
  for (const impact of result.impacts ?? []) {
    const summary = impact?.summary;
    if (!summary) continue;
    const ammo = summary.ammo ?? result.ammo ?? null;
    for (const hit of summary.hits ?? []) {
      const self = hit?.self || (owner !== null && hit?.tank === owner);
      total += scoreHit(self ? { ...hit, self } : hit, ammo, { directBonus });
    }
  }
  return total;
}

/** Volley limit of a mode, or Infinity when the match is not scored by volleys. */
export function volleyLimit(modeId) {
  return getMode(modeId).volleys;
}

/** True when the mode ends on a volley limit and is decided on points. */
export function isScoredMode(modeId) {
  return Number.isFinite(volleyLimit(modeId));
}

export function bothAlive(alive) {
  return Boolean(alive?.player && alive?.enemy);
}

/** How many volleys are left in the given mode (Infinity in a duel). */
export function volleysRemaining(modeId, volleysPlayed) {
  const limit = getMode(modeId).volleys;
  if (!Number.isFinite(limit)) return Infinity;
  return Math.max(0, limit - Math.max(0, volleysPlayed));
}

/**
 * @param {object} [params]
 * @param {string} [params.mode]            'duel' | 'classic'
 * @param {{player:boolean, enemy:boolean}} [params.alive]
 * @param {{player:number, enemy:number}} [params.scores]  points in classic
 * @param {number} [params.volleysPlayed]   completed volleys (player + AI)
 * @returns {{finished:boolean, outcome:string|null, reason:string, scores:object}}
 */
export function resolveOutcome({ mode = DEFAULT_MODE, alive = {}, scores = {}, volleysPlayed = 0 } = {}) {
  const playerAlive = Boolean(alive.player);
  const enemyAlive = Boolean(alive.enemy);
  const normalizedScores = {
    player: Number(scores.player) || 0,
    enemy: Number(scores.enemy) || 0,
  };
  const ongoing = { finished: false, outcome: null, reason: OUTCOME_REASON.ongoing, scores: normalizedScores };

  const rules = getMode(mode);
  if (rules.training) return ongoing;

  // Classic mode ends on the volley limit and is decided by points.
  const limit = rules.volleys;
  if (Number.isFinite(limit)) {
    if (volleysPlayed < limit) return ongoing;
    if (normalizedScores.player > normalizedScores.enemy) {
      return { finished: true, outcome: OUTCOME.victory, reason: OUTCOME_REASON.points, scores: normalizedScores };
    }
    if (normalizedScores.enemy > normalizedScores.player) {
      return { finished: true, outcome: OUTCOME.defeat, reason: OUTCOME_REASON.points, scores: normalizedScores };
    }
    return { finished: true, outcome: OUTCOME.draw, reason: OUTCOME_REASON.points, scores: normalizedScores };
  }

  // Duel ends when either crew is destroyed.
  if (!playerAlive && !enemyAlive) {
    return { finished: true, outcome: OUTCOME.draw, reason: OUTCOME_REASON.destroyed, scores: normalizedScores };
  }
  if (!enemyAlive) {
    return { finished: true, outcome: OUTCOME.victory, reason: OUTCOME_REASON.destroyed, scores: normalizedScores };
  }
  if (!playerAlive) {
    return { finished: true, outcome: OUTCOME.defeat, reason: OUTCOME_REASON.destroyed, scores: normalizedScores };
  }

  return ongoing;
}