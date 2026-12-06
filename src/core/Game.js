import * as THREE from 'three';
import {
  AI,
  BALLISTICS,
  DEFAULT_MODE,
  HAND,
  IDENTITIES,
  MODES,
  MOVE,
  PERF,
  PREVIEW,
  TERRAIN,
  TURN,
  WIND,
  WORLD,
} from './GameConfig.js';
import { clamp, mulberry32 } from './MathUtils.js';
import { EventBus } from './EventBus.js';
import {
  AMMO, AMMO_ORDER, createDraft, dealDuelHand, getAmmo, handWithRounds, pickDraftRound, powerToSpeed,
} from '../gameplay/AmmoCatalog.js';
import { simulateShot } from '../gameplay/Ballistics.js';
import {
  OUTCOME_REASON,
  getMode,
  isScoredMode,
  resolveOutcome,
  scoreHit,
  scoreVolley,
} from '../gameplay/BattleRules.js';
import { snapshotBoard } from '../gameplay/BoardState.js';
import { CombatSystem } from '../gameplay/CombatSystem.js';
import { minAimElevation, payloadOf } from '../gameplay/WeaponSpec.js';
import { HazardSystem } from '../gameplay/HazardSystem.js';
import { AIController } from '../gameplay/AIController.js';
import { PlayerController } from '../gameplay/PlayerController.js';
import { AudioManager } from '../audio/AudioManager.js';
import { Tank } from '../world/Tank.js';
import { World } from '../world/World.js';
import { ProjectileSystem } from '../world/ProjectileSystem.js';
import { HUD } from '../ui/HUD.js';

const _screen = new THREE.Vector3();

/**
 * Match flow, turn ownership, player commands, AI scheduling and the debug API.
 * Rendering, physics and UI remain independently testable modules.
 */
export class Game {
  constructor({ container, uiRoot }) {
    this.container = container;
    this.uiRoot = uiRoot;
    this.bus = new EventBus();
    this.world = new World(container);
    this.audio = new AudioManager();

    this.player = new Tank({
      scene: this.world.scene,
      terrain: this.world.terrain,
      identity: IDENTITIES.player,
      side: 'player',
      id: 'player',
      x: -WORLD.tankX,
      z: WORLD.tankZ,
      facingSign: 1,
    });
    this.enemy = new Tank({
      scene: this.world.scene,
      terrain: this.world.terrain,
      identity: IDENTITIES.enemy,
      side: 'enemy',
      id: 'enemy',
      x: WORLD.tankX,
      z: WORLD.tankZ,
      facingSign: -1,
    });
    this.tanks = [this.player, this.enemy];
    // Hulls never overlap: each tank knows who it must keep its distance from.
    this.player.opponents = [this.enemy];
    this.enemy.opponents = [this.player];

    this.combat = new CombatSystem({
      terrain: this.world.terrain,
      tanks: this.tanks,
      effects: this.world.effects,
      scenery: this.world.scenery,
      bus: this.bus,
    });
    this.projectiles = new ProjectileSystem({
      scene: this.world.scene,
      terrain: this.world.terrain,
      tanks: this.tanks,
      effects: this.world.effects,
      combat: this.combat,
    });
    // Burning pools and other persistent field hazards. Purely catalog driven:
    // any shell carrying a `hazard` block leaves one behind.
    this.hazards = new HazardSystem({
      scene: this.world.scene,
      terrain: this.world.terrain,
      tanks: this.tanks,
      combat: this.combat,
      effects: this.world.effects,
      bus: this.bus,
    });
    // Wind is a pre-battle setting with its own RNG stream, so changing it
    // never perturbs the draft (both crews keep drinking from one hand stream).
    this.windLevel = WIND.defaultLevel;
    this.wind = this.calmWind();
    this.windRng = mulberry32(0);
    this.ai = new AIController({
      shooter: this.enemy,
      target: this.player,
      terrain: this.world.terrain,
      combat: this.combat,
      tanks: this.tanks,
      hazards: this.hazards,
      difficulty: AI.matchDifficulty,
    });
    this.ai.wind = this.wind;

    this.playerAim = {
      elevation: BALLISTICS.initialElevation,
      power: BALLISTICS.initialPower,
      azimuth: BALLISTICS.initialAzimuth,
    };
    this.selectedAmmo = 'standard';
    this.mode = DEFAULT_MODE;
    this.state = 'menu';
    this.turn = 1;
    this.volleyIndex = 0;
    this.scores = { player: 0, enemy: 0 };
    this.outcomeReason = null;
    this.activeSide = 'player';
    this.timers = [];
    this.currentVolley = null;
    this.lastVolley = null;
    this.tracerHint = null;
    this.lastPrediction = null;
    this.currentSolution = null;
    this.predictionDirty = true;
    this.predictionTimer = 0;
    this.hudSyncTimer = 0;
    this.elapsed = 0;
    this.lastTimestamp = performance.now();
    this.frameAccumulator = 0;
    // `?fps=30` lets a hot or low-power machine run the same simulation slower.
    const fpsParam = Number(new URLSearchParams(window.location.search).get('fps'));
    this.frameCap = Number.isFinite(fpsParam) && fpsParam >= 10 ? fpsParam : PERF.frameCap;
    this.idleFrameCap = Math.min(this.frameCap, PERF.idleFrameCap);
    this.running = true;
    this.disposed = false;
    this.outcome = null;
    this.stats = this.createStats();

    const params = new URLSearchParams(window.location.search);
    this.testMode = params.get('test') === '1';
    this.timeScale = this.testMode ? TURN.testTimeScale : 1;
    this.delayScale = this.testMode ? TURN.testDelayScale : 1;

    // One RNG stream owns every deal of the match: the seed is either fixed
    // (?test=1) or taken from the clock, so a battle stays reproducible only on
    // purpose. Both crews draw from the same stream, one hand after another.
    this.handSeed = 0;
    this.handRng = mulberry32(0);
    this.reseedHands();
    this.playerHand = [];
    this.enemyHand = [];

    this.hud = new HUD({
      root: uiRoot,
      bus: this.bus,
      player: this.player,
      enemy: this.enemy,
      actions: {
        start: () => this.startBattle(),
        restart: () => this.restartBattle(),
        fire: () => this.firePlayer(),
        selectAmmo: (id) => this.selectAmmo(id),
        setControl: (key, value) => this.setControl(key, value),
        adjust: (delta) => this.adjustControls(delta),
        moveStep: (direction) => this.movePlayer(direction),
        readyToFire: () => this.finishMovePhase(),
        setMode: (modeId) => this.setMode(modeId),
        setWind: (level) => this.setWindLevel(level),
        pickShop: (id) => this.pickShop(id),
        acceptShop: () => this.acceptShop(),
        toggleMute: (muted) => this.audio.setMuted(muted),
      },
      projectToScreen: (point) => this.projectToScreen(point),
    });

    const deck = uiRoot.querySelector('#command-deck');
    const app = container.parentElement;
    this.deckObserver = new ResizeObserver(() => {
      const space = app.clientHeight - deck.offsetTop;
      app.style.setProperty('--command-deck-space', `${space}px`);
    });
    this.deckObserver.observe(deck, { box: 'border-box' });

    this.playerController = new PlayerController({
      actions: {
        fire: () => this.firePlayer(),
        selectAmmo: (id) => this.selectAmmo(id),
        selectAmmoSlot: (index) => this.selectAmmoSlot(index),
        adjust: (delta) => this.adjustControls(delta),
        moveStep: (direction) => this.movePlayer(direction),
        readyToFire: () => this.finishMovePhase(),
      },
      isEnabled: () => this.canPlayerAdjust(),
      canMove: () => this.canPlayerMove(),
      isTyping: (event) => {
        const tag = event.target?.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      },
    });

    this.bus.on('tank:damaged', (payload) => this.onTankDamaged(payload));
    this.bus.on('tank:destroyed', (payload) => this.onTankDestroyed(payload));
    this.bus.on('combat:resolved', (summary) => this.onCombatResolved(summary));

    this.hud.setMuted(this.audio.muted);
    this.hud.setPhase('menu', { side: 'player', busy: false });
    this.hud.setHand(this.playerHand, this.player.inventory);
    this.hud.setAmmo(this.player.inventory, this.selectedAmmo);
    this.hud.setControlValues(this.playerAim);
    this.syncMode();
    this.syncWind();
    this.syncHud(true);

    this.frame = this.frame.bind(this);
    this.animationFrame = requestAnimationFrame(this.frame);
  }

