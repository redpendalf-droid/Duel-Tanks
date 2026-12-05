import { minAimElevation, payloadOf } from './WeaponSpec.js';
import * as THREE from 'three';
import { AI, BALLISTICS, MODES, WORLD } from '../core/GameConfig.js';
import { clamp, gaussianRandom } from '../core/MathUtils.js';
import { AMMO, AMMO_ORDER, getStageAmmo, powerToSpeed } from './AmmoCatalog.js';
import { directionFromAngles, simulateShot } from './Ballistics.js';

import { BoardEvaluator } from './BoardEvaluator.js';
import { scoreHit } from './BattleRules.js';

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
 *
 * The only randomness it draws is the human-like aim error, and it comes from
 * `random`. Hand it a seeded stream and a whole match replays bit for bit,
 * which is what the balance simulator relies on.
 */
export class AIController {
  constructor({
    shooter, target, terrain, combat, hazards, tanks,
    difficulty = AI.defaultDifficulty,
    random = Math.random,
  }) {
    this.shooter = shooter;
    this.target = target;
    this.terrain = terrain;
    this.combat = combat;
    this.tanks = tanks;
    this.boardEvaluator = new BoardEvaluator({ terrain, combat, hazards, target });
    this.difficulty = difficulty;
    this.random = random;
    this.missStreak = 0;
    this.lastPlan = null;
    this.thinking = false;
    this.search = null;
    this.cache = new Map();
    this.simulations = 0;
    // The commander prices every candidate in the same air the shell will fly
    // through; the game pushes the current vector here on each turn.
    this.wind = { x: 0, z: 0 };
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
    const shoulderX = midX - (target.x - shooter.x) * AI.valuation.ridgeShoulder;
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
      dugIn: !lineOfSight || ridgeHeight > AI.valuation.dugInRidge,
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
        if (!situation.scored && entry.minTargetRatio && situation.targetRatio < entry.minTargetRatio) return false;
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
    const { effectReach, outOfReach, cover, trench, attrition, area, far, near, mobilityPenalty } = AI.valuation;
    const reaches = candidate.closestDistance <= effectReach;
    switch (entry.preferWhen) {
      case 'cover': {
        // A wall buys a turn: the crew prices it as the shell it will not have to
        // take. It only pays when trading fire is losing anyway, so the threshold
        // is steep, while throwing dirt at a hull we cannot reach is a waste.
        if (!reaches) return outOfReach;
        const desperate = clamp((cover.ownArmourThreshold - ownRatio) / cover.urgencyRange, 0, 1);
        const placement = clamp(1 - candidate.closestDistance / effectReach, cover.minPlacementFactor, 1);
        const value = cover.baseValue * placement + desperate * cover.urgencyBonus;
        return value - (ridgeHeight > cover.ridgeThreshold ? cover.ridgePenalty : 0);
      }
      case 'trench':
        // Burrowing reaches a hull that flat fire cannot.
        return (dugIn ? trench.dugInBonus : trench.openBonus) + (situation.lineOfSight ? 0 : trench.blockedBonus);
      case 'attrition': {
        if (!reaches) return outOfReach;
        const hazard = payloadOf(candidate.ammo, 'hazard') ?? {};
        // Fire is worth more the longer it burns and the more armour is left to
        // wear down; it is wasted on a burning wreck.
        return (
          (hazard.turns ?? attrition.turns) * attrition.turnValue +
          (hazard.damagePerTurn ?? attrition.damage) * attrition.damageValue * (attrition.healthOffset + targetRatio) +
          (dugIn ? attrition.dugInBonus : 0)
        );
      }
      case 'area':
        return (distance < area.nearDistance ? area.nearPenalty : area.distantBonus) -
          (ridgeHeight > area.ridgeThreshold ? area.ridgePenalty : 0);
      case 'far':
        return distance > far.distance ? far.bonus : far.penalty;
      case 'near':
        return distance < near.distance ? near.bonus : 0;
      case 'finisher':
        return 0;
      case 'mobility':
        // Nothing for the commander to roll away from yet: a last resort.
        return mobilityPenalty;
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
      if (this.shooter.inventory[candidate.ammoId] <= 1) cost += AI.valuation.lastRoundCost;

      let score = candidate.score - Math.max(0, candidate.score) * cost;
      if (situation.tactical) {
        if (!situation.scored && candidate.damage >= this.target.health) score += 100;
        if (situation.remaining <= 1 && situation.scored) score = candidate.score;
        if (!best || score > best.adjustedScore) best = { ...candidate, adjustedScore: score };
        continue;
      }
      if (this.target.health - candidate.damage <= 0) score += AI.valuation.lethalBonus;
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
    const ammo = AMMO[ammoId];
    if (elevation < minAimElevation(ammo) || power < BALLISTICS.minPower) return null;
    const shooter = situation.position?.shooter ?? this.shooter;
    const pose = situation.position?.pose;
    const cacheKey = [
      ammoId,
      elevation.toFixed(2),
      power.toFixed(2),
      azimuth.toFixed(2),
      sampleEvery,
      this.terrain.revision ?? 0,
      situation.targetHull,
      this.wind.x.toFixed(3), this.wind.z.toFixed(3),
      shooter.x, shooter.baseY, shooter.z, pose?.pitch, pose?.bank,
      situation.tactical ? `${situation.scored}:${situation.remaining}:${situation.ahead}:${shooter.health}:${this.shooter.moveSteps}:${situation.board.fire}:${shooter.inTunnel}:${this.target.inTunnel}:${this.target.buried}` : '',
    ].join('|');
    const cached = this.cache.get(cacheKey);
    if (this.cache.has(cacheKey)) return cached;

    const target = this.target;
    const liveShooter = this.shooter;
    let muzzle;
    if (liveShooter.muzzleForAim) {
      muzzle = liveShooter.muzzleForAim(elevation, azimuth, pose);
    } else if (pose) {
      const origin = liveShooter.getMuzzleState().origin;
      muzzle = {
        origin: { x: origin.x + pose.x - liveShooter.x, y: origin.y + pose.y - liveShooter.baseY, z: origin.z + pose.z - liveShooter.z },
        direction: directionFromAngles(elevation, azimuth, liveShooter.facingSign ?? 1),
      };
    } else {
      const previous = { ...liveShooter.aim };
      try {
        liveShooter.setAim(elevation, azimuth, true, minAimElevation(ammo));
        liveShooter.snapAim();
        muzzle = liveShooter.getMuzzleState();
      } finally {
        Object.assign(liveShooter.aim, previous);
        liveShooter.applyAim?.();
      }
    }
    const speed = powerToSpeed(power, ammo, BALLISTICS);
    const shot = {
      position: ammo.delivery === 'self' ? { x: shooter.x, y: shooter.baseY, z: shooter.z } : muzzle.origin,
      direction: muzzle.direction,
      speed,
      power,
      gravity: WORLD.gravity,
      wind: this.wind,
      ammo,
    };
    const prediction = simulateShot({
      shot,
      context: pose ? { terrain: this.terrain, tanks: [shooter, target] } : this.createContext(),
      ignoreTankId: shooter.id,
      collect: true,
      sampleEvery,
      targetPoint: target.getDamageCenter(),
      trackTunnel: situation.tactical && ammo.id === 'digger',
    });
    this.simulations += 1;
    if (this.search?.situation === situation) this.search.simulations += 1;

    if (!prediction.impacts.length) {
      this.remember(cacheKey, null);
      return null;
    }

    let damage = 0;
    let direct = false;
    let closestDistance = Number.POSITIVE_INFINITY;
    let selfDamage = 0;
    let points = 0;
    const contacts = [];
    const targetCenter = target.getDamageCenter();
    for (const impact of prediction.impacts) {
      if (impact.dud || impact.trace || impact.type === 'out' || impact.type === 'expired') continue;
      contacts.push(impact);
      _impact.set(impact.point.x, impact.point.y, impact.point.z);
      closestDistance = Math.min(closestDistance, _impact.distanceTo(targetCenter));
      if (impact.type === 'tank' && impact.tankId === target.id) direct = true;
      // The commander prices a shot with exactly the estimator the HUD uses,
      // which is the estimator the live explosion obeys.
      const enemyHit = this.combat.estimateImpactDamage({ impact, ammo, targetTank: target });
      const ownHit = this.combat.estimateImpactDamage({ impact, ammo, targetTank: shooter });
      damage += enemyHit;
      selfDamage += ownHit;
      if (situation.scored) {
        const stage = getStageAmmo(ammo, impact.stage);
        const options = { directBonus: MODES.classic.scoreDirectBonus };
        const enemyDirect = impact.type === 'tank' && impact.tankId === target.id;
        const ownDirect = impact.type === 'tank' && impact.tankId === shooter.id;
        const base = payloadOf(stage, 'explosion')?.damage ?? 0;
        if (enemyHit) points += scoreHit({ amount: enemyDirect ? base : enemyHit, direct: enemyDirect }, stage, options);
        if (ownHit) points += scoreHit({ amount: ownDirect ? base : ownHit, direct: ownDirect, self: true }, stage, options);
      }
    }

    let minClearance = Number.POSITIVE_INFINITY;
    const trajectory = prediction.trajectory ?? [];
    for (let i = 1; i < trajectory.length - 1; i += 1) {
      const point = trajectory[i];
      minClearance = Math.min(minClearance, point.y - this.terrain.heightAt(point.x, point.z));
    }
    if (!Number.isFinite(minClearance)) minClearance = 0;

    const weights = AI.valuation;
    const effect = situation.tactical
      ? this.boardEvaluator.effect({ ammo, impacts: contacts, prediction, shooter, situation })
      : { value: 0 };
    let score = situation.scored ? points : damage;
    if (direct && !situation.scored && (!situation.tactical || damage > 0)) score += weights.directBonus;
    if (!Number.isFinite(closestDistance)) closestDistance = weights.noImpactDistance;
    score -= Math.min(weights.maxMissPenalty, closestDistance * weights.missPenaltyPerUnit);
    // A bouncing shell spends its flight rolling, and a long arc is not a
    // drawback for a round that is meant to arrive late.
    const flightWeight = ammo.bounce?.count > 0 ? weights.bounceFlightPenalty : weights.flightPenalty;
    score -= Math.min(weights.maxFlightPenalty, prediction.duration * flightWeight);
    score += clamp((minClearance - weights.clearanceBaseline) * weights.clearanceBonusPerUnit, 0, weights.maxClearanceBonus);
    score -= Math.max(0, weights.lowAngleThreshold - elevation) * weights.lowAnglePenaltyPerDegree;
    if (!situation.scored) score -= selfDamage * weights.selfDamagePenalty;
    score += effect.value;

    const candidate = {
      ammoId,
      ammo,
      tactic: effect.tactic,
      points,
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
      const ammo = AMMO[ammoId];
      if (ammo.delivery === 'hitscan') {
        const minimum = minAimElevation(ammo);
        const distance = Math.hypot(this.target.x - this.shooter.x, this.target.z - this.shooter.z);
        const rise = this.target.getDamageCenter().y - this.shooter.getDamageCenter().y;
        const center = clamp(Math.atan2(rise, distance) * 180 / Math.PI, minimum, BALLISTICS.maxElevation);
        const elevations = this.offsets(center, 4, 1).filter((elevation) => elevation >= minimum);
        return elevations.map((elevation) => ({ ammoId, elevation, powers: [BALLISTICS.initialPower], sampleEvery: AI.coarseSample }));
      }
      if (situation.tactical && ammo.terrain?.mode === 'tunnel' && !ammo.terrain.boreRadius) {
        for (const elevation of [-45, -38, -30, -22, -14, 8, 14]) {
          rows.push({ ammoId, elevation, powers: [30, 34, 38, 42, 48], sampleEvery: AI.positionSample });
        }
      }
      if (situation.tactical && ['wall', 'raise'].includes(ammo.terrain?.mode)) {
        for (const elevation of [8, 12, 18, 24]) {
          rows.push({ ammoId, elevation, powers: [30, 34, 38, 42, 46, 50, 54], sampleEvery: AI.positionSample });
        }
      }
      if (situation.tactical && ammo.terrain?.mode === 'raise') {
        // Ground just outside the hull can raise a taller mound than an airburst.
        const azimuth = 180 / Math.PI * Math.atan2(this.target.z - this.shooter.z, Math.abs(this.target.x - this.shooter.x));
        const edge = 180 / Math.PI * Math.atan2(2.15, Math.abs(this.target.x - this.shooter.x));
        for (const offset of [-edge, edge]) {
          const aim = clamp(azimuth + offset, BALLISTICS.minAzimuth, BALLISTICS.maxAzimuth);
          for (const elevation of AI.coarseElevations) {
            rows.push({ ammoId, elevation, azimuth: aim, powers: AI.coarsePowers, sampleEvery: AI.coarseSample });
          }
        }
      }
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
      const ammo = AMMO[ammoId];
      if (elevation < minAimElevation(ammo) || elevation > BALLISTICS.maxElevation) continue;
      const powers = ammo.delivery === 'hitscan' ? [center.power] : this.offsets(center.power, powerSpan, powerStep).filter(
        (power) => power >= BALLISTICS.minPower && power <= BALLISTICS.maxPower,
      );
      if (powers.length) rows.push({ ammoId, elevation, azimuth: center.azimuth, powers, sampleEvery });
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
      if (!current || this.rank(candidate) > this.rank(current)) perWeapon.set(candidate.ammoId, candidate);
    }
    const top = [...perWeapon.values()]
      .sort((a, b) => this.rank(b) - this.rank(a))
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

  applyRow(queue, situation, results) {
    const row = queue[0];
    const power = row.powers[row.cursor ?? 0];
    row.cursor = (row.cursor ?? 0) + 1;
    if (row.cursor >= row.powers.length) queue.shift();
    const candidate = this.evaluateShot({
      ammoId: row.ammoId,
      elevation: row.elevation,
      azimuth: row.azimuth,
      power,
      situation,
      sampleEvery: row.sampleEvery,
    });
    if (candidate) results.push(candidate);
  }

  /**
   * One unit of work: a single trajectory. Returns false when the search is over,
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
        this.applyRow(search.queue, search.situation, search.coarse);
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
        this.applyRow(search.queue, search.situation, search.refine);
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
        this.applyRow(search.queue, search.situation, search.polish);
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
      if (!best || this.rank(candidate) > this.rank(best)) best = candidate;
    }
    for (const candidate of fallback) {
      if (!candidate) continue;
      if (!best || this.rank(candidate) > this.rank(best)) best = candidate;
    }
    return best;
  }

  rank(candidate) {
    if (!this.search?.situation?.tactical) return candidate.score;
    return this.chooseAmmo([candidate], this.search.situation).adjustedScore;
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

  tacticalSituation(position, options) {
    const board = this.boardEvaluator.describe(position.shooter);
    return {
      ...options, board, position, tactical: true,
      distance: board.distance, ownRatio: this.shooter.getHealthRatio(),
      targetRatio: this.target.getHealthRatio(), targetHull: `${this.target.id}:${this.target.x}:${this.target.baseY}:${this.target.z}:${this.target.health}`,
    };
  }

  startTurn(options, budgetMs = AI.planBudgetMs) {
    if (this.shooter.buried) return { action: 'excavate', truncated: false };
    const positions = this.boardEvaluator.positions(this.shooter).map((position) => this.tacticalSituation(position, options));
    const original = positions[0];
    const queue = [];
    // Compare a small, identical subset of shots at each legal position.
    for (const ammoId of this.usableAmmo(original)) {
      for (const [elevation, power] of [[26, 68], [38, 80], [50, 80], [62, 92]]) {
        for (const situation of positions) queue.push({ ammoId, elevation, power, situation, sampleEvery: AI.positionSample });
      }
    }
    if (positions.length === 1) return { action: 'stay', direction: 0, truncated: false };
    this.maneuver = { positions, queue, index: 0, scores: new Map(), slices: 0 };
    return this.resumeTurn(budgetMs);
  }

  resumeTurn(budgetMs = AI.resumeBudgetMs) {
    const search = this.maneuver;
    const deadline = now() + budgetMs;
    while (search.index < search.queue.length && now() < deadline) {
      const probe = search.queue[search.index++];
      const candidate = this.evaluateShot(probe);
      if (!candidate) continue;
      const score = this.chooseAmmo([candidate], probe.situation).adjustedScore;
      search.scores.set(probe.situation, Math.max(search.scores.get(probe.situation) ?? -Infinity, score));
    }
    // Finish each group of matching probes before comparing positions.
    if (search.index < search.queue.length && (++search.slices < AI.maxTurnSlices || search.index % search.positions.length !== 0)) {
      return { truncated: true };
    }
    const original = search.positions[0];
    const base = search.scores.get(original) ?? -10;
    let best = { direction: 0, value: base };
    for (const situation of search.positions.slice(1)) {
      const benefit = this.boardEvaluator.positionValue(situation.board, original.board, original);
      const cost = original.scored ? AI.moveCost.classic : AI.moveCost.duel;
      const shot = search.scores.get(situation) ?? -10;
      // A sparse probe can miss by a few units. Limit its influence until
      // the full search has refined the shot at the selected position.
      const value = base + clamp(shot - base, -12, 12) + benefit - cost;
      if (value > best.value) best = { direction: situation.position.direction, value };
    }
    this.maneuver = null;
    return { action: best.direction ? 'move' : 'stay', direction: best.direction, truncated: false };
  }

  planShot({ budgetMs = AI.planBudgetMs, tactics = null } = {}) {
    this.thinking = true;
    const situation = tactics ? this.tacticalSituation({ shooter: this.shooter }, tactics) : this.describeSituation();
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
    const pool = search.situation.tactical ? [...search.coarse, ...search.refineCenters, ...search.refine, ...search.polish] : search.polish.length
      ? search.polish
      : search.refine.length
        ? search.refine
        : search.coarse;
    const best = this.chooseAmmo(pool, situation) ?? this.chooseAmmo([search.best].filter(Boolean), situation);

    if (!best) {
      const plan = this.fallbackPlan();
      plan.truncated = !search.done;
      this.shooter.setAim(
        search.previousElevation ?? BALLISTICS.initialElevation,
        search.previousAzimuth ?? BALLISTICS.initialAzimuth,
        true,
      );
      this.lastPlan = plan;
      this.thinking = !search.done;
      return plan;
    }

    // A real commander is not a laser: add human-like aiming error, softened
    // after repeated misses to keep the duel flowing.
    const error = AI.aimError;
    const skillError = (1 - this.difficulty) * error.difficultyScale;
    const missRelief = Math.max(error.minMissRelief, 1 - this.missStreak * error.reliefPerMiss);
    const angleSigma = (error.elevationSigma + skillError * error.elevationSkillScale) * missRelief;
    const powerSigma = (error.powerSigma + skillError * error.powerSkillScale) * missRelief;
    const azimuthSigma = (error.azimuthSigma + skillError * error.azimuthSkillScale) * missRelief;

    const aimError = situation.tactical && (best.tactic || (situation.scored && situation.remaining <= 1)) ? 0 : 1;
    const elevation = clamp(
      best.elevation + aimError * gaussianRandom(this.random) * angleSigma,
      minAimElevation(best.ammo),
      BALLISTICS.maxElevation,
    );
    const power = clamp(
      best.power + aimError * gaussianRandom(this.random) * powerSigma,
      BALLISTICS.minPower,
      BALLISTICS.maxPower,
    );
    const azimuth = clamp(
      best.azimuth + aimError * gaussianRandom(this.random) * azimuthSigma,
      BALLISTICS.minAzimuth,
      BALLISTICS.maxAzimuth,
    );

    if (search.previousElevation !== undefined) {
      this.shooter.setAim(search.previousElevation, search.previousAzimuth, true);
    }

    const { baseConfidence, confidenceScoreScale, minConfidence, maxConfidence } = AI.valuation;
    const plan = {
      ammoId: best.ammoId,
      ammo: best.ammo,
      elevation,
      power,
      azimuth,
      expectedDamage: best.damage,
      expectedPoints: best.points,
      tactic: best.tactic,
      direct: best.direct,
      confidence: clamp(baseConfidence + best.score / confidenceScoreScale, minConfidence, maxConfidence),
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
      elevation: BALLISTICS.initialElevation,
      power: AI.fallbackPower,
      azimuth: BALLISTICS.initialAzimuth,
      expectedDamage: 0,
      confidence: AI.fallbackConfidence,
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
      while (!this.search.done && guard < AI.maxEvaluationBatches) {
        guard += 1;
        this.advanceSearch();
      }
    } else {
      while (!this.search.done && this.search.phase === 'coarse' && guard < AI.maxEvaluationBatches) {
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
    this.maneuver = null;
    this.cache.clear();
    this.simulations = 0;
  }
}