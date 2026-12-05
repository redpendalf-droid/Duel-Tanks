import { describe, expect, it } from 'vitest';
import { COMBAT, MODES } from '../../src/core/GameConfig.js';
import {
  OUTCOME,
  OUTCOME_REASON,
  bothAlive,
  getMode,
  isScoredMode,
  resolveOutcome,
  scoreHit,
  scoreVolley,
  volleyLimit,
  volleysRemaining,
} from '../../src/gameplay/BattleRules.js';

const alive = (player, enemy) => ({ player, enemy });

describe('scoreHit', () => {
  it('rounds damage, rewards direct hits and honours scoreWeight', () => {
    expect(scoreHit({ amount: 40, direct: false }, { scoreWeight: 1 })).toBe(40);
    expect(scoreHit({ amount: 40, direct: true }, { scoreWeight: 1 })).toBe(
      Math.round(40 * COMBAT.directHitMultiplier),
    );
    expect(scoreHit({ amount: 40, direct: false }, { scoreWeight: 1.5 })).toBe(60);
  });

  it('penalizes self-damage and ignores misses or a missing payload', () => {
    expect(scoreHit({ amount: 40, direct: true, self: true }, { scoreWeight: 2 })).toBe(-100);
    expect(scoreHit({ amount: 0 }, { scoreWeight: 1 })).toBe(0);
    expect(scoreHit(null, { scoreWeight: 1 })).toBe(0);
  });

  it('applies the direct bonus once and preserves zero score weights', () => {
    expect(scoreHit({ amount: 45, scoreBase: 36, direct: true }, { score: { weight: 1 } })).toBe(45);
    expect(scoreHit({ amount: 45, scoreBase: 36, direct: true }, { score: { weight: 0 } })).toBe(0);
  });

  it('treats a missing weight as neutral', () => {
    expect(scoreHit({ amount: 10 }, undefined)).toBe(10);
  });
});

describe('resolveOutcome: duel mode', () => {
  it('keeps the match running while both crews are alive', () => {
    const decision = resolveOutcome({ mode: 'duel', alive: alive(true, true), scores: {}, volleysPlayed: 3 });
    expect(decision.finished).toBe(false);
    expect(decision.outcome).toBeNull();
    expect(decision.reason).toBe(OUTCOME_REASON.ongoing);
  });

  it('ends on destruction regardless of the volley count', () => {
    expect(resolveOutcome({ mode: 'duel', alive: alive(true, false) }).outcome).toBe(OUTCOME.victory);
    expect(resolveOutcome({ mode: 'duel', alive: alive(false, true) }).outcome).toBe(OUTCOME.defeat);
    expect(resolveOutcome({ mode: 'duel', alive: alive(false, false) }).outcome).toBe(OUTCOME.draw);
    const destroyed = resolveOutcome({ mode: 'duel', alive: alive(true, false), volleysPlayed: 99 });
    expect(destroyed.reason).toBe(OUTCOME_REASON.destroyed);
  });
});