  createStats() {
    return {
      playerShots: 0,
      playerHits: 0,
      playerDirect: 0,
      playerDamage: 0,
      enemyShots: 0,
      enemyHits: 0,
      enemyDamage: 0,
      damageTaken: 0,
    };
  }

  /** No modal overlay is currently asking for input. */
  overlaysClosed() {
    return (
      !this.hud.startVisible &&
      !this.hud.shopVisible &&
      !this.hud.helpModal.classList.contains('is-visible') &&
      !this.hud.resultScreen.classList.contains('is-visible')
    );
  }

  /** Firing is only legal once the gunnery phase is open. */
  canPlayerAct() {
    return this.state === 'player_aim' && this.overlaysClosed();
  }

  /** Aim, power and ammunition stay adjustable while manoeuvring. */
  canPlayerAdjust() {
    return (this.state === 'player_aim' || this.state === 'player_move') && this.overlaysClosed();
  }

  /** A step is legal during the manoeuvre phase, and never mid-animation. */
  canPlayerMove() {
    return this.state === 'player_move' && this.overlaysClosed() && !this.player.isMoving;
  }

  /** Both crews are still in the fight and the match is not finished. */
  isBattleActive() {
    return this.state !== 'game_over' && !this.evaluateOutcome().finished;
  }

  /** Single source of truth for the outcome of the match (see BattleRules). */
  evaluateOutcome() {
    return resolveOutcome({
      mode: this.mode,
      alive: { player: this.player.alive, enemy: this.enemy.alive },
      scores: this.scores,
      volleysPlayed: this.volleyIndex,
    });
  }

  startBattle() {
    // Enter on the start screen and a fast double click must not reset a battle
    // that has already been launched.
    if (this.state !== 'menu' && this.state !== 'game_over') return;
    this.audio.unlock();
    this.beginBattle();
  }

  /** Draws a fresh hand stream; both crews drink from it. */
  reseedHands(seed = null) {
    this.handSeed = seed ?? (this.testMode ? HAND.testSeed : (Date.now() & 0x7fffffff) >>> 0);
    this.handRng = mulberry32(this.handSeed);
    return this.handSeed;
  }

  /** The wind shown before kick-off: strength is armed, direction is drawn later. */
  calmWind() {
    const level = WIND.levels[this.windLevel] ?? WIND.levels[WIND.defaultLevel];
    return { level: this.windLevel, speed: level.speed, sign: 0, x: 0, z: 0 };
  }

  /**
   * One draw from the wind stream: the level sets the strength, the roll sets
   * the direction. Called at kick-off and between turns so the forecast, the
   * commander and the live shell all share one vector.
   */
  rollWind() {
    const level = WIND.levels[this.windLevel] ?? WIND.levels[WIND.defaultLevel];
    if (!level.speed) return { level: this.windLevel, speed: 0, sign: 0, x: 0, z: 0 };
    const sign = this.windRng() < 0.5 ? -1 : 1;
    const cross = this.windRng() * 2 - 1;
    const accel = level.speed * WIND.accelerationScale;
    return {
      level: this.windLevel,
      speed: level.speed,
      sign,
      x: sign * accel,
      z: cross * accel * WIND.crosswindRatio,
    };
  }

  /** Re-rolls the wind for the turn that is about to open. */
  refreshWind({ announce = false } = {}) {
    this.wind = this.rollWind();
    this.ai.wind = this.wind;
    this.syncWind();
    if (announce && this.wind.speed > 0) {
      const arrow = this.wind.sign > 0 ? '→' : '←';
      this.hud.log(`ВЕТЕР: ${this.wind.speed.toFixed(1)} М/С ${arrow}`, 'neutral');
    }
    this.predictionDirty = true;
    return this.wind;
  }

  /**
   * Arms the wind. It is a pre-battle setting like the victory model, so it can
   * only be changed while the menu or the result screen is up.
   */
  setWindLevel(level) {
    if (!WIND.levels[level] || this.windLevel === level) return;
    if (this.state !== 'menu' && this.state !== 'game_over') return;
    this.windLevel = level;
    this.wind = this.calmWind();
    this.ai.wind = this.wind;
    this.audio.playUi();
    this.syncWind();
  }

  syncWind() {
    this.hud.setWind(this.wind);
  }

  installHands(player, enemy) {
    this.playerHand = player.ids;
    this.enemyHand = enemy.ids;
    this.player.setHand(player.ids, player.inventory);
    this.enemy.setHand(enemy.ids, enemy.inventory);
    this.selectedAmmo = this.playerHand.find((id) => this.player.canUseAmmo(id)) ?? null;
    this.hud.setHand(this.playerHand, this.player.inventory);
    return { player: this.playerHand, enemy: this.enemyHand };
  }

  dealHands() {
    if (this.mode === 'classic') return;
    if (getMode(this.mode).training) {
      return this.installHands(handWithRounds(AMMO_ORDER, Infinity), handWithRounds([], 0));
    }
    return this.installHands(dealDuelHand(this.handRng), dealDuelHand(this.handRng));
  }

  pickShop(id) {
    if (this.state !== 'shop' || !pickDraftRound(this.draft, id)) return false;
    this.audio.playUi();
    this.hud.updateShopDraft(this.draft);
    return true;
  }

  acceptShop() {
    if (this.state !== 'shop' || this.draft.player.length !== this.draft.picksPerSide) return;
    this.installHands(handWithRounds(this.draft.player, 1), handWithRounds(this.draft.enemy, 1));
    this.audio.unlock();
    this.audio.playUi();
    this.hud.hideShop();
    this.hud.log('АРСЕНАЛ ПРИНЯТ', 'player');
    this.startPlayerTurn(true);
  }

  beginBattle() {
    // Leave the terminal state before startPlayerTurn(): its game-over guard
    // would otherwise soft-lock every restart from the result screen.
    this.state = 'menu';
    this.clearTimers();
    this.world.reset();
    this.projectiles.clear();
    this.combat.clear();
    const { preserveArmour } = getMode(this.mode);
    this.combat.preserveArmour = Boolean(preserveArmour);
    this.hazards.clear();
    this.ai.reset();
    this.player.reset();
    this.enemy.reset();
    this.player.setActive(true);
    this.enemy.setActive(false);
    this.turn = 1;
    this.volleyIndex = 0;
    this.scores = { player: 0, enemy: 0 };
    this.activeSide = 'player';
    this.outcome = null;
    this.reseedHands();
    // A separate stream: the draft must stay identical for a given seed even
    // when the armed wind level changes.
    this.windRng = mulberry32((this.handSeed ^ 0x2f6b1a3d) >>> 0);
    this.refreshWind();
    this.draft = null;
    this.enemyPlan = null;
    this.player.beginTurnMove(this.moveBudget());
    this.enemy.beginTurnMove(this.moveBudget());
    this.outcomeReason = null;
    this.stats = this.createStats();
    this.playerAim = {
      elevation: BALLISTICS.initialElevation,
      power: BALLISTICS.initialPower,
      azimuth: BALLISTICS.initialAzimuth,
    };
    this.selectedAmmo = 'standard';
    this.player.setAim(this.playerAim.elevation, this.playerAim.azimuth, true);
    this.enemy.setAim(BALLISTICS.initialElevation, 0, true);
    this.currentVolley = null;
    this.lastVolley = null;
    this.tracerHint = null;
    this.currentSolution = null;
    this.lastPrediction = null;
    this.predictionDirty = true;
    this.hud.reset();
    this.hud.setMuted(this.audio.muted);
    this.hud.setControlValues(this.playerAim);
    this.syncMode();
    this.world.cameraRig.reset();
    if (this.mode === 'classic') {
      this.installHands(handWithRounds([], 0), handWithRounds([], 0));
      this.draft = createDraft(this.handRng);
      this.state = 'shop';
      this.hud.showShop({ seed: this.handSeed, draft: this.draft });
      this.hud.setPhase('shop', { side: 'player', busy: false });
      return;
    }
    this.dealHands();
    this.startPlayerTurn(true);
  }

  restartBattle() {
    this.audio.unlock();
    this.audio.playUi();
    this.beginBattle();
  }

  moveBudget() {
    if (getMode(this.mode).training) return Infinity;
    return this.mode === 'classic' ? MOVE.stepsPerMatch : MOVE.stepsPerRound;
  }

