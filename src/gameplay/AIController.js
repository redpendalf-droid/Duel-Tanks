import * as THREE from 'three';
import { AI, BALLISTICS, WORLD } from '../core/GameConfig.js';
import { clamp, gaussianRandom } from '../core/MathUtils.js';
import { AMMO, AMMO_ORDER, getStageAmmo, powerToSpeed } from './AmmoCatalog.js';
import { simulateShot } from './Ballistics.js';

const _impact = new THREE.Vector3();
const _shooterCenter = new THREE.Vector3();
const _targetCenter = new THREE.Vector3();

const now = () => performance.now();

/**
 * Opposing commander.
 *
 * It prices candidate shots with exactly the ballistics the live shell uses,
 * then picks a round with the valuation table stored on the ammunition itself
 * (`ammo.ai`). The search is staged so eleven weapons stay affordable:
 *
 *   1. a wide, cheap net over every round the crew still holds,
 *   2. a local sweep for the three rounds that survived it,
 *   3. a micro-grid for the winner.
 *
 * Every pass is time budgeted, and `resumePlanning()` continues an unfinished
 * search on later frames; simulation results are memoised by
 * (round, angles, power, terrain revision, target hull).
 */
export class AIController {
  constructor({ shooter, target, terrain, combat, tanks, difficulty = 0.62 }) {
    this.shooter = shooter;
    this.target = target;
    this.terrain = terrain;
    this.combat = combat;
    this.tanks = tanks;
    this.difficulty = difficulty;
    this.missStreak = 0;
    this.lastPlan = null;
    this.thinking = false;
    this.search = null;
    this.cache = new Map();
    this.simulations = 0;
  }

  createContext() {
    return { terrain: this.terrain, tanks: this.tanks };
  }

  /* ------------------------------------------------------------------ */
  /* Situation                                                          */
  /* ------------------------------------------------------------------ */