describe('resolveOutcome: classic mode', () => {
  it('runs until the configured volley limit', () => {
    const limit = MODES.classic.volleys;
    const before = resolveOutcome({
      mode: 'classic',
      alive: alive(true, true),
      scores: { player: 10, enemy: 0 },
      volleysPlayed: limit - 1,
    });
    expect(before.finished).toBe(false);

    const after = resolveOutcome({
      mode: 'classic',
      alive: alive(true, true),
      scores: { player: 10, enemy: 0 },
      volleysPlayed: limit,
    });
    expect(after.finished).toBe(true);
    expect(after.outcome).toBe(OUTCOME.victory);
    expect(after.reason).toBe(OUTCOME_REASON.points);
  });

  it('decides defeats and draws on points', () => {
    const limit = MODES.classic.volleys;
    const loss = resolveOutcome({
      mode: 'classic',
      alive: alive(true, true),
      scores: { player: 12, enemy: 31 },
      volleysPlayed: limit,
    });
    expect(loss.outcome).toBe(OUTCOME.defeat);

    const draw = resolveOutcome({
      mode: 'classic',
      alive: alive(true, true),
      scores: { player: 12, enemy: 12 },
      volleysPlayed: limit,
    });
    expect(draw.outcome).toBe(OUTCOME.draw);
    expect(draw.reason).toBe(OUTCOME_REASON.points);
  });

  it('ignores armour status and compares signed scores only at the limit', () => {
    const decision = resolveOutcome({
      mode: 'classic',
      alive: alive(false, true),
      scores: { player: 99, enemy: 0 },
      volleysPlayed: 1,
    });
    expect(decision.finished).toBe(false);
    const finished = resolveOutcome({ scores: { player: -9, enemy: -13 }, volleysPlayed: MODES.classic.volleys });
    expect(finished.outcome).toBe(OUTCOME.victory);
    expect(finished.reason).toBe(OUTCOME_REASON.points);
  });
});

describe('scoreVolley', () => {
  const player = { id: 'player' };
  const enemy = { id: 'enemy' };
  const hit = (tank, amount, direct = false) => ({ tank, amount, direct });
  const impact = (hits, ammo = { scoreWeight: 1 }) => ({ summary: { hits, ammo } });

  it('subtracts self-damage from the points earned against the opponent', () => {
    const result = {
      owner: player,
      impacts: [impact([hit(enemy, 40), hit(player, 12, true)])],
    };
    expect(scoreVolley(result)).toBe(25);
  });

  it('adds up every impact of a clustered volley and weights the shell', () => {
    const result = {
      owner: enemy,
      ammo: { scoreWeight: 1 },
      impacts: [
        impact([hit(player, 10)], { scoreWeight: 0.5 }),
        impact([hit(player, 10)], { scoreWeight: 0.5 }),
        impact([hit(player, 20, true)], { scoreWeight: 1 }),
      ],
    };
    expect(scoreVolley(result)).toBe(5 + 5 + Math.round(20 * COMBAT.directHitMultiplier));
  });

  it('honours the mode direct bonus', () => {
    const result = { owner: player, impacts: [impact([hit(enemy, 36, true)])] };
    expect(scoreVolley(result, { directBonus: 2 })).toBe(72);
    expect(scoreVolley(result, { directBonus: MODES.classic.scoreDirectBonus })).toBe(
      Math.round(36 * MODES.classic.scoreDirectBonus),
    );
  });

  it('returns zero for misses, empty volleys and malformed results', () => {
    expect(scoreVolley({ owner: player, impacts: [impact([])] })).toBe(0);
    expect(scoreVolley({ owner: player, impacts: [{ summary: { hits: [hit(enemy, 0)] } }] })).toBe(0);
    expect(scoreVolley({ owner: player, impacts: [{}, null, undefined] })).toBe(0);
    expect(scoreVolley()).toBe(0);
  });
});

describe('BattleRules helpers', () => {
  it('exposes the volley limit of each mode', () => {
    expect(volleyLimit('duel')).toBe(Infinity);
    expect(volleyLimit('classic')).toBe(MODES.classic.volleys);
    expect(isScoredMode('duel')).toBe(false);
    expect(isScoredMode('classic')).toBe(true);
  });

  it('falls back to the default mode for unknown ids', () => {
    expect(getMode('nope')).toBe(MODES.classic);
    expect(getMode('classic')).toBe(MODES.classic);
  });

  it('reports remaining volleys and crew status', () => {
    expect(volleysRemaining('duel', 4)).toBe(Infinity);
    expect(volleysRemaining('classic', 4)).toBe(MODES.classic.volleys - 4);
    expect(volleysRemaining('classic', 99)).toBe(0);
    expect(bothAlive(alive(true, true))).toBe(true);
    expect(bothAlive(alive(true, false))).toBe(false);
    expect(bothAlive(undefined)).toBe(false);
  });
});