  startPlayerTurn(initial = false) {
    if (!this.isBattleActive()) return;
    this.clearTimers();
    this.activeSide = 'player';
    // The turn opens on manoeuvre: the player spends steps, then switches to
    // gunnery (which is the only state that may fire).
    this.state = 'player_move';
    if (this.mode !== 'classic') this.player.beginTurnMove(this.moveBudget());
    this.player.setActive(true);
    this.enemy.setActive(false);
    this.ensureSelectedAmmo();
    this.applyPlayerAim();
    this.hud.setTracerHint(this.tracerHint);
    this.hud.setTurn(this.turn, 'player');
    this.hud.setPhase('player_move', { side: 'player' });
    this.hud.setAmmo(this.player.inventory, this.selectedAmmo);
    this.hud.setControlValues(this.playerAim);
    const limit = getMode(this.mode).volleys;
    const volleyLabel = Number.isFinite(limit)
      ? `ЗАЛП ${String(Math.min(this.volleyIndex + 1, limit)).padStart(2, '0')} / ${limit} · ЦЕЛЬ: ЦЕРБЕР`
      : `ЗАЛП ${String(this.turn).padStart(2, '0')} · ЦЕЛЬ: ЦЕРБЕР`;
    this.hud.showBanner(
      'ТАКТИЧЕСКИЙ ХОД',
      initial ? 'ВАШ ХОД' : 'ВАШ ХОД',
      volleyLabel,
      'player',
      TURN.playerBannerDuration,
    );
    this.audio.playTurn('player');
    this.predictionDirty = true;
    this.predictionTimer = 0;
    this.world.preview.hide();
    this.updatePrediction(0, true);
    this.syncMoveHud();
    this.syncHud(true);
  }

  /**
   * Spends one manoeuvre step. Legal only while the manoeuvre phase is open and
   * the previous step has finished animating, so the player can never fire from
   * a muzzle position that the prediction does not know about yet.
   */
  movePlayer(direction) {
    if (!this.canPlayerMove()) {
      if (this.state === 'player_move' && this.player.isMoving) {
        this.hud.log('ИДЁТ МАНЕВР', 'neutral');
      }
      return;
    }
    const step = this.player.beginStep(direction);
    if (!step) {
      this.audio.playUi();
      this.hud.log('ПУТЬ ЗАКРЫТ', 'danger');
      this.syncMoveHud();
      return;
    }
    this.audio.playUi();
    this.world.cameraRig.addShake(0.05);
    // The muzzle moved: the dotted arc and the telemetry must follow.
    this.predictionDirty = true;
    this.predictionTimer = 0;
    this.syncMoveHud();
    this.syncHud(true);
  }

  /**
   * Closes the manoeuvre phase and hands the turn over to the gunners. Refused
   * mid-step so the player can never fire from a position the arc has not
   * caught up with yet.
   */
  finishMovePhase() {
    if (this.state !== 'player_move' || this.player.isMoving) return;
    this.state = 'player_aim';
    this.hud.setPhase('player_aim', { side: 'player' });
    this.predictionDirty = true;
    this.predictionTimer = 0;
    this.updatePrediction(0, true);
    this.syncMoveHud();
    this.syncHud(true);
  }

  /** The step animation ended: recompute the arc from the new position. */
  onStepFinished() {
    this.predictionDirty = true;
    this.predictionTimer = 0;
    this.updatePrediction(0, true);
    this.syncMoveHud();
  }

  syncMoveHud() {
    const options =
      this.state === 'player_move' && !this.player.isMoving
        ? this.player.stepOptions()
        : { backward: false, forward: false };
    this.hud.setMoveState({
      active: this.state === 'player_move',
      isMoving: this.player.isMoving,
      stepsLeft: this.player.moveSteps,
      stepsTotal: this.moveBudget(),
      scope: getMode(this.mode).training ? 'unlimited' : this.mode === 'classic' ? 'match' : 'round',
      canStepBackward: Boolean(options.backward),
      canStepForward: Boolean(options.forward),
    });
  }

  startEnemyTurn() {
    if (!this.isBattleActive()) return;
    this.clearTimers();
    this.activeSide = 'enemy';
    this.enemyPlan = null;
    this.state = 'enemy_thinking';
    this.player.setActive(false);
    this.enemy.setActive(true);
    this.world.preview.hide();
    this.hud.setTurn(this.turn, 'enemy');
    this.hud.setPhase('enemy_thinking', { side: 'enemy' });
    this.hud.showBanner('ПРОТИВНИК', 'ЦЕЛЬ ЗАХВАЧЕНА', 'РАСЧЁТ БАЛЛИСТИЧЕСКОГО РЕШЕНИЯ', 'enemy', TURN.enemyThinkBannerDuration);
    this.audio.playTurn('enemy');
    if (this.mode === 'duel') this.enemy.beginTurnMove(MOVE.stepsPerRound);
    if (!this.enemyHand.some((id) => this.enemy.canUseAmmo(id))) this.redealHand(this.enemy);
    this.schedule(TURN.aiThinkDelay / 1000, () => this.beginEnemyManeuver());
  }

  enemyTactics() {
    const scored = isScoredMode(this.mode);
    return {
      scored,
      remaining: getMode(this.mode).volleys - this.volleyIndex,
      ahead: scored && this.scores.enemy > this.scores.player,
    };
  }

  beginEnemyManeuver(resuming = false) {
    if (this.state !== 'enemy_thinking' || !this.enemy.alive) return;
    let plan;
    try {
      plan = resuming ? this.ai.resumeTurn() : this.ai.startTurn(this.enemyTactics());
    } catch (error) {
      console.error('AI manoeuvre planning failed', error);
    }
    if (plan?.truncated) {
      this.schedule(0, () => this.beginEnemyManeuver(true));
      return;
    }
    if (plan?.action === 'excavate') {
      this.excavateTurn(this.enemy);
      return;
    }
    if (plan?.action === 'move' && this.enemy.beginStep(plan.direction)) {
      this.state = 'enemy_move';
      this.hud.setPhase('enemy_move', { side: 'enemy' });
      return;
    }
    this.beginEnemySolution();
  }

  beginEnemySolution() {
    if (!['enemy_thinking', 'enemy_move'].includes(this.state) || !this.enemy.alive) return;
    if (this.enemy.buried) {
      this.excavateTurn(this.enemy);
      return;
    }
    this.state = 'enemy_aiming';
    this.enemyAimWait = 0;
    this.hud.setPhase('enemy_aiming', {
      side: 'enemy',
      sub: 'ОРУДИЕ НАВОДИТСЯ · РАСЧЁТ',
    });
    this.schedule(TURN.aiPlanDelay, () => {
      if (this.state !== 'enemy_aiming' || !this.enemy.alive) return;
      let plan;
      try {
        plan = this.ai.planShot({ tactics: this.enemyTactics() });
      } catch (error) {
        console.error('AI planning failed', error);
        plan = null;
      }
      if (!plan || !this.enemy.canUseAmmo(plan.ammoId)) {
        const ammoId = this.enemyHand.find((id) => this.enemy.canUseAmmo(id));
        if (!ammoId) {
          this.switchTurn();
          return;
        }
        plan = {
          ammoId,
          elevation: BALLISTICS.initialElevation,
          power: AI.emergencyPower,
          azimuth: BALLISTICS.initialAzimuth,
          expectedDamage: 0,
        };
      }
      this.adoptEnemyPlan(plan);
      // The commander never spends more than a slice of a frame solving: if its
      // search was cut short, it keeps narrowing the solution while the gun is
      // traversing, so eleven weapons cannot stall the battle.
      if (plan.truncated) this.schedule(0, () => this.resumeEnemyPlan());
      this.schedule(TURN.aiAimDuration / 1000, () => this.fireEnemy());
    });
  }

  /** Applies a commander plan to the gun and the HUD. */
  adoptEnemyPlan(plan) {
    const changed = this.enemyPlan?.ammoId !== plan.ammoId;
    this.enemyPlan = plan;
    this.enemy.setAim(plan.elevation, plan.azimuth, false, minAimElevation(getAmmo(plan.ammoId)));
    if (!changed) return;
    const ammo = getAmmo(plan.ammoId);
    this.hud.setAmmo(this.player.inventory, this.selectedAmmo);
    this.hud.log(`ПРОТИВНИК: ЗАРЯЖАЕТ ${ammo.code}`, 'danger');
    this.hud.setPhase('enemy_aiming', {
      side: 'enemy',
      sub: `ОРУДИЕ НАВОДИТСЯ · ${ammo.code}`,
    });
  }