  /**
   * Everything the valuation table needs to know about the exchange. Derived
   * from the battlefield only, never from the aim, so every candidate shares it.
   */
  describeSituation() {
    const shooter = this.shooter;
    const target = this.target;
    const terrain = this.terrain;
    const distance = Math.hypot(target.x - shooter.x, target.z - shooter.z);
    const targetRatio = target.getHealthRatio();
    const ownRatio = shooter.getHealthRatio();
    const midX = (target.x + shooter.x) / 2;
    const midZ = (target.z + shooter.z) / 2;
    const shoulderX = midX - (target.x - shooter.x) * 0.22;
    const ridgeHeight = Math.max(
      terrain.heightAt(midX, midZ) - terrain.heightAt(shooter.x, shooter.z),
      terrain.heightAt(shoulderX, midZ) - terrain.heightAt(shooter.x, shooter.z),
    );
    _shooterCenter.copy(shooter.getDamageCenter());
    _targetCenter.copy(target.getDamageCenter());
    const lineOfSight = this.combat.hasLineOfSight(_shooterCenter, _targetCenter);
    const depression = _shooterCenter.y - _targetCenter.y;
    return {
      distance,
      targetRatio,
      ownRatio,
      ridgeHeight,
      lineOfSight,
      depression,
      // A crew that cannot be seen straight down the barrel is dug in: the
      // answer is a shell that arrives from above or from below.
      dugIn: !lineOfSight || ridgeHeight > 1.4,
      targetId: target.id,
      targetHull: `${target.id}:${target.x.toFixed(1)}:${target.z.toFixed(1)}:${target.health}`,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Valuation                                                          */
  /* ------------------------------------------------------------------ */

  ammoTable(ammoId) {
    return AMMO[ammoId]?.ai ?? {};
  }

  /** Rounds the crew holds and that the situation does not rule out. */
  usableAmmo(situation) {
    return this.availableAmmo()
      .filter((id) => {
        const entry = this.ammoTable(id);
        // A scarce round is held back while the target is nearly finished.
        if (entry.minTargetRatio && situation.targetRatio < entry.minTargetRatio) return false;
        return true;
      })
      .slice(0, AI.maxWeapons);
  }

  /** Shells this crew may actually fire: its dealt hand, in slot order. */
  availableAmmo() {
    const hand = this.shooter.hand?.length ? this.shooter.hand : AMMO_ORDER;
    return hand.filter((id) => this.shooter.canUseAmmo(id));
  }

  /**
   * Situational value of a round: the terms the plan calls for - earthworks as
   * cover, tunnels against a dug-in crew, burning ground, a long flight for a
   * bouncing shell. Pure function of the candidate, the round and the situation.
   */
  situationalBonus(entry, candidate, situation) {
    const { distance, targetRatio, ownRatio, ridgeHeight, dugIn } = situation;
    // A round that cannot even reach the neighbourhood of the target has no
    // situational value: it is being spent on terrain, not on the enemy.
    const reaches = candidate.closestDistance <= 18;
    switch (entry.preferWhen) {
      case 'cover': {
        // A wall buys a turn: the crew prices it as the shell it will not have to
        // take. It only pays when trading fire is losing anyway, so the threshold
        // is steep, while throwing dirt at a hull we cannot reach is a waste.
        if (!reaches) return -3;
        const desperate = clamp((0.5 - ownRatio) / 0.25, 0, 1);
        const value = 12 * clamp(candidate.damage / 30, 0.25, 1) + desperate * 60;
        return value - (ridgeHeight > 1.6 ? 3 : 0);
      }
      case 'trench':
        // Burrowing reaches a hull that flat fire cannot.
        return (dugIn ? 5.5 : 1.2) + (situation.lineOfSight ? 0 : 2.5);
      case 'attrition': {
        if (!reaches) return -3;
        const hazard = candidate.ammo.hazard ?? {};
        // Fire is worth more the longer it burns and the more armour is left to
        // wear down; it is wasted on a burning wreck.
        return (
          (hazard.turns ?? 2) * 1.2 +
          (hazard.damagePerTurn ?? 6) * 0.4 * (0.5 + targetRatio) +
          (dugIn ? 2.5 : 0)
        );
      }
      case 'area':
        return (distance < 28 ? -2.5 : 1.4) - (ridgeHeight > 2.5 ? 2 : 0);
      case 'far':
        return distance > 62 ? 2.4 : -0.6;
      case 'near':
        return distance < 34 ? 2.2 : 0;
      case 'finisher':
        return 0;
      case 'mobility':
        // Nothing for the commander to roll away from yet: a last resort.
        return -2.5;
      default:
        return 0;
    }
  }

  chooseAmmo(candidates, situation = this.describeSituation()) {
    let best = null;
    for (const candidate of candidates) {
      if (!candidate) continue;
      const entry = this.ammoTable(candidate.ammoId);
      let cost = entry.cost ?? 0;
      if (this.shooter.inventory[candidate.ammoId] <= 1) cost += 0.06;

      let score = candidate.score * (1 - cost);
      if (this.target.health - candidate.damage <= 0) score += 8;
      if (entry.finishRatio && situation.targetRatio <= entry.finishRatio) {
        score += entry.finishBonus ?? 0;
      }
      if (entry.baselineBonus) score += entry.baselineBonus;
      score += this.situationalBonus(entry, candidate, situation);

      if (!best || score > best.adjustedScore) {
        best = { ...candidate, adjustedScore: score };
      }
    }
    return best;
  }

  /* ------------------------------------------------------------------ */
  /* Single shot evaluation                                             */
  /* ------------------------------------------------------------------ */

  /** One candidate: simulate it, price it, remember it. */
  evaluateShot({ ammoId, elevation, power, azimuth = 0, situation, sampleEvery = 5 }) {
    const cacheKey = [
      ammoId,
      elevation.toFixed(2),
      power.toFixed(2),
      azimuth.toFixed(2),
      sampleEvery,
      this.terrain.revision ?? 0,
      situation.targetHull,
      this.shooter.x.toFixed(1),
    ].join('|');
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const ammo = AMMO[ammoId];
    const shooter = this.shooter;
    const target = this.target;
    const previousElevation = shooter.aim.elevation;
    const previousAzimuth = shooter.aim.azimuth;
    shooter.setAim(elevation, azimuth, true);
    shooter.snapAim();
    const muzzle = shooter.getMuzzleState();
    const speed = powerToSpeed(power, ammo, BALLISTICS);
    const shot = {
      position: muzzle.origin,
      direction: muzzle.direction,
      speed,
      gravity: WORLD.gravity,
      ammo,
    };
    const prediction = simulateShot({
      shot,
      context: this.createContext(),
      ignoreTankId: shooter.id,
      collect: true,
      sampleEvery,
      targetPoint: target.getDamageCenter(),
    });
    shooter.setAim(previousElevation, previousAzimuth, true);
    this.simulations += 1;

    if (!prediction.impacts.length) {
      this.remember(cacheKey, null);
      return null;
    }

    let damage = 0;
    let direct = false;
    let closestDistance = Number.POSITIVE_INFINITY;
    let mainImpact = null;
    for (const impact of prediction.impacts) {
      if (impact.dud || impact.type === 'out' || impact.type === 'expired') continue;
      mainImpact ??= impact;
      _impact.set(impact.point.x, impact.point.y, impact.point.z);
      closestDistance = Math.min(closestDistance, _impact.distanceTo(_targetCenter));
      const isDirect = impact.type === 'tank' && impact.tankId === target.id;
      if (isDirect) direct = true;
      // Fragments of a staged shell hit with their own declared strength, so the
      // estimate matches what resolveExplosion will do.
      damage += this.combat.estimateDamage({
        position: _impact,
        ammo: getStageAmmo(ammo, impact.stage ?? 0),
        targetTank: target,
        direct: isDirect,
      });
    }

    let minClearance = Number.POSITIVE_INFINITY;
    const points = prediction.trajectory ?? [];
    for (let i = 1; i < points.length - 1; i += 1) {
      const point = points[i];
      minClearance = Math.min(minClearance, point.y - this.terrain.heightAt(point.x, point.z));
    }
    if (!Number.isFinite(minClearance)) minClearance = 0;

    const selfDamage = mainImpact
      ? this.combat.estimateDamage({
          position: mainImpact.point,
          ammo: getStageAmmo(ammo, mainImpact.stage ?? 0),
          targetTank: shooter,
        })
      : 0;

    let score = damage;
    if (direct) score += 10;
    if (!Number.isFinite(closestDistance)) closestDistance = 120;
    score -= Math.min(9, closestDistance * 0.055);
    // A bouncing shell spends its flight rolling, and a long arc is not a
    // drawback for a round that is meant to arrive late.
    const flightWeight = ammo.bounce?.count > 0 ? 0.12 : 0.42;
    score -= Math.min(4, prediction.duration * flightWeight);
    score += clamp((minClearance - 0.6) * 0.22, 0, 2.4);
    score -= Math.max(0, 24 - elevation) * 0.09;
    score -= target.alive ? selfDamage * 1.6 : 0;

    const candidate = {
      ammoId,
      ammo,
      elevation,
      power,
      azimuth,
      damage,
      direct,
      closestDistance,
      minClearance,
      flightTime: prediction.duration,
      prediction,
      score,
      shot,
    };
    this.remember(cacheKey, candidate);
    return candidate;
  }

  remember(key, candidate) {
    if (this.cache.size >= AI.cacheLimit) {
      // Map keeps insertion order: the oldest entry is the first key.
      this.cache.delete(this.cache.keys().next().value);
    }
    this.cache.set(key, candidate);
  }

  /* ------------------------------------------------------------------ */
  /* Staged search                                                      */
  /* ------------------------------------------------------------------ */

  /** Grid rows: one elevation with a list of powers. The unit of work. */
  rowsFor(ammoId, situation, phase) {
    const rows = [];
    if (phase === 'coarse') {
      for (const elevation of AI.coarseElevations) {
        rows.push({ ammoId, elevation, powers: AI.coarsePowers, sampleEvery: AI.coarseSample });
      }
      return rows;
    }
    return rows;
  }

  offsets(center, span, step) {
    const values = [];
    for (let offset = -span; offset <= span; offset += step) {
      values.push(center + offset);
    }
    return values;
  }

  rowQueue(ammoId, center, { elevationSpan, elevationStep, powerSpan, powerStep, sampleEvery }) {
    const rows = [];
    for (const elevation of this.offsets(center.elevation, elevationSpan, elevationStep)) {
      if (elevation < BALLISTICS.minElevation || elevation > BALLISTICS.maxElevation) continue;
      const powers = this.offsets(center.power, powerSpan, powerStep).filter(
        (power) => power >= BALLISTICS.minPower && power <= BALLISTICS.maxPower,
      );
      rows.push({ ammoId, elevation, powers, sampleEvery });
    }
    return rows;
  }

  buildCoarseQueue(situation) {
    const queue = [];
    for (const ammoId of this.usableAmmo(situation)) {
      queue.push(...this.rowsFor(ammoId, situation, 'coarse'));
    }
    return queue;
  }

  buildRefineQueue(situation, coarse) {
    const perWeapon = new Map();
    for (const candidate of coarse) {
      if (!candidate) continue;
      const current = perWeapon.get(candidate.ammoId);
      if (!current || candidate.score > current.score) perWeapon.set(candidate.ammoId, candidate);
    }
    const top = [...perWeapon.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, AI.refineWeapons);
    const queue = [];
    for (const center of top) {
      queue.push(
        ...this.rowQueue(center.ammoId, center, {
          elevationSpan: AI.refineElevation,
          elevationStep: AI.refineElevationStep,
          powerSpan: AI.refinePower,
          powerStep: AI.refinePowerStep,
          sampleEvery: AI.refineSample,
        }),
      );
    }
    return { queue, top };
  }

  applyRow(row, situation, results) {
    for (const power of row.powers) {
      const candidate = this.evaluateShot({
        ammoId: row.ammoId,
        elevation: row.elevation,
        power,
        situation,
        sampleEvery: row.sampleEvery,
      });
      if (candidate) results.push(candidate);
    }
  }

  /**
   * One unit of work: a single grid row. Returns false when the search is over,
   * which keeps long searches splittable across frames.
   */
  advanceSearch() {
    const search = this.search;
    if (!search || search.phase === 'done') return false;
    this.stepSearch();
    search.done = search.phase === 'done';
    return !search.done;
  }

  stepSearch() {
    const search = this.search;

    if (search.phase === 'coarse') {
      if (search.queue.length) {
        this.applyRow(search.queue.shift(), search.situation, search.coarse);
        return true;
      }
      const { queue, top } = this.buildRefineQueue(search.situation, search.coarse);
      search.refineCenters = top;
      search.coarse = [];
      if (queue.length) {
        search.phase = 'refine';
        search.queue = queue;
      } else {
        search.phase = 'done';
      }
      return true;
    }

    if (search.phase === 'refine') {
      if (search.queue.length) {
        this.applyRow(search.queue.shift(), search.situation, search.refine);
        return true;
      }
      const best = this.bestOf(search.refine, search.refineCenters);
      search.best = best;
      if (best) {
        search.phase = 'polish';
        search.queue = this.rowQueue(best.ammoId, best, {
          elevationSpan: AI.polishElevation,
          elevationStep: AI.polishElevationStep,
          powerSpan: AI.polishPower,
          powerStep: AI.polishPowerStep,
          sampleEvery: AI.polishSample,
        });
        search.polish = [];
      } else {
        search.phase = 'done';
      }
      return true;
    }

    if (search.phase === 'polish') {
      if (search.queue.length) {
        this.applyRow(search.queue.shift(), search.situation, search.polish);
        return true;
      }
      search.best = this.bestOf(search.polish, [search.best]);
      search.phase = 'done';
      return true;
    }

    return false;
  }

  bestOf(candidates, fallback = []) {
    let best = null;
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (!best || candidate.score > best.score) best = candidate;
    }
    for (const candidate of fallback) {
      if (!candidate) continue;
      if (!best || candidate.score > best.score) best = candidate;
    }
    return best;
  }

  /** Runs the search until the deadline; returns true when it is finished. */
  drainSearch(budgetMs) {
    const search = this.search;
    if (!search) return true;
    const deadline = now() + budgetMs;
    while (search.phase !== 'done' && now() < deadline) {
      this.advanceSearch();
    }
    search.done = search.phase === 'done';
    return search.done;
  }

  /* ------------------------------------------------------------------ */
  /* Planning entry points                                              */
  /* ------------------------------------------------------------------ */

  beginSearch(situation) {
    const search = {
      situation,
      phase: 'coarse',
      queue: [],
      coarse: [],
      refine: [],
      polish: [],
      refineCenters: [],
      best: null,
      done: false,
      simulations: 0,
    };
    search.queue = this.buildCoarseQueue(situation);
    if (search.queue.length === 0) search.phase = 'done';
    this.search = search;
    return search;
  }

  planShot({ budgetMs = AI.planBudgetMs } = {}) {
    this.thinking = true;
    const situation = this.describeSituation();
    const previousElevation = this.shooter.aim.elevation;
    const previousAzimuth = this.shooter.aim.azimuth;
    const search = this.beginSearch(situation);
    search.previousElevation = previousElevation;
    search.previousAzimuth = previousAzimuth;
    this.drainSearch(budgetMs);
    return this.publishPlan();
  }

  /**
   * Continues an unfinished plan on a later frame. Returns a sharper plan, or
   * null when there is nothing left to refine.
   */
  resumePlanning({ budgetMs = AI.resumeBudgetMs } = {}) {
    const search = this.search;
    if (!search || search.done) return null;
    this.thinking = true;
    this.drainSearch(budgetMs);
    return this.publishPlan();
  }

  /** Turns the current search state into a firing plan. */
  publishPlan() {
    const search = this.search;
    const situation = search?.situation ?? this.describeSituation();
    if (!search) {
      return this.fallbackPlan();
    }
    const pool = search.polish.length
      ? search.polish
      : search.refine.length
        ? search.refine
        : search.coarse;
    const best = this.chooseAmmo(pool, situation) ?? this.chooseAmmo([search.best].filter(Boolean), situation);

    if (!best) {
      const plan = this.fallbackPlan();
      plan.truncated = !search.done;
      this.shooter.setAim(search.previousElevation ?? 52, search.previousAzimuth ?? 0, true);
      this.lastPlan = plan;
      this.thinking = !search.done;
      return plan;
    }

    // A real commander is not a laser: add human-like aiming error, softened
    // after repeated misses to keep the duel flowing.
    const skillError = (1 - this.difficulty) * 1.65;
    const missRelief = Math.max(0.55, 1 - this.missStreak * 0.13);
    const angleSigma = (1.15 + skillError * 0.9) * missRelief;
    const powerSigma = (1.5 + skillError * 1.1) * missRelief;
    const azimuthSigma = (0.4 + skillError * 0.6) * missRelief;

    const elevation = clamp(
      best.elevation + gaussianRandom() * angleSigma,
      BALLISTICS.minElevation,
      BALLISTICS.maxElevation,
    );
    const power = clamp(
      best.power + gaussianRandom() * powerSigma,
      BALLISTICS.minPower,
      BALLISTICS.maxPower,
    );
    const azimuth = clamp(
      best.azimuth + gaussianRandom() * azimuthSigma,
      BALLISTICS.minAzimuth,
      BALLISTICS.maxAzimuth,
    );

    if (search.previousElevation !== undefined) {
      this.shooter.setAim(search.previousElevation, search.previousAzimuth, true);
    }

    const plan = {
      ammoId: best.ammoId,
      ammo: best.ammo,
      elevation,
      power,
      azimuth,
      expectedDamage: best.damage,
      direct: best.direct,
      confidence: clamp(0.48 + best.score / 85, 0.35, 0.96),
      predictedImpact: best.prediction.impacts[0]?.point ?? null,
      flightTime: best.flightTime,
      reason: best.direct ? 'DIRECT SOLUTION' : best.damage > 0 ? 'SPLASH SOLUTION' : 'BALLISTIC SEARCH',
      truncated: !search.done,
      simulations: search.simulations,
      stage: search.phase,
    };
    this.lastPlan = plan;
    this.thinking = !search.done;
    return plan;
  }

  fallbackPlan() {
    const previousElevation = this.shooter.aim.elevation;
    const previousAzimuth = this.shooter.aim.azimuth;
    this.shooter.setAim(previousElevation, previousAzimuth, true);
    const fallbackAmmo = this.availableAmmo()[0] ?? 'standard';
    return {
      ammoId: fallbackAmmo,
      elevation: 52,
      power: 70,
      azimuth: 0,
      expectedDamage: 0,
      confidence: 0.1,
      fallback: true,
      truncated: false,
    };
  }

  /**
   * Full single-round evaluation, used by the HUD tools and the tests. Runs the
   * whole staged search for one round without touching the planned search state.
   */
  evaluateAmmo(ammoId, precise = true) {
    const situation = this.describeSituation();
    const saved = this.search;
    this.search = {
      situation,
      phase: 'coarse',
      queue: this.rowsFor(ammoId, situation, 'coarse'),
      coarse: [],
      refine: [],
      polish: [],
      refineCenters: [],
      best: null,
      done: false,
    };
    // The guard is a safety net: a search that cannot finish is a bug, not a
    // reason to lock the frame up.
    let guard = 0;
    if (precise) {
      while (!this.search.done && guard < 512) {
        guard += 1;
        this.advanceSearch();
      }
    } else {
      while (!this.search.done && this.search.phase === 'coarse' && guard < 512) {
        guard += 1;
        this.advanceSearch();
      }
      this.search.done = true;
      this.search.phase = 'done';
    }
    const best =
      this.bestOf(this.search.polish) ??
      this.bestOf(this.search.refine, this.search.refineCenters) ??
      this.bestOf(this.search.coarse) ??
      this.search.best;
    this.search = saved;
    return best;
  }

  notifyResult(summary) {
    if (!summary) return;
    if (summary.totalDamage > 0) {
      this.missStreak = 0;
    } else {
      this.missStreak += 1;
    }
  }

  reset() {
    this.missStreak = 0;
    this.lastPlan = null;
    this.thinking = false;
    this.search = null;
    this.cache.clear();
    this.simulations = 0;
  }
}