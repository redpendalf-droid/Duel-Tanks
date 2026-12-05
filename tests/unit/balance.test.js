import { describe, expect, it } from 'vitest';
import { MODES } from '../../src/core/GameConfig.js';
import { mulberry32 } from '../../src/core/MathUtils.js';
import {
  AMMO_ORDER,
  bestDraftPick,
  createDraft,
  draftValue,
  getAmmo,
  pickDraftRound,
} from '../../src/gameplay/AmmoCatalog.js';
import { OUTCOME } from '../../src/gameplay/BattleRules.js';
import { runMatches } from '../support/simulator.js';

/**
 * Balance and soft-lock guard.
 *
 * The plan asks for two things this suite can prove without a browser: a match
 * always reaches an ending the rules recognise, and the numbers a release ships
 * with are sane. Both are measured by playing whole matches headlessly with the
 * shipping terrain, combat rules, projectile system, shop and commander.
 *
 * Every run is seeded end to end (board, draft, aim error), so these are
 * assertions on a fixed sample, not a lottery: a failure here means the rules or
 * the commander changed, never that the sample drifted.
 */

const CLASSIC_VOLLEYS = MODES.classic.volleys;

/** The counters that would mean a battle hangs forever. */
function expectNoHang(run) {
  expect(run.softLocks, `unfinished matches: ${run.softLocks}`).toBe(0);
  expect(run.stalledVolleys, `shells that never landed: ${run.stalledVolleys}`).toBe(0);
  expect(run.brokenHeights, `unreadable heights: ${run.brokenHeights}`).toBe(0);
}

describe('match balance', () => {
  it('plays a classic match to the last volley with both crews on the scoreboard', () => {
    const run = runMatches({ matches: 1, mode: 'classic', player: 'ai', enemy: 'ai', seed: 5 });
    expectNoHang(run);
    const match = run.results[0];

    // Ten volleys each is the whole rule: the match ends on the clock, not early.
    expect(match.finished).toBe(true);
    expect(match.volleysPlayed).toBe(CLASSIC_VOLLEYS);
    expect(match.shots.player).toBe(CLASSIC_VOLLEYS);
    expect(match.shots.enemy).toBe(CLASSIC_VOLLEYS);

    // Both crews score, and nobody is left with a hand it could not spend.
    expect(match.scores.player).toBeGreaterThan(0);
    expect(match.scores.enemy).toBeGreaterThan(0);
    expect(match.fallbacks).toBe(0);
    expect(match.reason).toBe('points');

    // The announced outcome is the score comparison, nothing else.
    const expected = match.scores.player > match.scores.enemy
      ? OUTCOME.victory
      : match.scores.player < match.scores.enemy ? OUTCOME.defeat : OUTCOME.draw;
    expect(match.outcome).toBe(expected);
  }, 120_000);

  it('lets the commander outscore a crew that fires at random', () => {
    const run = runMatches({ matches: 1, mode: 'classic', player: 'ai', enemy: 'random', seed: 5 });
    expectNoHang(run);
    expect(run.averagePoints.player).toBeGreaterThan(run.averagePoints.enemy);
    expect(run.averagePointSpread).toBeGreaterThan(0);
    expect(run.tally.player).toBeGreaterThan(run.tally.enemy);
    // A crew that aims properly still lands on the board, not on an empty field:
    // the random side is allowed to score nothing, the commander is not.
    expect(run.averagePoints.player).toBeGreaterThan(0);
  }, 120_000);

  it('ends a duel on a wreck instead of the clock', () => {
    const run = runMatches({ matches: 1, mode: 'duel', player: 'ai', enemy: 'ai', seed: 9 });
    expectNoHang(run);
    const match = run.results[0];
    expect(match.finished).toBe(true);
    expect(match.reason).toBe('destroyed');
    expect([OUTCOME.victory, OUTCOME.defeat]).toContain(match.outcome);
    // Armour decides a duel, so it has to end well before any volley cap.
    expect(match.volleysPlayed).toBeLessThan(40);
  }, 120_000);

  it('replays a seed bit for bit', () => {
    const options = { matches: 1, mode: 'duel', player: 'ai', enemy: 'ai', seed: 9 };
    const first = runMatches(options).results[0];
    const second = runMatches(options).results[0];
    const shape = (match) => ({
      scores: match.scores,
      dealt: match.dealt,
      rounds: match.roundsFired,
      volleys: match.volleysPlayed,
      outcome: match.outcome,
    });
    expect(shape(second)).toEqual(shape(first));
  }, 120_000);
});

describe('weapon shop balance', () => {
  it('prices every round in the catalogue', () => {
    for (const id of AMMO_ORDER) {
      const value = draftValue(id);
      expect(Number.isFinite(value), `${id} has no shop value`).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
    // A shell that scores is worth more than one that only moves ground.
    const scoring = AMMO_ORDER.filter((id) => getAmmo(id).stats.damage > 0);
    const ground = AMMO_ORDER.filter((id) => getAmmo(id).stats.damage === 0);
    const cheapestScoring = Math.min(...scoring.map(draftValue));
    const bestGround = Math.max(...ground.map(draftValue));
    expect(cheapestScoring).toBeGreaterThan(bestGround);
  });

  it('takes the strongest round on the table for whichever crew is picking', () => {
    const draft = createDraft(mulberry32(1337));
    const ranked = [...draft.candidates].sort((a, b) => draftValue(b) - draftValue(a));
    expect(bestDraftPick(draft)).toBe(ranked[0]);

    for (let round = 0; round < draft.picksPerSide; round += 1) {
      const before = draft.enemy.length;
      const id = bestDraftPick(draft);
      expect(pickDraftRound(draft, id)).toBe(true);
      // The opponent answers with the best round still on the table, so a good
      // player pick cannot starve it the way a first-damaging-in-shop-order did.
      expect(draft.enemy).toHaveLength(before + 1);
      const remaining = draft.candidates.filter((candidate) => !draft.player.includes(candidate) && !draft.enemy.includes(candidate));
      const taken = draft.enemy[draft.enemy.length - 1];
      if (remaining.length) {
        const strongestLeft = Math.max(...remaining.map(draftValue));
        expect(draftValue(taken)).toBeGreaterThanOrEqual(strongestLeft);
      }
    }
    // Every candidate is claimed exactly once, ten picks a side.
    expect(draft.player).toHaveLength(MODES.classic.volleys);
    expect(draft.enemy).toHaveLength(MODES.classic.volleys);
    expect(new Set([...draft.player, ...draft.enemy]).size).toBe(draft.candidates.length);
  });

  it('hands the same shop to a player who picks worse', () => {
    // A player who takes the weakest round now still gets a hand, and the
    // opponent still gets a full one: the shop can never stall the draft.
    const draft = createDraft(mulberry32(4242));
    const ranked = [...draft.candidates].sort((a, b) => draftValue(a) - draftValue(b));
    for (let round = 0; round < draft.picksPerSide; round += 1) {
      const id = ranked.find((candidate) => !draft.player.includes(candidate) && !draft.enemy.includes(candidate));
      expect(pickDraftRound(draft, id)).toBe(true);
    }
    expect(draft.player).toHaveLength(MODES.classic.volleys);
    expect(draft.enemy).toHaveLength(MODES.classic.volleys);
    expect(pickDraftRound(draft, draft.candidates[0])).toBe(false);
  });
});