  /** One more slice of the commander's search, on a later frame. */
  resumeEnemyPlan() {
    if (this.state !== 'enemy_aiming' || !this.enemy.alive) return;
    const refined = this.ai.resumePlanning();
    if (!refined || !this.enemy.canUseAmmo(refined.ammoId)) return;
    this.adoptEnemyPlan(refined);
    if (refined.truncated) this.schedule(0, () => this.resumeEnemyPlan());
  }

  fireEnemy() {
    if (this.state !== 'enemy_aiming' || !this.enemy.alive || !this.player.alive) return;
    if (this.enemy.buried) {
      this.excavateTurn(this.enemy);
      return;
    }
    const plan = this.enemyPlan;
    if (!plan) return;
    if (plan.truncated && (this.enemyAimWait ?? 0) < AI.maxTurnSlices) {
      this.enemyAimWait = (this.enemyAimWait ?? 0) + 1;
      this.schedule(0, () => this.fireEnemy());
      return;
    }
    const { ammoId } = plan;
    if (!this.enemy.canUseAmmo(ammoId)) {
      this.switchTurn();
      return;
    }
    this.enemy.setAim(plan.elevation, plan.azimuth, true, minAimElevation(getAmmo(ammoId)));
    this.enemy.snapAim();
    const solution = this.computeSolution(this.enemy, ammoId, {
      elevation: plan.elevation,
      power: plan.power,
      azimuth: plan.azimuth,
    });
    if (!solution) return;

    this.enemy.consumeAmmo(ammoId);
    this.stats.enemyShots += 1;
    this.state = 'enemy_firing';
    this.hud.setPhase('enemy_firing', { side: 'enemy' });
    this.hud.showBanner('ПРОТИВНИК', 'ОГОНЬ', 'ВХОДЯЩИЙ СНАРЯД · УКРЫТИЕ', 'danger', TURN.enemyFireBannerDuration);
    this.enemy.setActive(true);
    this.player.setActive(false);
    this.launchVolley(this.enemy, solution);
  }

  computeSolution(tank, ammoId, aim, collect = true) {
    const ammo = getAmmo(ammoId);
    if (!ammo) return null;
    const muzzle = tank.getMuzzleState();
    // Homing shells lock onto the opposing hull. The lock is resolved once,
    // here, and reused by the live projectile so preview and reality match.
    const target = tank === this.player ? this.enemy : this.player;
    const targetPoint = target.getDamageCenter().clone();
    const speed = powerToSpeed(aim.power, ammo, BALLISTICS);
    const shot = {
      position: ammo.delivery === 'self' ? { x: tank.x, y: tank.baseY, z: tank.z } : muzzle.origin,
      direction: muzzle.direction,
      speed,
      power: aim.power,
      gravity: WORLD.gravity,
      // Preview, commander and live shell read the same wind vector.
      wind: this.wind,
      ammo,
    };
    const prediction = simulateShot({
      shot,
      context: { terrain: this.world.terrain, tanks: this.tanks },
      ignoreTankId: tank.id,
      collect,
      sampleEvery: PREVIEW.playerSample,
      targetPoint,
    });
    return { ammo, ammoId, shot, prediction, targetPoint, muzzle, speed, aim };
  }

  launchVolley(owner, solution) {
    const isPlayer = owner === this.player;
    const muzzlePoint = new THREE.Vector3(
      solution.muzzle.origin.x,
      solution.muzzle.origin.y,
      solution.muzzle.origin.z,
    );
    const direction = new THREE.Vector3(
      solution.shot.direction.x,
      solution.shot.direction.y,
      solution.shot.direction.z,
    );
    if (solution.ammo.delivery === 'self') {
      muzzlePoint.set(owner.x, owner.baseY + TERRAIN.volume.hullSkin, owner.z);
      direction.negate();
    }
    this.world.effects.muzzleFlash({
      position: muzzlePoint,
      direction,
      scale: solution.ammo.presentation.trail?.flashScale ?? 1,
      color: solution.ammo.presentation.trailColor,
    });
    for (let i = 0; i < 5; i += 1) {
      this.world.effects.smoke({
        position: muzzlePoint
          .clone()
          .addScaledVector(direction, -1.4 - Math.random() * 1.8)
          .add(new THREE.Vector3((Math.random() - 0.5) * 1.2, Math.random() * 0.5, (Math.random() - 0.5) * 0.8)),
        velocity: new THREE.Vector3(
          -direction.x * (1 + Math.random() * 2) + (Math.random() - 0.5),
          0.5 + Math.random() * 1.2,
          -direction.z * (1 + Math.random() * 1.5),
        ),
        size: 0.5 + Math.random() * 0.5,
        life: 2.2 + Math.random() * 1.6,
        opacity: 0.2,
        color: 0x8c8979,
      });
    }
    if (solution.ammo.delivery !== 'self') owner.recoil = 1;
    owner.setActive(false);
    this.world.cameraRig.addShake(solution.ammo.presentation.trail?.shakeScale ?? 0.16);
    this.audio.playShot(solution.ammo, isPlayer ? -0.28 : 0.28);
    this.state = isPlayer ? 'player_firing' : 'enemy_firing';
    // The shop is a menu-like pause and has no phase of its own in the HUD.
    this.hud.setPhase(this.state === 'shop' ? 'menu' : this.state, { side: isPlayer ? 'player' : 'enemy' });

    this.currentVolley = this.projectiles.launch({
      shot: solution.shot,
      ammo: solution.ammo,
      ownerTank: owner,
      prediction: solution.prediction,
      targetPoint: solution.targetPoint,
      onImpact: (impact) => this.handleImpactFeedback(impact, solution.ammo),
      onEvent: (event) => this.handleProjectileEvent(event, solution.ammo),
      onComplete: (result) => this.handleVolleyComplete(result, solution.aim),
    });
  }

  /**
   * Mid-flight feedback: a ricochet click, a rolling rumble, or the dust
   * burst of a shell that burrows into the ground.
   */
  handleProjectileEvent(event, ammo) {
    if (!event) return;
    if (event.type === 'launch') {
      const { position, velocity } = event.state;
      this.world.effects.muzzleFlash({
        position: new THREE.Vector3(position.x, position.y, position.z),
        direction: new THREE.Vector3(velocity.x, velocity.y, velocity.z).normalize(),
        scale: ammo.presentation.trail?.flashScale ?? 1,
        color: ammo.presentation.trailColor,
      });
      this.audio.playShot(ammo, clamp(position.x / WORLD.maxX, -0.8, 0.8));
      return;
    }
    const pan = clamp((event.collision?.point.x ?? 0) / WORLD.maxX, -0.8, 0.8);
    if (event.type === 'bounce') {
      this.audio.playImpact(pan);
      this.world.cameraRig.addShake(0.05 + (ammo.bounce?.restitution ?? 0.5) * 0.08);
      return;
    }
    if (event.type === 'transition') {
      this.audio.playImpact(pan * 0.6);
      this.world.cameraRig.addShake(event.phase === 'digging' ? 0.22 : 0.1);
    }
  }

  handleImpactFeedback(impact, ammo) {
    if (!impact || impact.trace || impact.type === 'expired') return;
    const pan = clamp(impact.point.x / WORLD.maxX, -0.8, 0.8);
    if (impact.type === 'landing') {
      this.audio.playImpact(pan);
      this.world.cameraRig.addShake(0.14);
      return;
    }
    if (impact.dud) {
      this.audio.playImpact(pan);
      return;
    }
    const destroyed = impact.summary?.destroyed?.length > 0;
    const radius = payloadOf(impact.summary?.ammo ?? ammo, 'explosion')?.radius ?? 0;
    const intensity = destroyed ? 1.55 : clamp(radius / 5.2, 0.62, 1.4);
    this.audio.playExplosion({ intensity, pan });
    this.world.cameraRig.addShake(0.1 + radius * 0.026 + (destroyed ? 0.35 : 0));
  }

  onTankDamaged(payload) {
    if (payload.tank === this.player) {
      this.audio.playAlarm();
      this.world.cameraRig.addShake(payload.direct ? 0.3 : 0.18);
    }
  }

  onTankDestroyed(payload) {
    this.world.cameraRig.addShake(0.75);
    const pan = payload.tank === this.player ? -0.4 : 0.4;
    this.audio.playExplosion({ intensity: 1.7, pan });
  }

  findTracerHint(result, aim, tracer) {
    const referenceAmmo = getAmmo(tracer.referenceAmmo);
    const best = result.impacts.reduce((closest, impact) => {
      if (impact.type !== 'tank' && impact.type !== 'terrain') return closest;
      const center = this.enemy.getDamageCenter();
      const distance = impact.tankId === this.enemy.id ? 0
        : Math.hypot(impact.point.x - center.x, impact.point.y - center.y, impact.point.z - center.z);
      return !closest || distance < closest.distance ? { distance, delta: impact.angleOffset } : closest;
    }, null);
    if (!best) return { delta: null };

    const orderedOffsets = [best.delta, 0, ...result.impacts.map((impact) => impact.angleOffset)];
    const offsets = [...new Set(orderedOffsets)].filter(Number.isFinite);
    // Re-test the recorded fan angles with the corresponding muzzle transform
    // so the suggested elevation is usable when the standard round is loaded.
    const minimum = minAimElevation(referenceAmmo);
    const candidates = offsets.map((delta) => clamp(aim.elevation + delta, minimum, BALLISTICS.maxElevation));
    const target = this.enemy.getDamageCenter();
    const previous = { ...this.player.aim };
    let choice = null;
    try {
      for (const elevation of new Set(candidates)) {
        this.player.setAim(elevation, aim.azimuth, true, minimum);
        const solution = this.computeSolution(this.player, referenceAmmo.id, { ...aim, elevation }, false);
        for (const impact of solution.prediction.impacts) {
          const distance = impact.tankId === this.enemy.id ? 0
            : Math.hypot(impact.point.x - target.x, impact.point.y - target.y, impact.point.z - target.z);
          if (!choice || distance < choice.distance ||
              (distance === choice.distance && Math.abs(elevation - aim.elevation) < Math.abs(choice.elevation - aim.elevation))) {
            choice = { distance, elevation };
          }
        }
      }
    } finally {
      this.player.setAim(previous.elevation, previous.azimuth, true, minimum);
    }
    const elevation = choice?.elevation ?? clamp(aim.elevation + best.delta, minimum, BALLISTICS.maxElevation);
    return { delta: elevation - aim.elevation, elevation, power: aim.power };
  }

  clearTracerHint() {
    if (!this.tracerHint) return;
    this.tracerHint = null;
    this.hud.setTracerHint(null);
  }

  handleVolleyComplete(result, aim) {
    this.lastVolley = result;
    this.currentVolley = null;
    this.world.cameraRig.setFlightFocus(null);
    const points = this.aggregateStats(result);
    this.state = 'resolving';
    this.hud.setPhase('resolving', { side: result.owner === this.player ? 'player' : 'enemy' });
    this.predictionDirty = true;
    this.applyVolleyImpulses(result);

    const { training } = getMode(this.mode);
    const target = result.owner === this.player ? this.enemy : this.player;
    let targetDamage = 0;
    let targetHit = false;
    let anyDestroyed = false;
    for (const impact of result.impacts) {
      const summary = impact.summary;
      if (!summary) continue;
      anyDestroyed = anyDestroyed || summary.destroyed.length > 0;
      for (const hit of summary.hits) {
        if (hit.tank === target) {
          targetDamage += hit.amount;
          targetHit = true;
        }
      }
    }

    const landing = result.impacts.find((impact) => impact.type === 'landing');
    const tracer = payloadOf(result.ammo, 'tracer');
    if (tracer) {
      const playerShot = result.owner === this.player;
      if (playerShot) this.tracerHint = this.findTracerHint(result, aim, tracer);
      this.hud.showBanner(
        'БАЛЛИСТИКА', 'ТРАССИРОВКА', playerShot ? 'ПОПРАВКА НА СЛЕДУЮЩИЙ ХОД' : 'ПРОТИВНИК ПРОВЕРИЛ ПРИЦЕЛ',
        'neutral', TURN.hitBannerDuration,
      );
    } else if (landing) {
      this.hud.showBanner('МАНЁВР', 'ПРИЗЕМЛЕНИЕ', landing.blocked ? 'ПРЫЖОК ПРЕРВАН' : 'ПРЫЖОК ЗАВЕРШЁН', 'neutral', TURN.hitBannerDuration);
    } else if (!anyDestroyed) {
      if (isScoredMode(this.mode) && (targetHit || points !== 0)) {
        const playerShot = result.owner === this.player;
        this.hud.showBanner(
          playerShot ? 'ВАШ ВЫСТРЕЛ' : 'ВЫСТРЕЛ ЦЕРБЕРА',
          points === 0 ? '0 ОЧКОВ' : `${points < 0 ? '−' : '+'}${Math.abs(points)} К СЧЁТУ`,
          points < 0 ? 'ШТРАФ ЗА САМОУРОН' : targetHit ? 'ЦЕЛЬ ПОРАЖЕНА' : 'ВЫСТРЕЛ ЗАВЕРШЁН',
          (points >= 0) === playerShot ? 'success' : 'danger',
          TURN.hitBannerDuration,
        );
      } else if (targetHit) {
        const playerShot = result.owner === this.player;
        const description = playerShot ? 'ЦЕЛЬ ПОВРЕЖДЕНА' : 'БРОНЯ ВЫДЕРЖАЛА';
        this.hud.showBanner(
          playerShot ? 'ЗАЛП' : 'ВХОДЯЩИЙ УРОН',
          training || targetDamage === 0 ? 'ПОПАДАНИЕ' : `−${targetDamage} БРОНИ`,
          training ? 'МИШЕНЬ ПОРАЖЕНА' : description,
          playerShot ? 'success' : 'danger',
          TURN.hitBannerDuration,
        );
      } else if (result.impacts.some((impact) => impact.summary?.terrainEffect)) {
        const impact = result.impacts.find((entry) => entry.summary?.terrainEffect);
        this.hud.showBanner(
          'РЕЛЬЕФ', impact.summary.terrainEffect, impact.summary.ammo.name, 'neutral', TURN.hitBannerDuration,
        );
      } else {
        const dud = result.impacts.some((impact) => impact.dud);
        const expired = result.impacts.some((impact) => impact.type === 'expired');
        this.hud.showBanner(
          'БАЛЛИСТИКА',
          'ПРОМАХ',
          result.impacts.length === 0
            ? 'СНАРЯД ПОКИНУЛ СЕКТОР'
            : dud
              ? 'КАССЕТА НЕ РАСКРЫЛАСЬ'
              : expired
                ? 'СНАРЯД ПОТЕРЯН'
                : 'СНАРЯД УШЁЛ В ГРУНТ',
          'neutral',
          TURN.missBannerDuration,
        );
      }
    }

    // Adaptive aim relief belongs to the enemy commander only. Feed it the
    // damage actually dealt to the player, not incidental self-damage.
    if (result.owner === this.enemy) {
      this.ai.notifyResult({ totalDamage: targetDamage });
    }

    const decision = this.evaluateOutcome();
    if (decision.finished) {
      this.schedule(TURN.gameOverDelay / 1000, () => this.finishBattle());
    } else {
      this.schedule(TURN.volleySettleDelay / 1000, () => this.switchTurn());
    }
    this.syncHud(true);
  }

  /**
   * Throws the tanks a launch shell shoved around. Deferred to the end of the
   * volley on purpose: while submunitions are still in the air the hit boxes
   * must stay exactly where the shared simulation predicted them.
   */
  /**
   * A resolved explosion may leave a persistent hazard behind. The catalog
   * decides: the hazard payload describes the pool, its burn time and its bite.
   */
  onCombatResolved(summary) {
    const hazard = payloadOf(summary?.ammo, 'hazard');
    if (!hazard || !summary.point) return;
    this.hazards.spawn({
      position: summary.point,
      ammo: summary.ammo,
      ownerTank: summary.owner ?? null,
    });
    this.hud.setHazards(this.hazards.state());
  }

  applyVolleyImpulses(result) {
    const seen = new Set();
    for (const impact of result.impacts ?? []) {
      for (const impulse of impact.summary?.impulses ?? []) {
        const { tank } = impulse;
        if (!tank?.alive || seen.has(tank) || typeof tank.applyImpulse !== 'function') continue;
        seen.add(tank);
        if (!tank.applyImpulse(impulse)) continue;
        const own = tank === this.player;
        this.hud.log(
          `${own ? 'ВАС' : 'ЦЕРБЕРА'}: ОТБРОШЕН НА ${Math.round(impulse.horizontal * 10) / 10} М/С`,
          own ? 'danger' : 'success',
        );
        this.world.cameraRig.addShake(0.24);
        this.audio.playImpact(clamp(impulse.directionX * 0.6, -0.8, 0.8));
      }
    }
  }

  aggregateStats(result) {
    const isPlayer = result.owner === this.player;
    const target = isPlayer ? this.enemy : this.player;
    let damage = 0;
    let hitTarget = false;
    let direct = false;
    for (const impact of result.impacts) {
      const summary = impact.summary;
      if (!summary) continue;
      for (const hit of summary.hits) {
        if (hit.tank === target) {
          damage += hit.amount;
          hitTarget = true;
          direct = direct || hit.direct;
        }
        if (hit.tank === this.player) {
          this.stats.damageTaken += hit.amount;
        }
      }
    }
    if (isPlayer) {
      this.stats.playerDamage += damage;
      if (hitTarget) this.stats.playerHits += 1;
      if (direct) this.stats.playerDirect += 1;
    } else {
      this.stats.enemyDamage += damage;
      this.stats.enemyHits += hitTarget ? 1 : 0;
    }

    if (!isScoredMode(this.mode)) return 0;
    const points = scoreVolley(result, { directBonus: getMode(this.mode).scoreDirectBonus });
    const markerTank = points < 0 ? result.owner : target;
    this.awardPoints(result.owner, points, markerTank);
    return points;
  }

  awardPoints(owner, points, markerTank) {
    if (!points || (owner !== this.player && owner !== this.enemy)) return;
    const own = owner === this.player;
    this.scores[own ? 'player' : 'enemy'] += points;
    this.hud.showScoreAward({ point: markerTank.getDamageCenter(), points, own });
    this.hud.setScores(this.scores);
  }

  /**
   * Burns every active hazard at the start of a turn, then checks the outcome:
   * a crew can be finished off by the fire it was standing in.
   */
  resolveHazards() {
    const summary = this.hazards.tickTurn();
    this.hud.setHazards(this.hazards.state());
    if (getMode(this.mode).training || summary.hits.length === 0) return summary;
    const scored = isScoredMode(this.mode);
    for (const hit of summary.hits) {
      if (scored) {
        const points = scoreHit(hit, hit.ammo, { directBonus: getMode(this.mode).scoreDirectBonus });
        this.awardPoints(hit.owner, points, hit.tank);
        continue;
      }
      const own = hit.tank === this.player;
      this.hud.log(
        own ? `ОЖОГ: −${hit.amount} БРОНИ` : `ЦЕРБЕР ГОРИТ: −${hit.amount}`,
        own ? 'danger' : 'success',
      );
    }
    const own = summary.hits.some((hit) => hit.tank === this.player);
    this.hud.showBanner(
      'ПОЖАР',
      scored ? 'ВОЗДЕЙСТВИЕ ОГНЯ' : `−${summary.totalDamage} БРОНИ`,
      own ? 'ВАШ БОРТ В ОГНЕ' : 'БОРТ ЦЕРБЕРА В ОГНЕ',
      own ? 'danger' : 'success',
      TURN.hazardBannerDuration,
    );
    this.world.cameraRig.addShake(0.16);
    this.audio.playExplosion({ intensity: 0.45, pan: own ? -0.4 : 0.4 });
    this.predictionDirty = true;
    return summary;
  }

  switchTurn() {
    if (this.state === 'game_over') return;
    // A volley is a full pair: the player's shot and the answer to it. The
    // counter advances before the outcome is checked so the ten-volley mode
    // ends on the last exchange instead of granting an extra shot.
    // The last exchange includes its hazard tick, just like earlier exchanges.
    const closesVolley = this.activeSide === 'enemy';
    this.resolveHazards();
    if (closesVolley) this.volleyIndex += 1;
    if (this.evaluateOutcome().finished) {
      this.finishBattle();
      return;
    }
    this.turn += 1;
    this.refreshWind({ announce: true });
    if (this.activeSide === 'player' && !getMode(this.mode).training) {
      this.startEnemyTurn();
    } else {
      this.startPlayerTurn(false);
    }
  }

  finishBattle() {
    if (this.state === 'game_over') return;
    const decision = this.evaluateOutcome();
    if (!decision.finished) return;
    this.clearTimers();
    this.state = 'game_over';
    this.activeSide = 'none';
    this.player.setActive(false);
    this.enemy.setActive(false);
    this.world.preview.hide();
    this.hud.hideBanner();
    this.hud.setPhase('game_over', { side: this.player.alive ? 'player' : 'enemy' });
    this.outcome = decision.outcome;
    this.outcomeReason = decision.reason;
    const focusTank = (!this.enemy.alive || (isScoredMode(this.mode) && this.outcome === 'victory'))
      ? this.enemy : this.player;
    this.world.cameraRig.setDefeatFocus(focusTank.getDamageCenter());
    if (this.outcome === 'victory') this.audio.playVictory();
    else if (this.outcome === 'defeat') this.audio.playDefeat();
    this.syncHud(true);
    this.schedule(TURN.gameOverDelay / 1000, () => this.showResult());
  }

  showResult() {
    const accuracy =
      this.stats.playerShots > 0
        ? Math.round((this.stats.playerHits / this.stats.playerShots) * 100)
        : 0;
    const titles = {
      victory: {
        title: 'ПОБЕДА',
        eyebrow: 'ОПЕРАЦИЯ ЗАВЕРШЕНА // СЕКТОР ЗАЧИЩЕН',
        sub: 'Противник уничтожен. Артиллерийская дуэль завершена в вашу пользу.',
      },
      defeat: {
        title: 'ПОРАЖЕНИЕ',
        eyebrow: 'ОПЕРАЦИЯ ПРОВАЛЕНА // МАШИНА ПОТЕРЯНА',
        sub: 'Экипаж выведен из боя. Противник удержал сектор и позицию.',
      },
      draw: {
        title: 'НИЧЬЯ',
        eyebrow: 'ВЗАИМНОЕ УНИЧТОЖЕНИЕ',
        sub: 'Оба экипажа уничтожены. Сектор остался нейтральной территорией.',
      },
    };
    const copy = titles[this.outcome] ?? titles.defeat;
    const scored = this.outcomeReason === OUTCOME_REASON.points;
    const stats = [
      { label: 'ВЫСТРЕЛОВ', value: this.stats.playerShots },
      { label: 'ПОПАДАНИЙ', value: this.stats.playerHits },
      { label: 'ТОЧНОСТЬ', value: `${accuracy}%` },
      { label: 'УРОН', value: this.stats.playerDamage },
    ];
    this.hud.showResult({
      outcome: this.outcome,
      title: copy.title,
      eyebrow: scored ? 'ЗАЛПЫ ОТЫГРАНЫ // СЧЁТ РЕШАЕТ' : copy.eyebrow,
      sub: scored ? this.scoreSummary() : copy.sub,
      stats,
      scoreline: scored
        ? {
            label: 'ОЧКИ',
            player: this.scores.player,
            enemy: this.scores.enemy,
            note: `ЗАЛПОВ: ${getMode(this.mode).volleys}`,
          }
        : null,
    });
    this.audio.playUi();
  }

  /** Copy for a match that ran out of volleys instead of armour. */
  scoreSummary() {
    const { player, enemy } = this.scores;
    if (player === enemy) {
      return `Счёт равный: ${player} : ${enemy}. Залпы отыграны, сектор остался нейтральным.`;
    }
    if (player > enemy) {
      return `Счёт ${player} : ${enemy} в вашу пользу. Все ${getMode(this.mode).volleys} залпов отыграны.`;
    }
    return `Счёт ${player} : ${enemy}. Победил противник. Залпы отыграны, сектор потерян.`;
  }

  /**
   * Keeps a usable shell selected. Only duel can replace a spent hand.
   */
  ensureSelectedAmmo() {
    if (this.player.canUseAmmo(this.selectedAmmo)) return;
    const next = this.playerHand.find((id) => this.player.canUseAmmo(id));
    if (next) {
      this.selectedAmmo = next;
      return;
    }
    this.redealHand();
  }

  /** Replaces a spent hand with a fresh deal from the same stream. */
  redealHand(tank = this.player) {
    if (this.mode !== 'duel') return;
    const hand = dealDuelHand(this.handRng);
    tank.setHand(hand.ids, hand.inventory);
    if (tank === this.enemy) {
      this.enemyHand = hand.ids;
      return;
    }
    this.playerHand = hand.ids;
    this.selectedAmmo = this.playerHand.find((id) => this.player.canUseAmmo(id)) ?? this.playerHand[0];
    this.hud.setHand(this.playerHand, this.player.inventory);
    this.predictionDirty = true;
    this.hud.log('НОВАЯ РУКА ВЫДАНА', 'player');
  }

  setControl(key, value) {
    if (!this.canPlayerAdjust()) return;
    if (key === 'elevation') {
      this.playerAim.elevation = clamp(Number(value), minAimElevation(getAmmo(this.selectedAmmo)), BALLISTICS.maxElevation);
    } else if (key === 'power') {
      this.playerAim.power = clamp(Number(value), BALLISTICS.minPower, BALLISTICS.maxPower);
    } else if (key === 'azimuth') {
      this.playerAim.azimuth = clamp(Number(value), BALLISTICS.minAzimuth, BALLISTICS.maxAzimuth);
    }
    this.applyPlayerAim();
    this.hud.setControlValues(this.playerAim);
    this.predictionDirty = true;
  }

  adjustControls(delta) {
    if (!this.canPlayerAdjust()) return;
    this.playerAim.elevation = clamp(
      this.playerAim.elevation + (delta.elevation ?? 0),
      minAimElevation(getAmmo(this.selectedAmmo)),
      BALLISTICS.maxElevation,
    );
    this.playerAim.power = clamp(
      this.playerAim.power + (delta.power ?? 0),
      BALLISTICS.minPower,
      BALLISTICS.maxPower,
    );
    this.playerAim.azimuth = clamp(
      this.playerAim.azimuth + (delta.azimuth ?? 0),
      BALLISTICS.minAzimuth,
      BALLISTICS.maxAzimuth,
    );
    this.applyPlayerAim();
    this.hud.setControlValues(this.playerAim);
    this.predictionDirty = true;
  }

  applyPlayerAim() {
    const minimum = minAimElevation(getAmmo(this.selectedAmmo));
    this.playerAim.elevation = clamp(this.playerAim.elevation, minimum, BALLISTICS.maxElevation);
    this.player.setAim(this.playerAim.elevation, this.playerAim.azimuth, true, minimum);
  }

  /** Hot key 1..9 selects a slot of the current hand. */
  selectAmmoSlot(index) {
    const id = this.playerHand[index];
    if (!id) return;
    this.selectAmmo(id);
  }

  selectAmmo(id) {
    if (!this.canPlayerAdjust()) return;
    if (!AMMO[id]) return;
    if (!(id in this.player.inventory)) return;
    if (!this.player.canUseAmmo(id)) {
      this.hud.log('БОЕКОМПЛЕКТ ИСЧЕРПАН', 'danger');
      return;
    }
    if (this.selectedAmmo === id) return;
    this.selectedAmmo = id;
    this.applyPlayerAim();
    this.audio.playUi();
    this.hud.setAmmo(this.player.inventory, this.selectedAmmo);
    this.hud.setControlValues(this.playerAim);
    this.predictionDirty = true;
    this.predictionTimer = 0;
    this.updatePrediction(0, true);
  }

  excavateTurn(tank) {
    this.world.terrain.digOut(tank);
    tank.settle(0, true);
    this.clearTimers();
    this.state = 'resolving';
    const side = tank === this.player ? 'player' : 'enemy';
    if (side === 'player') this.clearTracerHint();
    this.hud.setPhase('resolving', { side, sub: 'РАСКОПКИ ВМЕСТО ВЫСТРЕЛА' });
    this.hud.showBanner('ЗАВАЛ', 'РАСКОПКИ', 'ХОД ПОТРАЧЕН НА РАСЧИСТКУ', 'neutral', TURN.missBannerDuration);
    this.world.preview.hide();
    this.syncHud();
    this.schedule(TURN.volleySettleDelay / 1000, () => this.switchTurn());
  }

  firePlayer() {
    // During manoeuvre the trigger just opens the gunnery phase.
    if (this.state === 'player_move') {
      this.finishMovePhase();
      return;
    }
    if (!this.canPlayerAct()) return;
    if (this.player.buried) {
      this.excavateTurn(this.player);
      return;
    }
    if (this.player.canFire === false) return;
    if (!this.player.canUseAmmo(this.selectedAmmo)) {
      this.ensureSelectedAmmo();
      this.hud.log('ВЫБЕРИТЕ ДОСТУПНЫЙ БОЕПРИПАС', 'danger');
      return;
    }
    this.applyPlayerAim();
    this.player.snapAim();
    const solution = this.computeSolution(this.player, this.selectedAmmo, this.playerAim);
    if (!solution) return;
    this.lastPrediction = solution.prediction;
    this.currentSolution = solution;
    this.player.consumeAmmo(this.selectedAmmo);
    this.clearTracerHint();
    this.stats.playerShots += 1;
    this.world.preview.hide();
    this.hud.setAmmo(this.player.inventory, this.selectedAmmo);
    this.launchVolley(this.player, solution);
    this.syncHud(true);
  }

  updatePrediction(dt, force = false) {
    if (this.state !== 'player_aim' && this.state !== 'player_move') return;
    this.predictionTimer -= dt;
    if (!force && !this.predictionDirty && this.predictionTimer > 0) return;
    this.predictionDirty = false;
    this.predictionTimer = PREVIEW.refreshInterval;
    const solution = this.player.canFire === false ? null : this.computeSolution(this.player, this.selectedAmmo, this.playerAim);
    if (!solution) {
      this.world.preview.hide();
      this.hud.setPrediction(null);
      return;
    }
    this.currentSolution = solution;
    this.lastPrediction = solution.prediction;
    this.world.preview.showPrediction(solution.prediction, {
      color: solution.ammo.uiColor,
      ammo: solution.ammo,
    });
    const targetHit = solution.prediction.impacts.some(
      (impact) => !impact.trace && impact.type === 'tank' && impact.tankId === this.enemy.id,
    );
    const dud = solution.prediction.impacts.some((impact) => impact.dud);
    const expectedDamage = this.combat.estimateVolleyDamage({
      impacts: solution.prediction.impacts,
      ammo: solution.ammo,
      targetTank: this.enemy,
    });
    this.hud.setPrediction(solution.prediction, {
      ammo: solution.ammo,
      expectedDamage,
      targetHit,
      dud,
      from: solution.shot.position,
    });
  }

  projectToScreen(point) {
    if (!point) return { x: 0, y: 0, visible: false };
    _screen.set(point.x, point.y, point.z).project(this.world.camera);
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    const x = (_screen.x * 0.5 + 0.5) * width;
    const y = (-_screen.y * 0.5 + 0.5) * height;
    return {
      x,
      y,
      visible: _screen.z > -1 && _screen.z < 1 && x > -80 && x < width + 80 && y > -80 && y < height + 80,
    };
  }

  updateTargetMarker() {
    const visible =
      this.state !== 'menu' &&
      this.state !== 'game_over' &&
      this.enemy.alive &&
      !this.hud.resultScreen.classList.contains('is-visible');
    if (!visible) {
      this.hud.setTargetMarker(null, false);
      return;
    }
    const point = this.enemy.getTurretPosition();
    point.y += 2.2;
    const screen = this.projectToScreen(point);
    const distance = Math.hypot(
      this.enemy.model.position.x - this.player.model.position.x,
      this.enemy.model.position.z - this.player.model.position.z,
    );
    this.hud.setTargetMarker(screen, screen.visible, distance);
  }

  /** Tells the HUD which victory model is armed and how far the match is. */
  syncMode() {
    this.hud.setMode({
      ...getMode(this.mode),
      scores: this.scores,
      volleyIndex: this.volleyIndex,
      scored: isScoredMode(this.mode),
    });
  }

  setMode(modeId) {
    if (!MODES[modeId] || this.mode === modeId) return;
    // The victory model is a pre-battle choice only.
    if (this.state !== 'menu' && this.state !== 'game_over') return;
    this.mode = modeId;
    this.audio.playUi();
    this.hud.log(`РЕЖИМ: ${MODES[modeId].title}`, 'neutral');
    this.syncMode();
    this.syncHud(true);
  }

  syncHud(force = false) {
    this.hud.syncTank(this.player, 'player');
    this.hud.syncTank(this.enemy, 'enemy');
    // The field reports itself: which crew is standing in fire and how many
    // walls are still up. Both are board facts, not one-off messages.
    this.hud.setFieldState({
      burning: {
        player: this.hazards.zonesNear(this.player.getDamageCenter()).length > 0,
        enemy: this.hazards.zonesNear(this.enemy.getDamageCenter()).length > 0,
      },
      walls: this.world.terrain.volume?.walls.length ?? 0,
    });
    this.hud.setFireAction?.(this.player, this.state);
    this.hud.setVolley(this.volleyIndex, { limit: getMode(this.mode).volleys });
    if (force) {
      this.hud.setAmmo(this.player.inventory, this.selectedAmmo);
      this.hud.setControlValues(this.playerAim);
    }
  }

  schedule(seconds, callback) {
    this.timers.push({
      remaining: Math.max(0, seconds) * this.delayScale,
      callback,
    });
  }

  updateTimers(dt) {
    if (this.timers.length === 0) return;
    const due = [];
    for (const timer of this.timers) {
      timer.remaining -= dt;
      if (timer.remaining <= 0) due.push(timer);
    }
    if (due.length === 0) return;
    this.timers = this.timers.filter((timer) => !due.includes(timer));
    for (const timer of due) {
      try {
        timer.callback();
      } catch (error) {
        console.error('Scheduled action failed', error);
      }
    }
  }

  clearTimers() {
    this.timers.length = 0;
  }

  step(dt) {
    if (this.disposed) return;
    this.elapsed += dt;
    this.updateTimers(dt);
    const wasMoving = this.player.isMoving;
    this.player.update(dt, this.world.effects, this.elapsed);
    this.enemy.update(dt, this.world.effects, this.elapsed);
    if (this.state === 'enemy_move' && !this.enemy.isMoving) this.beginEnemySolution();
    const tunnelTank = this.player.inTunnel ? this.player : this.enemy.inTunnel ? this.enemy : null;
    this.world.terrain.setCutaway?.(Boolean(tunnelTank));
    this.world.cameraRig.setTunnelFocus?.(tunnelTank);
    if (wasMoving && !this.player.isMoving) this.onStepFinished();
    this.playerController.update(dt);
    // Keep the dotted arc glued to the hull while it drives.
    if (this.player.isMoving) this.predictionDirty = true;
    this.updatePrediction(dt);
    // Soft follow keeps a hull that drives off its platform inside the frame.
    this.world.cameraRig.setFollowTarget((this.player.x + this.enemy.x) * 0.5);

    this.projectiles.update(dt);
    this.hazards.update(dt);
    const focus = this.projectiles.getFocusPoint();
    if (focus && (this.state === 'player_firing' || this.state === 'enemy_firing')) {
      this.world.cameraRig.setFlightFocus(focus);
    } else {
      this.world.cameraRig.setFlightFocus(null);
    }

    this.world.update(dt, !this.isIdleScene());
    this.hudSyncTimer -= dt;
    if (this.hudSyncTimer <= 0) {
      this.hudSyncTimer = TURN.hudSyncInterval;
      this.syncMoveHud();
      this.syncHud(false);
    }
    this.hud.update(dt);
    this.updateTargetMarker();
  }

  render() {
    this.world.render();
  }

  /** The menu and the result screen are a static backdrop, not a battle. */
  isIdleScene() {
    return this.state === 'menu' || this.state === 'game_over';
  }

  /**
   * rAF fires as fast as the display refreshes — 144 Hz on a gaming panel — but
   * nothing here needs more than `frameCap` frames. Skipping whole frames keeps
   * CPU cost tied to the cap instead of to the monitor, and the accumulator
   * keeps simulated time equal to wall time (so the shell still flies at the
   * same speed it would at 144 fps).
   */
  frame(timestamp) {
    if (this.disposed) return;
    const rawDt = Math.max(0, (timestamp - this.lastTimestamp) / 1000);
    this.lastTimestamp = timestamp;
    const cap = this.isIdleScene() ? this.idleFrameCap : this.frameCap;
    this.frameAccumulator += Math.min(rawDt, TURN.maxFrameDelta * 4);
    if (this.frameAccumulator + 1e-4 < 1 / cap) {
      this.animationFrame = requestAnimationFrame(this.frame);
      return;
    }
    const dt = Math.min(this.frameAccumulator, TURN.maxFrameDelta);
    this.frameAccumulator = 0;
    this.step(dt * this.timeScale);
    this.render();
    this.animationFrame = requestAnimationFrame(this.frame);
  }

  /** Test hook: step simulation deterministically without waiting on rAF. */
  advance(seconds, { render = true } = {}) {
    const steps = Math.max(1, Math.ceil(seconds / TURN.debugStep));
    for (let i = 0; i < steps; i += 1) this.step(TURN.debugStep);
    if (render) this.render();
  }

  /** Flat, JSON-safe view of one tank for the debug API and e2e tests. */
  serializeTank(tank) {
    return {
      id: tank.id,
      health: tank.health,
      alive: tank.alive,
      buried: Boolean(tank.buried),
      inTunnel: Boolean(tank.inTunnel),
      canFire: tank.canFire ?? tank.alive,
      ammo: { ...tank.inventory },
      position: {
        x: tank.model.position.x,
        y: tank.model.position.y,
        z: tank.model.position.z,
      },
      aim: { ...tank.aim },
      isMoving: Boolean(tank.isMoving),
      moveSteps: tank.moveSteps ?? 0,
      stepOptions: tank.stepOptions ? tank.stepOptions() : { backward: false, forward: false },
    };
  }

  debugSnapshot() {
    const serializeImpact = (impact) => ({
      type: impact.type,
      point: impact.point ? { x: impact.point.x, y: impact.point.y, z: impact.point.z } : null,
      tankId: impact.tankId ?? null,
      time: impact.time,
      ammoId: impact.ammoId ?? null,
      isBomblet: impact.isBomblet ?? false,
      dud: impact.dud ?? false,
      trace: impact.trace ?? false,
      beam: impact.beam ?? null,
      summary: impact.summary
        ? {
            totalDamage: impact.summary.totalDamage,
            hits: impact.summary.hits.map((hit) => ({
              tankId: hit.tank.id,
              amount: hit.amount,
              direct: hit.direct,
              blocked: hit.blocked,
            })),
            destroyed: impact.summary.destroyed.map((tank) => tank.id),
          }
        : null,
    });
    return {
      board: snapshotBoard({
        terrain: this.world.terrain,
        tanks: this.tanks,
        hazards: this.hazards,
        scores: this.scores,
        volleyIndex: this.volleyIndex,
      }),
      state: this.state,
      mode: this.mode,
      turn: this.turn,
      volleyIndex: this.volleyIndex,
      activeSide: this.activeSide,
      outcome: this.outcome,
      outcomeReason: this.outcomeReason,
      scores: { ...this.scores },
      player: this.serializeTank(this.player),
      enemy: this.serializeTank(this.enemy),
      controls: { ...this.playerAim },
      selectedAmmo: this.selectedAmmo,
      tracerHint: this.tracerHint ? { ...this.tracerHint } : null,
      prediction: this.lastPrediction
        ? {
            impacts: this.lastPrediction.impacts.map(serializeImpact),
            outOfBounds: this.lastPrediction.outOfBounds,
            duration: this.lastPrediction.duration,
            splitPoint: this.lastPrediction.splitPoint,
          }
        : null,
      lastVolley: this.lastVolley
        ? {
            owner: this.lastVolley.owner.id,
            ammoId: this.lastVolley.ammo.id,
            impacts: this.lastVolley.impacts.map(serializeImpact),
          }
        : null,
      stats: { ...this.stats },
      hazards: this.hazards.state(),
      wind: { ...this.wind },
      windLevel: this.windLevel,
      handSeed: this.handSeed,
      hand: [...this.playerHand],
      enemyHand: [...this.enemyHand],
      hasActiveProjectiles: this.projectiles.getActiveCount() > 0,
    };
  }

  setTimeScale(scale) {
    this.timeScale = clamp(Number(scale) || 1, TURN.minTimeScale, TURN.maxTimeScale);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.animationFrame);
    this.clearTimers();
    this.playerController.dispose();
    this.projectiles.dispose();
    this.audio.dispose();
    this.player.dispose();
    this.enemy.dispose();
    this.deckObserver.disconnect();
    this.container.parentElement.style.removeProperty('--command-deck-space');
    this.world.dispose();
  }
}
