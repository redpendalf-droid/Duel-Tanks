import { payloadOf } from '../../src/gameplay/WeaponSpec.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';
import { COMBAT, MODES, MOVE, WIND, WORLD } from '../../src/core/GameConfig.js';
import { AMMO, AMMO_ORDER, dealDuelHand } from '../../src/gameplay/AmmoCatalog.js';
import { mulberry32 } from '../../src/core/MathUtils.js';

const root = path.resolve(import.meta.dirname, '../..');
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const reducedMotion = { reducedMotion: 'reduce' };

function findChromium() {
  const explicit =
    process.env.CHROME_PATH ??
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
    process.env.PLAYWRIGHT_CHROMIUM_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;

  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
    path.join(process.env.HOME ?? '', '.cache', 'ms-playwright'),
    path.join(process.env.HOME ?? '', 'Library', 'Caches', 'ms-playwright'),
  ].filter(Boolean);

  for (const base of roots) {
    if (!fs.existsSync(base)) continue;
    const entries = fs.readdirSync(base).filter((entry) => entry.startsWith('chromium-'));
    for (const entry of entries) {
      const candidates = [
        path.join(base, entry, 'chrome-win64', 'chrome.exe'),
        path.join(base, entry, 'chrome-linux', 'chrome'),
        path.join(base, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      ];
      const found = candidates.find((candidate) => fs.existsSync(candidate));
      if (found) return found;
    }
  }
  return null;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (response.ok) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Vite did not answer on ${url}`);
}

function advanceUntil(page, predicate, maxSeconds = 36) {
  return page.evaluate(
    ({ predicateSource, maxSeconds }) => {
      const game = window.__game;
      const predicate = new Function('game', `return (${predicateSource})(game);`);
      let steps = 0;
      const limit = Math.ceil(maxSeconds * 60);
      while (steps < limit && !predicate(game)) {
        game.advance(1 / 60, { render: false });
        steps += 1;
      }
      return steps;
    },
    { predicateSource: predicate.toString(), maxSeconds },
  );
}

function stateSnapshot(page) {
  return page.evaluate(() => {
    const game = window.__game;
    return {
      state: game.state,
      turn: game.turn,
      outcome: game.outcome,
      health: [game.player.health, game.enemy.health],
      ammo: { ...game.player.inventory },
      selectedAmmo: game.selectedAmmo,
      stats: { ...game.stats },
      prediction: window.__TANK_GAME__.getPrediction(),
      lastVolley: window.__TANK_GAME__.getLastVolley(),
      craters: game.world.terrain.craterCount,
      phase: game.hud.hud?.dataset.phase ?? null,
      move: {
        steps: game.player.moveSteps,
        isMoving: game.player.isMoving,
        options: game.debugSnapshot().player.stepOptions,
      },
      mode: game.mode,
      volleyIndex: game.volleyIndex,
      scores: { ...game.scores },
      positions: {
        player: { ...game.debugSnapshot().player.position },
        enemy: { ...game.debugSnapshot().enemy.position },
      },
    };
  });
}

async function completeDraft(page) {
  await page.waitForFunction(() => window.__game.state === 'shop');
  const cards = page.locator('#shop-candidates button[data-shop-ammo]');
  const accept = page.locator('#shop-accept');
  assert.equal(await cards.count(), 20);
  assert.equal(await accept.isDisabled(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__game.state), 'shop');
  await page.locator('[data-shop-ammo="standard"]').press('Enter');
  assert.equal(await page.locator('[data-shop-ammo="standard"]').getAttribute('data-owner'), 'player');
  for (let pick = 1; pick < 10; pick += 1) {
    const free = page.locator('#shop-candidates button[data-owner=""]');
    assert.equal(await free.count(), 20 - 2 * pick);
    await free.first().click();
  }
  assert.equal(await page.locator('#shop-candidates [data-owner="player"]').count(), 10);
  assert.equal(await page.locator('#shop-candidates [data-owner="enemy"]').count(), 10);
  await accept.press('Enter');
}

async function run() {
  const chromePath = findChromium();
  assert.ok(
    chromePath,
    'Chromium was not found. Install it with `pnpm exec playwright-core install chromium` or set CHROME_PATH.',
  );
  assert.ok(fs.existsSync(viteBin), 'Vite is not installed. Run `pnpm install` first.');

  const baseUrl = process.env.SMOKE_BASE_URL;
  let server = null;
  let browser = null;
  const pageErrors = [];

  try {
    let url = baseUrl;
    if (!url) {
      const port = await getFreePort();
      url = `http://127.0.0.1:${port}/`;
      // --bypass-lock: a developer dev server may already own the project lock.
      server = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock', '--configLoader', 'runner'], {
        cwd: root,
        stdio: 'ignore',
        windowsHide: true,
      });
      await waitForServer(url);
    }

    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await context.grantPermissions([]).catch(() => {});
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !/WebGL|GPU|swiftshader/i.test(message.text())) {
        pageErrors.push(`console: ${message.text()}`);
      }
    });
    await page.emulateMedia(reducedMotion);
    await page.goto(`${url}?test=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__TANK_GAME__), null, { timeout: 15000 });
    await page.waitForSelector('#start-button', { state: 'visible' });

    const menu = await page.evaluate(() => ({
      state: window.__game.state,
      startVisible: window.__game.hud.startVisible,
    }));
    assert.equal(menu.state, 'menu');
    assert.equal(menu.startVisible, true);

    // --- phase 2: the victory model is a pre-battle choice ---------------
    const menuModes = await page.evaluate(() => ({
      options: [...document.querySelectorAll('.mode-option')].map((button) => button.dataset.mode),
      active: [...document.querySelectorAll('.mode-option.is-active')].map((button) => button.dataset.mode),
      protocol: document.querySelector('#mode-value').textContent,
      spec: document.querySelector('#mode-spec').textContent,
    }));
    assert.deepEqual(menuModes.options, ['classic', 'duel', 'practice']);
    assert.deepEqual(menuModes.active, ['classic'], 'Classic is armed by default');
    assert.equal(menuModes.protocol, 'ОЧКИ');

    await page.click('.mode-option[data-mode="duel"]');
    await page.press('.mode-option[data-mode="classic"]', 'Enter');
    const classicMenu = await page.evaluate(() => ({
      mode: window.__game.mode,
      state: window.__game.state,
      startVisible: window.__game.hud.startVisible,
      pressed: document.querySelector('.mode-option[data-mode="classic"]').getAttribute('aria-pressed'),
      spec: document.querySelector('#mode-spec').textContent,
    }));
    assert.equal(classicMenu.mode, 'classic');
    assert.equal(classicMenu.state, 'menu', 'Enter on a mode card must not start the battle');
    assert.equal(classicMenu.startVisible, true);
    assert.equal(classicMenu.pressed, 'true');
    assert.equal(classicMenu.spec, 'ОЧКИ РЕШАЮТ');

    await page.press('.mode-option[data-mode="duel"]', 'Enter');
    const backToDuel = await page.evaluate(() => window.__game.mode);
    assert.equal(backToDuel, 'duel', 'The selector must switch back');

    // --- phase 7: the wind is a pre-battle setting ------------------------
    const windMenu = await page.evaluate(() => ({
      options: [...document.querySelectorAll('.wind-option')].map((button) => button.dataset.wind),
      active: [...document.querySelectorAll('.wind-option.is-active')].map((button) => button.dataset.wind),
      value: document.querySelector('#wind-value').textContent,
      spec: document.querySelector('#wind-spec').textContent,
    }));
    assert.deepEqual(windMenu.options, ['none', 'low', 'medium', 'high']);
    assert.deepEqual(windMenu.active, ['none'], 'Calm is armed by default');
    assert.equal(windMenu.spec, 'ШТИЛЬ');
    assert.match(windMenu.value, /^0\.0/u);

    await page.click('.wind-option[data-wind="high"]');
    const armedWind = await page.evaluate(() => ({
      level: window.__TANK_GAME__.getWind().level,
      pressed: document.querySelector('.wind-option[data-wind="high"]').getAttribute('aria-pressed'),
      spec: document.querySelector('#wind-spec').textContent,
      ticker: document.querySelector('#start-wind').textContent,
      state: window.__game.state,
    }));
    assert.equal(armedWind.level, 'high');
    assert.equal(armedWind.pressed, 'true');
    assert.equal(armedWind.spec, 'СИЛЬНЫЙ');
    assert.match(armedWind.ticker, /СИЛЬНЫЙ/u);
    assert.equal(armedWind.state, 'menu', 'Arming the wind must not start the battle');

    // Back to calm: the rest of the suite keeps the sea it was tuned on.
    await page.click('.wind-option[data-wind="none"]');
    assert.equal(await page.evaluate(() => window.__TANK_GAME__.getWind().level), 'none');

    // Enter must launch the battle, and must not leak into PlayerController as FIRE.
    await page.focus('#start-button');
    await page.keyboard.press('Enter');
    // The turn opens on manoeuvre: steps first, gunnery afterwards.
    await page.waitForFunction(() => window.__game.state === 'player_move');
    const started = await stateSnapshot(page);
    assert.equal(started.state, 'player_move');
    assert.equal(started.phase, 'player_move');
    assert.equal(started.stats.playerShots, 0, 'Enter on the start screen must not fire a shell');
    assert.equal(started.prediction.impacts.length, 1);
    assert.equal(started.prediction.impacts[0].type, 'terrain');
    assert.equal(started.prediction.impacts[0].dud, false);
    // Invariant instead of a frozen coordinate: the opening shot clears the
    // central ridge and comes down on the enemy half of the sector.
    const openingX = started.prediction.impacts[0].point.x;
    assert.ok(openingX > 0 && openingX < WORLD.maxX, `Opening shot landed at x=${openingX}`);
    assert.equal(started.mode, 'duel');
    assert.equal(Object.keys(started.ammo).length, 5);
    assert.ok(Object.values(started.ammo).every((rounds) => rounds >= 5 && rounds <= 8));
    const duelHud = await page.evaluate(() => ({
      scored: document.querySelector('#hud').classList.contains('is-scored'),
      volleyHidden: document.querySelector('#volley-slot').hidden,
      slotDisplay: getComputedStyle(document.querySelector('.tank-card__score')).display,
      protocol: document.querySelector('#mode-value').textContent,
    }));
    assert.equal(duelHud.scored, false);
    assert.equal(duelHud.volleyHidden, true, 'A duel has no volley counter');
    assert.equal(duelHud.slotDisplay, 'none', 'A duel does not show a scoreboard');
    assert.equal(duelHud.protocol, 'ДУЭЛЬ');
    assert.equal(started.move.steps, MOVE.stepsPerRound, 'A turn starts with a full step budget');
    assert.equal(started.move.isMoving, false);

    // --- manoeuvre phase -------------------------------------------------
    // One arrow press is one step, and the hull really moves.
    await page.keyboard.press('ArrowRight');
    await advanceUntil(page, (game) => !game.player.isMoving);
    const stepped = await stateSnapshot(page);
    assert.equal(stepped.move.steps, started.move.steps - 1, 'ArrowRight must spend one manoeuvre step');
    assert.ok(
      stepped.positions.player.x > started.positions.player.x + 1,
      `A forward step must move the hull: ${started.positions.player.x} -> ${stepped.positions.player.x}`,
    );
    assert.notEqual(
      stepped.prediction.impacts[0].point.x,
      started.prediction.impacts[0].point.x,
      'The arc must be recomputed for the new muzzle position',
    );

    // Mid-step the turn stays pinned to manoeuvre: neither the trigger nor
    // "К ПРИЦЕЛУ" may cut the animation short (one integrator, one truth).
    const midStep = await page.evaluate(() => {
      const game = window.__game;
      const api = window.__TANK_GAME__;
      const beforeX = game.player.x;
      const muzzleBefore = game.player.getMuzzleState().origin;
      api.moveStep(-1);
      const moving = game.player.isMoving;
      const stepsDuring = game.player.moveSteps;
      api.fire();
      const stateAfterFire = game.state;
      api.readyToFire();
      const stateAfterReady = game.state;
      game.advance(3, { render: false });
      const muzzleAfter = game.player.getMuzzleState().origin;
      return {
        muzzleShift: {
          x: muzzleAfter.x - muzzleBefore.x,
          z: muzzleAfter.z - muzzleBefore.z,
        },
        moving,
        stepsDuring,
        stateAfterFire,
        stateAfterReady,
        shots: game.stats.playerShots,
        isMoving: game.player.isMoving,
        state: game.state,
        hullShift: game.player.x - beforeX,
      };
    });
    assert.equal(midStep.moving, true, 'moveStep must animate the step');
    assert.equal(midStep.stateAfterFire, 'player_move', 'FIRE mid-step must not open the gunnery phase');
    assert.equal(midStep.stateAfterReady, 'player_move', 'Switching to gunnery mid-step must be refused');
    assert.equal(midStep.shots, 0, 'Nothing may fire during a step');
    assert.equal(midStep.isMoving, false, 'The step must finish on its own');
    assert.equal(midStep.hullShift, -MOVE.stepDistance, 'The hull must travel exactly one step');
    // Hull pitch can shift the muzzle farther along X as it changes slopes.
    assert.ok(midStep.muzzleShift.x < 0, 'The muzzle must travel backward with the hull');
    assert.ok(Math.abs(midStep.muzzleShift.z) < 0.05, 'A step must not slide the gun sideways');

    const backHome = await stateSnapshot(page);
    assert.equal(backHome.positions.player.x, started.positions.player.x, 'Steps are reversible');
    await page.evaluate(() => window.__TANK_GAME__.moveStep(-1));
    await advanceUntil(page, (game) => !game.player.isMoving);
    const refusedStep = await stateSnapshot(page);
    assert.equal(refusedStep.move.steps, backHome.move.steps, 'A refused step must not spend the budget');
    assert.equal(refusedStep.positions.player.x, backHome.positions.player.x);

    await page.keyboard.press('Space');
    const aiming = await stateSnapshot(page);
    assert.equal(aiming.stats.playerShots, 0, 'Switching to gunnery must not fire');
    assert.equal(aiming.phase, 'player_aim');

    // The dotted preview and the live shell must share one integrator.
    await page.evaluate(() => window.__TANK_GAME__.setControls({ elevation: 52, power: 57, ammo: 'standard' }));
    const aimed = await stateSnapshot(page);
    assert.equal(aimed.prediction.impacts[0].type, 'tank');
    assert.equal(aimed.prediction.impacts[0].tankId, 'enemy');
    assert.equal(aimed.prediction.impacts[0].dud, false);
    const predictedPoint = aimed.prediction.impacts[0].point;
    const predictedDamage = aimed.prediction.impacts[0].summary?.totalDamage ?? null;
    assert.equal(predictedDamage, null, 'Forecast impacts do not resolve damage yet');

    await page.evaluate(() => window.__TANK_GAME__.fire());
    await advanceUntil(page, (game) => game.lastVolley?.owner?.id === 'player');
    const impact = await stateSnapshot(page);
    assert.equal(impact.lastVolley.impacts[0].type, 'tank');
    assert.equal(impact.lastVolley.impacts[0].tankId, 'enemy');
    const livePoint = impact.lastVolley.impacts[0].point;
    const drift = Math.hypot(
      livePoint.x - predictedPoint.x,
      livePoint.y - predictedPoint.y,
      livePoint.z - predictedPoint.z,
    );
    assert.ok(drift < 1e-9, `Preview/live drift was ${drift}`);
    const expectedDirect = Math.round(payloadOf(AMMO.standard, 'explosion').damage * COMBAT.directHitMultiplier);
    assert.equal(
      impact.health[1],
      COMBAT.maxHealth - expectedDirect,
      `A standard direct hit should remove ${expectedDirect} HP`,
    );
    assert.equal(
      impact.craters,
      impact.lastVolley.impacts.filter((entry) => !entry.dud && entry.type !== 'out').length,
      'Every live impact carves exactly one crater',
    );
    assert.equal(impact.stats.playerShots, 1);
    assert.equal(impact.stats.playerHits, 1);
    assert.equal(impact.stats.playerDirect, 1);

    // A new turn always opens on manoeuvre again.
    await advanceUntil(page, (game) => ['player_move', 'game_over'].includes(game.state));
    const afterEnemy = await stateSnapshot(page);
    assert.ok(['player_move', 'game_over'].includes(afterEnemy.state));
    assert.ok(afterEnemy.stats.enemyShots >= 1, 'The enemy commander should have taken its turn');

    // Restart from a live turn, then exercise cluster dud accounting.
    await page.evaluate(() => window.__TANK_GAME__.restart());
    await page.waitForFunction(() => window.__game.state === 'player_move');
    const restarted = await stateSnapshot(page);
    assert.equal(restarted.move.steps, MOVE.stepsPerRound, 'A restart restores the step budget');
    assert.equal(restarted.health[0], COMBAT.maxHealth);
    assert.equal(restarted.health[1], COMBAT.maxHealth);
    assert.equal(restarted.turn, 1);
    assert.equal(restarted.stats.playerShots, 0);

    // The duel ignores the volley counter even when it is far past the limit.
    const duelGuard = await page.evaluate(() => {
      const game = window.__game;
      game.volleyIndex = 99;
      const decision = game.evaluateOutcome();
      game.volleyIndex = 0;
      return { finished: decision.finished, reason: decision.reason };
    });
    assert.equal(duelGuard.finished, false, 'A duel is decided by armour, not by volleys');
    assert.equal(duelGuard.reason, 'ongoing');

    // Ammunition and aim can be prepared during manoeuvre; firing needs gunnery.
    const clusterSeed = Array.from({ length: 100 }, (_, seed) => seed)
      .find((seed) => dealDuelHand(mulberry32(seed)).ids.includes('cluster'));
    assert.notEqual(clusterSeed, undefined, 'Expected a seeded hand with a cluster round');
    await page.evaluate((seed) => {
      window.__game.reseedHands(seed);
      window.__TANK_GAME__.dealHands();
      window.__TANK_GAME__.setControls({ elevation: 10, power: 100, ammo: 'cluster' });
    }, clusterSeed);
    const dudPrediction = await stateSnapshot(page);
    assert.equal(dudPrediction.prediction.impacts.length, 1);
    assert.equal(dudPrediction.prediction.impacts[0].dud, true);
    assert.ok(dudPrediction.ammo.cluster >= 5 && dudPrediction.ammo.cluster <= 8);
    await page.evaluate(() => {
      window.__TANK_GAME__.readyToFire();
      window.__TANK_GAME__.fire();
    });
    await advanceUntil(page, (game) => game.lastVolley?.owner?.id === 'player');
    const dudVolley = await stateSnapshot(page);
    assert.equal(dudVolley.lastVolley.impacts[0].dud, true);
    assert.equal(dudVolley.lastVolley.impacts[0].summary.totalDamage, 0);
    assert.equal(dudVolley.health[1], COMBAT.maxHealth, 'A dud must not damage the target');
    assert.equal(dudVolley.ammo.cluster, dudPrediction.ammo.cluster - 1);

    // Close the match through the real result screen, then restart it with Enter.
    await page.evaluate(() => {
      const game = window.__game;
      game.enemy.health = 0;
      game.enemy.alive = false;
      game.finishBattle();
      game.advance(1.5, { render: false });
    });
    await page.waitForFunction(() => document.querySelector('#result-screen').classList.contains('is-visible'));
    const result = await page.evaluate(() => ({
      state: window.__game.state,
      outcome: window.__game.outcome,
      title: document.querySelector('#result-title').textContent,
      className: document.querySelector('#result-screen').className,
    }));
    assert.equal(result.state, 'game_over');
    assert.equal(result.outcome, 'victory');
    assert.equal(result.title, 'ПОБЕДА');
    assert.match(result.className, /is-visible/);

    await page.focus('#result-restart');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__game.state === 'player_move');
    const afterResultRestart = await stateSnapshot(page);
    assert.equal(afterResultRestart.state, 'player_move');
    assert.equal(afterResultRestart.stats.playerShots, 0, 'Enter on restart must not fire a shell');
    assert.equal(afterResultRestart.health[0], COMBAT.maxHealth);
    assert.equal(afterResultRestart.health[1], COMBAT.maxHealth);
    assert.equal(afterResultRestart.turn, 1);

    // --- phase 2: classic 10-volley scoring ------------------------------
    await page.goto(`${url}?test=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__TANK_GAME__), null, { timeout: 15000 });
    await page.waitForSelector('#start-button', { state: 'visible' });
    const classicHudBefore = await page.evaluate(() => ({
      protocol: document.querySelector('#mode-value').textContent,
      spec: document.querySelector('#mode-spec').textContent,
      scored: document.querySelector('#hud').classList.contains('is-scored'),
      slots: [...document.querySelectorAll('.tank-card__score')].map((node) => getComputedStyle(node).display),
      armour: [...document.querySelectorAll('.health-block')].map((node) => getComputedStyle(node).display),
    }));
    assert.equal(classicHudBefore.protocol, 'ОЧКИ');
    assert.equal(classicHudBefore.spec, 'ОЧКИ РЕШАЮТ');
    assert.equal(classicHudBefore.scored, true);
    assert.deepEqual(classicHudBefore.armour, ['none', 'none']);
    assert.ok(
      classicHudBefore.slots.every((display) => display !== 'none'),
      `Both crews must show a scoreboard: ${classicHudBefore.slots}`,
    );

    await page.keyboard.press('Enter');
    await completeDraft(page);
    await page.waitForFunction(() => window.__game.state === 'player_move');
    const classicStart = await stateSnapshot(page);
    assert.equal(classicStart.mode, 'classic');
    assert.equal(classicStart.volleyIndex, 0);
    assert.deepEqual(classicStart.scores, { player: 0, enemy: 0 });
    assert.equal(classicStart.move.steps, MOVE.stepsPerMatch);
    assert.deepEqual(Object.values(classicStart.ammo), Array(10).fill(1));
    const tenth = page.locator('#ammo-list [data-slot="0"]');
    assert.equal(await tenth.count(), 1);
    const tenthId = await tenth.getAttribute('data-ammo');
    await page.keyboard.press('0');
    assert.equal((await stateSnapshot(page)).selectedAmmo, tenthId);
    await page.keyboard.press('1');
    assert.equal((await stateSnapshot(page)).selectedAmmo, 'standard');
    // Spend two moves and return to the opening firing position.
    await page.evaluate(() => {
      const game = window.__game;
      for (const direction of [1, -1]) {
        game.movePlayer(direction);
        game.advance(0.7, { render: false });
      }
    });
    assert.equal((await stateSnapshot(page)).move.steps, MOVE.stepsPerMatch - 2);
    const classicRibbon = await page.evaluate(() => ({
      hidden: document.querySelector('#volley-slot').hidden,
      text: document.querySelector('#volley-slot').textContent,
    }));
    assert.equal(classicRibbon.hidden, false);
    assert.match(classicRibbon.text, /ЗАЛП 01 \/ 10/);

    // A direct hit scores: damage x the direct bonus x the shell weight.
    await page.evaluate(() => window.__TANK_GAME__.readyToFire());
    await page.evaluate(() => window.__TANK_GAME__.setControls({ elevation: 52, power: 57, ammo: 'standard' }));
    await page.evaluate(() => window.__TANK_GAME__.fire());
    await advanceUntil(page, (game) => game.lastVolley?.owner?.id === 'player');
    const scoredVolley = await stateSnapshot(page);
    const directPoints = Math.round(payloadOf(AMMO.standard, 'explosion').damage * MODES.classic.scoreDirectBonus * AMMO.standard.score.weight);
    assert.equal(scoredVolley.lastVolley.impacts[0].tankId, 'enemy');
    assert.equal(scoredVolley.scores.player, directPoints);
    assert.equal(scoredVolley.scores.enemy, 0, 'The enemy has not answered yet');

    // A volley is a pair: the counter only advances once the answer has landed.
    await advanceUntil(page, (game) => game.state === 'player_move' && game.volleyIndex === 1);
    const paired = await stateSnapshot(page);
    assert.equal(paired.stats.enemyShots, 1, 'The enemy answer closes the volley');
    assert.equal(paired.turn, 3, 'The next player turn opens after the pair');
    assert.equal(paired.move.steps, MOVE.stepsPerMatch - 2, 'Classic does not refill manoeuvre steps');
    assert.equal(paired.ammo.standard, 0, 'Classic cannot reuse the fired weapon');
    const firstEnemyMovesLeft = await page.evaluate(() => window.__game.enemy.moveSteps);
    assert.ok([MOVE.stepsPerMatch, MOVE.stepsPerMatch - 1].includes(firstEnemyMovesLeft), 'AI may stay or spend one match step before firing');
    const slotScores = await page.evaluate(() => ({
      player: document.querySelector('[data-score="player"] [data-score-value]').textContent,
      enemy: document.querySelector('[data-score="enemy"] [data-score-value]').textContent,
    }));
    assert.equal(slotScores.player, String(paired.scores.player));
    assert.equal(slotScores.enemy, String(paired.scores.enemy));

    // Exercise a signed self-hit through live combat and the game's scoring.
    const selfHit = await page.evaluate(() => {
      const game = window.__game;
      const before = game.scores.player;
      const hit = game.combat.applyHit({ tank: game.player, ownerTank: game.player, amount: before + 10 });
      game.aggregateStats({ owner: game.player, impacts: [{ summary: { hits: [hit] } }] });
      return {
        score: game.scores.player,
        health: game.player.health,
        hudScore: document.querySelector('[data-score="player"] [data-score-value]').textContent,
      };
    });
    assert.equal(selfHit.score, -10);
    assert.equal(selfHit.health, COMBAT.maxHealth);
    assert.equal(selfHit.hudScore, '-10');

    // Play the remaining pairs on simulated time without seeding the outcome.
    const limit = MODES.classic.volleys;
    for (let volley = 1; volley < limit; volley += 1) {
      await page.evaluate(() => {
        window.__TANK_GAME__.readyToFire();
        window.__TANK_GAME__.fire();
      });
      await advanceUntil(page, (game) => game.state === 'player_move' || game.state === 'game_over', 60);
      const next = await stateSnapshot(page);
      assert.equal(next.volleyIndex, volley + 1);
      assert.equal(next.stats.playerShots, volley + 1);
      assert.equal(next.stats.enemyShots, volley + 1);
      assert.equal(next.state, volley + 1 === limit ? 'game_over' : 'player_move');
    }
    await advanceUntil(page, (game) => game.hud.resultScreen.classList.contains('is-visible'));
    const pointsResult = await page.evaluate(() => ({
      state: window.__game.state,
      outcome: window.__game.outcome,
      reason: window.__game.outcomeReason,
      volleyIndex: window.__game.volleyIndex,
      scores: { ...window.__game.scores },
      health: [window.__game.player.health, window.__game.enemy.health],
      eyebrow: document.querySelector('#result-eyebrow').textContent,
      sub: document.querySelector('#result-sub').textContent,
      scoreline: document.querySelector('#result-scoreline').textContent,
      scorelineHidden: document.querySelector('#result-scoreline').hidden,
      stats: [...document.querySelectorAll('#result-stats > div')].length,
    }));
    assert.equal(pointsResult.state, 'game_over');
    assert.equal(pointsResult.reason, 'points', 'The match must end on points, not on destruction');
    const { player, enemy } = pointsResult.scores;
    assert.equal(pointsResult.outcome, player === enemy ? 'draw' : player > enemy ? 'victory' : 'defeat');
    assert.equal(pointsResult.volleyIndex, limit, 'The counter stops exactly on the limit');
    assert.deepEqual(pointsResult.health, [COMBAT.maxHealth, COMBAT.maxHealth]);
    assert.match(pointsResult.eyebrow, /СЧЁТ РЕШАЕТ/);
    assert.equal(pointsResult.scorelineHidden, false);
    assert.match(pointsResult.scoreline, /ОЧКИ/);
    assert.ok(
      pointsResult.scoreline.includes(pointsResult.scores.player.toLocaleString('ru-RU')),
      `Scoreline must show the final score: ${pointsResult.scoreline}`,
    );
    assert.match(pointsResult.sub, /Залпы отыграны|залпов отыграны/i);
    assert.equal(pointsResult.stats, 4, 'The shot statistics stay a four-column grid');

    await page.goto(`${url}?test=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__TANK_GAME__), null, { timeout: 15000 });
    await page.click('.mode-option[data-mode="practice"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__game.state === 'player_move');
    const practiceStart = await page.evaluate(() => ({
      board: window.__TANK_GAME__.getState().board,
      cards: [...document.querySelectorAll('[data-ammo]')].map((card) => [card.dataset.ammo, card.dataset.count]),
      scoreHidden: getComputedStyle(document.querySelector('.tank-card__score')).display === 'none',
      armourHidden: getComputedStyle(document.querySelector('.health-block')).display === 'none',
      shopVisible: window.__game.hud.shopVisible,
      moveBudget: document.querySelector('#move-steps').textContent,
    }));
    assert.deepEqual(practiceStart.cards, AMMO_ORDER.map((id) => [id, '∞']));
    assert.deepEqual(practiceStart.board.hands.player, AMMO_ORDER.map((id) => ({ id, uses: 'unlimited' })));
    assert.deepEqual(practiceStart.board.hands.enemy, []);
    assert.equal(practiceStart.scoreHidden, true);
    assert.equal(practiceStart.armourHidden, true);
    assert.equal(practiceStart.shopVisible, false);
    assert.equal(practiceStart.moveBudget, '∞');

    // Pick a card that has a finite reserve in a duel, hit the target and return
    // to the player without changing armour, charging ammo, or scoring.
    await page.click('[data-ammo="heavy"]');
    const practiceAim = await page.evaluate(() => {
      const api = window.__TANK_GAME__;
      api.readyToFire();
      for (let power = 55; power <= 72; power += 1) {
        const snapshot = api.setControls({ elevation: 52, power });
        const impact = snapshot.prediction.impacts.find((candidate) => candidate.tankId === 'enemy');
        if (impact) return impact;
      }
      return null;
    });
    assert.ok(practiceAim, 'The training gun must have a direct firing solution');
    await page.click('#fire-button');
    await advanceUntil(page, (game) => game.state === 'player_move' && game.stats.playerShots === 1);
    const practice = await page.evaluate(() => ({ ...window.__TANK_GAME__.getState(),
      charges: window.__game.player.inventory.heavy,
    }));
    assert.equal(practice.state, 'player_move');
    assert.equal(practice.selectedAmmo, 'heavy');
    assert.equal(practice.lastVolley.ammoId, 'heavy');
    assert.deepEqual(practice.lastVolley.impacts[0].point, practiceAim.point);
    assert.ok(practice.lastVolley.impacts[0].summary.totalDamage > 0);
    assert.equal(practice.charges, Infinity);
    assert.equal(practice.stats.enemyShots, 0);
    assert.equal(practice.outcome, null);
    assert.deepEqual(practice.board.score, { player: 0, enemy: 0 });
    assert.deepEqual(practice.board.tanks.map((tank) => tank.health), [COMBAT.maxHealth, COMBAT.maxHealth]);
    assert.ok(practice.board.terrain.revision > practiceStart.board.terrain.revision);

    // A buried crew can spend the turn on excavation through the same control
    // that fires a shell when the cannon is clear.
    await page.evaluate(() => {
      const game = window.__game;
      game.world.terrain.bury(game.player);
      game.advance(0.1, { render: false });
      window.__TANK_GAME__.readyToFire();
    });
    assert.equal(await page.locator('[data-tank-state]').first().textContent(), 'ЗАСЫПАН');
    assert.equal(await page.locator('.fire-button__main').textContent(), 'DIG');
    assert.ok(await page.locator('#fire-button').isEnabled());
    await page.click('#fire-button');
    await advanceUntil(page, (game) => game.state === 'player_move' && game.turn > 2);
    const excavated = await page.evaluate(() => {
      const game = window.__game;
      return {
        tank: game.debugSnapshot().player,
        terrain: game.debugSnapshot().board.terrain,
        shots: game.stats.playerShots,
        cutaway: game.world.terrain.material.transparent,
      };
    });
    assert.equal(excavated.shots, 1);
    assert.equal(excavated.tank.buried, false);
    assert.equal(excavated.tank.inTunnel, true);
    assert.equal(excavated.tank.canFire, true);
    assert.equal(excavated.cutaway, true);
    assert.ok(excavated.terrain.voidColumns > 0);

    // Use a fresh training board for each card so earlier craters cannot change the aim.
    for (const [id, count, splits] of [
      ['standard', 1, false], ['heavy', 1, false], ['threeshot', 3, false], ['fiveshot', 5, false],
      ['tommygun', 6, false], ['scattershot', 5, true], ['firecracker', 5, true],
    ]) {
      await page.evaluate(() => window.__TANK_GAME__.restart());
      await page.locator(`[data-ammo="${id}"]`).click();
      assert.equal(await page.locator('#ammo-description').textContent(), AMMO[id].description);
      const forecast = await page.evaluate(({ count, splits }) => {
        const api = window.__TANK_GAME__;
        api.readyToFire();
        for (let power = 48; power <= 67; power += 1) {
          const { prediction } = api.setControls({ elevation: 52, power });
          if (prediction.impacts.length !== count || prediction.impacts.some((impact) => impact.dud)) continue;
          const { paths, splitMarker } = window.__game.world.preview;
          return {
            ...prediction,
            paths: paths.filter((entry) => entry.visible).length,
            splitVisible: splitMarker.visible,
          };
        }
        return null;
      }, { count, splits });
      assert.ok(forecast, `${id}: expected ${count} forecast impacts`);
      assert.equal(forecast.paths, count + Number(splits), `${id}: all paths visible`);
      assert.equal(forecast.splitVisible, splits, `${id}: split indicator`);
      await page.click('#fire-button');
      await advanceUntil(page, (game) => game.state === 'player_move' && game.stats.playerShots === 1);
      const fired = await stateSnapshot(page);
      assert.equal(fired.state, 'player_move');
      assert.equal(fired.stats.playerShots, 1, `${id}: one turn per volley`);
      assert.equal(fired.ammo[id], Infinity);
      assert.equal(fired.lastVolley.ammoId, id);
      const impactKeys = (impacts) => impacts.map(({ type, point }) => JSON.stringify([type, point])).sort();
      assert.deepEqual(impactKeys(fired.lastVolley.impacts), impactKeys(forecast.impacts), `${id}: preview/live parity`);
      assert.ok(fired.craters > 0, `${id}: live impacts deform the terrain`);
    }

    for (const id of ['dirtmover', 'mountainmover', 'piledriver', 'builder', 'magicwall', 'dirtslinger']) {
      await page.evaluate(() => window.__TANK_GAME__.restart());
      await page.locator(`[data-ammo="${id}"]`).click();
      assert.equal(await page.locator('#ammo-description').textContent(), AMMO[id].description);
      const before = await page.evaluate(() => {
        const game = window.__game;
        const api = window.__TANK_GAME__;
        api.readyToFire();
        for (let power = 48; power <= 67; power += 1) {
          const { prediction } = api.setControls({ elevation: 52, power });
          if (prediction.impacts[0]?.type !== 'terrain') continue;
          return { impact: prediction.impacts[0], board: game.debugSnapshot().board.terrain };
        }
        return null;
      });
      assert.ok(before, `${id}: expected an impact on terrain`);
      await page.click('#fire-button');
      await advanceUntil(page, (game) => game.lastVolley?.owner === game.player);
      const after = await page.evaluate(() => {
        const game = window.__game;
        return {
          impact: game.debugSnapshot().lastVolley.impacts[0],
          board: game.debugSnapshot().board.terrain,
          effect: game.lastVolley.impacts[0].summary.terrainEffect,
          dustVisible: game.world.effects.smokeSystem.particles.some((particle) => particle.active),
        };
      });
      assert.deepEqual(after.impact.point, before.impact.point, `${id}: preview/live parity`);
      assert.ok(after.board.revision > before.board.revision, `${id}: terrain changed`);
      assert.equal(after.effect, AMMO[id].terrain.label);
      assert.equal(await page.locator('#banner-title').textContent(), AMMO[id].terrain.label);
      assert.ok(after.dustVisible, `${id}: impact dust`);
    }

    for (const id of ['digger', 'groundhog', 'worm', 'homingworm']) {
      await page.evaluate(() => window.__TANK_GAME__.restart());
      await page.locator(`[data-ammo="${id}"]`).click();
      assert.equal(await page.locator('#ammo-description').textContent(), AMMO[id].description);
      const before = await page.evaluate(() => {
        const game = window.__game;
        const api = window.__TANK_GAME__;
        api.readyToFire();
        for (let power = 48; power <= 67; power += 1) {
          const { prediction } = api.setControls({ elevation: 52, power });
          if (prediction.impacts[0]?.type !== 'terrain') continue;
          if (!game.lastPrediction.segments.some(({ kind }) => kind === 'digging')) continue;
          return { impact: prediction.impacts[0], board: game.debugSnapshot().board.terrain };
        }
        return null;
      });
      assert.ok(before, `${id}: expected a forecast with underground travel`);
      await page.click('#fire-button');
      await advanceUntil(page, (game) => game.lastVolley?.owner === game.player);
      const after = await page.evaluate(() => {
        const game = window.__game;
        const impact = game.lastVolley.impacts[0];
        return {
          point: impact.point,
          effect: impact.summary.terrainEffect,
          board: game.debugSnapshot().board.terrain,
          dustVisible: game.world.effects.smokeSystem.particles.some((particle) => particle.active),
        };
      });
      assert.deepEqual(after.point, before.impact.point, `${id}: preview/live parity`);
      assert.ok(after.board.voidColumns > before.board.voidColumns, `${id}: the shot leaves a tunnel`);
      assert.equal(after.effect, AMMO[id].terrain.label);
      assert.ok(after.dustVisible, `${id}: impact dust`);
    }

    // Wave D: aim for a real bounce or roll on a fresh practice board, then
    // compare the impacts from the fire button with the complete forecast.
    for (const [id, phase, count] of [
      ['jackhammer', 'ballistic', 5], ['ricochet', 'ballistic', 1], ['cruiser', 'rolling', 1], ['roller', 'rolling', 1],
    ]) {
      await page.evaluate(() => window.__TANK_GAME__.restart());
      const card = page.locator(`[data-ammo="${id}"]`);
      assert.equal(await card.getAttribute('data-count'), '∞');
      await card.click();
      assert.equal(await page.locator('#ammo-description').textContent(), AMMO[id].description);
      const forecast = await page.evaluate(({ phase, count }) => {
        const game = window.__game;
        const api = window.__TANK_GAME__;
        api.readyToFire();
        for (const elevation of [52, 40, 65, 30]) {
          for (let power = 48; power <= 67; power += 1) {
            const { prediction } = api.setControls({ elevation, power });
            // A later ballistic segment is a bounce; rolling follows the initial arc.
            const hasGroundTravel = game.lastPrediction.segments.slice(1).some(({ kind }) => kind === phase);
            if (!hasGroundTravel || prediction.impacts.length !== count) continue;
            if (prediction.impacts.some(({ type, dud }) => dud || !['terrain', 'tank'].includes(type))) continue;
            return prediction.impacts;
          }
        }
        return null;
      }, { phase, count });
      assert.ok(forecast, `${id}: expected ${count} forecast impacts after ground contact`);
      await page.click('#fire-button');
      await advanceUntil(page, (game) => game.lastVolley?.owner === game.player);
      const fired = await stateSnapshot(page);
      assert.equal(fired.lastVolley.ammoId, id);
      assert.equal(fired.stats.playerShots, 1, `${id}: one turn per volley`);
      assert.equal(fired.ammo[id], Infinity);
      const impactKeys = (impacts) => impacts.map(({ type, point, tankId }) => ({ type, point, tankId }));
      assert.deepEqual(impactKeys(fired.lastVolley.impacts), impactKeys(forecast), `${id}: preview/live parity`);
      assert.ok(fired.craters > 0, `${id}: live impacts deform the terrain`);
      assert.match(await page.locator('#banner-title').textContent(), /ПОПАДАНИЕ|ПРОМАХ/, `${id}: result feedback`);
    }

    await page.evaluate(() => window.__TANK_GAME__.restart());
    const jumpCard = page.locator('[data-ammo="jumpjets"]');
    assert.equal(await jumpCard.getAttribute('data-count'), '∞');
    await jumpCard.click();
    assert.equal(await page.locator('#ammo-description').textContent(), AMMO.jumpjets.description);
    const beforeJump = await page.evaluate(() => {
      const api = window.__TANK_GAME__;
      api.readyToFire();
      for (let power = 48; power <= 80; power += 4) {
        const state = api.setControls({ elevation: 52, power });
        const landing = state.prediction.impacts[0];
        if (landing?.type !== 'landing') continue;
        const { x, z } = state.player.position;
        if (Math.hypot(landing.point.x - x, landing.point.z - z) > 1) return state;
      }
      return null;
    });
    assert.ok(beforeJump, 'jumpjets: expected a preview that relocates the tank');
    assert.equal(beforeJump.prediction.impacts.length, 1);
    await page.click('#fire-button');
    await advanceUntil(page, (game) => game.lastVolley?.owner === game.player);
    const afterJump = await page.evaluate(() => window.__TANK_GAME__.getState());
    assert.equal(afterJump.lastVolley.ammoId, 'jumpjets');
    assert.equal(afterJump.lastVolley.impacts.length, 1);
    const [landing] = afterJump.lastVolley.impacts;
    assert.equal(landing.type, 'landing');
    assert.equal(landing.summary?.totalDamage ?? 0, 0);
    assert.deepEqual(landing.point, beforeJump.prediction.impacts[0].point, 'jumpjets: preview/live parity');
    const { x, z } = landing.point;
    assert.deepEqual({ x: afterJump.player.position.x, z: afterJump.player.position.z }, { x, z });
    assert.deepEqual(afterJump.board.terrain, beforeJump.board.terrain, 'jumpjets: no terrain deformation');
    assert.deepEqual(afterJump.enemy.position, beforeJump.enemy.position, 'jumpjets: only the firing tank moves');
    assert.equal(afterJump.player.health, beforeJump.player.health);
    assert.equal(afterJump.enemy.health, beforeJump.enemy.health);
    assert.equal(afterJump.stats.playerShots, 1);
    assert.equal(afterJump.stats.playerHits, beforeJump.stats.playerHits);
    assert.deepEqual(afterJump.scores, beforeJump.scores);
    assert.equal(await page.locator('#banner-title').textContent(), 'ПРИЗЕМЛЕНИЕ');
    assert.equal(await page.locator('#banner-sub').textContent(), 'ПРЫЖОК ЗАВЕРШЁН');
    await advanceUntil(page, (game) => game.state === 'player_move');
    const afterJumpTurn = await stateSnapshot(page);
    assert.equal(afterJumpTurn.state, 'player_move');
    assert.equal(afterJumpTurn.stats.enemyShots, 0);
    assert.equal(afterJumpTurn.ammo.jumpjets, Infinity);
    assert.deepEqual({ x: afterJumpTurn.positions.player.x, z: afterJumpTurn.positions.player.z }, { x, z });

    for (const id of ['seeker', 'homingmissile', 'zapper', 'sniperrifle', 'cannonball', 'laser', 'tracer']) {
      await page.evaluate(() => window.__TANK_GAME__.restart());
      const card = page.locator(`[data-ammo="${id}"]`);
      assert.equal(await card.getAttribute('data-count'), '∞');
      await card.click();
      assert.equal(await page.locator('#ammo-description').textContent(), AMMO[id].description);
      const forecast = await page.evaluate((id) => {
        const api = window.__TANK_GAME__;
        api.readyToFire();
        const elevations = id === 'laser' ? [0, -3, -6, -10, -15, 8] : [52, 40, 35, 60, 25, 70];
        for (const elevation of elevations) {
          for (let power = 50; power <= 72; power += 2) {
            const state = api.setControls({ elevation, power });
            if (state.prediction?.impacts.length !== (id === 'tracer' ? 5 : 1)) continue;
            if (state.prediction.impacts.some(({ type, dud }) => dud || (id !== 'laser' && !['terrain', 'tank', 'air'].includes(type)))) continue;
            return state;
          }
        }
        return null;
      }, id);
      assert.ok(forecast, `${id}: expected a complete forecast`);
      await page.click('#fire-button');
      await advanceUntil(page, (game) => game.lastVolley?.owner === game.player);
      const { fired, traces, beams } = await page.evaluate(() => {
        const transients = window.__game.world.effects.transients;
        return {
          fired: window.__TANK_GAME__.getState(),
          traces: transients.filter(({ object }) => object.isLine).length,
          beams: transients.filter(({ object }) => object.geometry?.type === 'CylinderGeometry').length,
        };
      });
      const impactKeys = (impacts) => impacts.map(({ type, point, tankId }) => JSON.stringify([type, point, tankId])).sort();
      assert.equal(fired.lastVolley.ammoId, id);
      assert.equal(fired.stats.playerShots, 1);
      assert.deepEqual(impactKeys(fired.lastVolley.impacts), impactKeys(forecast.prediction.impacts), `${id}: preview/live parity`);
      if (id === 'laser' || id === 'tracer') {
        assert.deepEqual(fired.board.terrain, forecast.board.terrain, `${id}: undisturbed terrain`);
      }
      if (id === 'laser') assert.ok(beams >= 2, 'laser: visible beam');
      if (id === 'tracer') {
        assert.equal(traces, 5, 'tracer: five visible trails');
        assert.equal(fired.enemy.health, forecast.enemy.health);
        assert.deepEqual(fired.scores, forecast.scores);
        await advanceUntil(page, (game) => game.state === 'player_move');
        const next = await page.evaluate(() => window.__TANK_GAME__.getState());
        assert.ok(Number.isFinite(next.tracerHint?.delta), 'tracer: next-turn aiming hint');
        const hint = page.locator('#tracer-hint');
        assert.equal(await hint.isVisible(), true);
        assert.match(await hint.textContent(), /\d+\s*°/u);
        await page.evaluate(() => window.__TANK_GAME__.restart());
        assert.equal(await hint.isVisible(), false);
      }
    }

    for (const [id, count] of [
      ['napalm', 1], ['hailstorm', 16], ['chainreaction', 7],
      ['pineapple', 9], ['crazyivan', 7], ['spider', 8],
    ]) {
      await page.evaluate(() => window.__TANK_GAME__.restart());
      const card = page.locator(`[data-ammo="${id}"]`);
      assert.equal(await card.getAttribute('data-count'), '∞');
      await card.click();
      assert.equal(await page.locator('#ammo-description').textContent(), AMMO[id].description);
      const forecast = await page.evaluate((count) => {
        const api = window.__TANK_GAME__;
        api.readyToFire();
        for (const elevation of [52, 45, 60]) {
          for (let power = 48; power <= 66; power += 2) {
            const { prediction } = api.setControls({ elevation, power });
            if (prediction?.impacts.length !== count || prediction.impacts.some(({ type }) => type === 'out')) continue;
            return prediction.impacts;
          }
        }
        return null;
      }, count);
      assert.ok(forecast, `${id}: expected ${count} forecast impacts`);
      await page.click('#fire-button');
      if (id === 'chainreaction') {
        await advanceUntil(page, (game) => (game.currentVolley?.impacts.length ?? 0) > 0);
        const during = await page.evaluate(() => ({ impacts: window.__game.currentVolley?.impacts.length, active: window.__TANK_GAME__.getState().hasActiveProjectiles }));
        assert.deepEqual(during, { impacts: 1, active: true });
      }
      await advanceUntil(page, (game) => game.lastVolley?.owner === game.player);
      const fired = await page.evaluate(() => window.__TANK_GAME__.getState());
      const keys = (impacts) => impacts.map(({ type, point, tankId, time }) => JSON.stringify([type, point, tankId, time])).sort();
      assert.equal(fired.lastVolley.ammoId, id);
      assert.equal(fired.stats.playerShots, 1);
      assert.deepEqual(keys(fired.lastVolley.impacts), keys(forecast), `${id}: preview/live parity`);
      if (id === 'napalm') {
        assert.equal(fired.hazards.length, 1);
        assert.ok(await page.evaluate(() => window.__game.hazards.zones[0].mesh.userData.surface?.isMesh));
      }
    }

    // --- phase 7: a real battle in a real wind ----------------------------
    // A page reload is the cleanest way allowed to reach the menu again, and it
    // proves the wind survives the whole boot path.
    await page.goto(`${url}?test=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__TANK_GAME__), null, { timeout: 15000 });
    await page.waitForSelector('#start-button', { state: 'visible' });
    await page.click('.wind-option[data-wind="medium"]');
    await page.click('.mode-option[data-mode="practice"]');
    await page.click('#start-button');
    await page.waitForFunction(() => window.__game.state === 'player_move');

    const windBattle = await page.evaluate(() => ({
      wind: window.__TANK_GAME__.getWind(),
      level: window.__game.windLevel,
      value: document.querySelector('#wind-value').textContent,
      flow: document.querySelector('#wind-value').dataset.flow,
    }));
    assert.equal(windBattle.level, 'medium');
    assert.equal(windBattle.wind.speed, WIND.levels.medium.speed);
    assert.notEqual(windBattle.wind.x, 0, 'The armed level is drawn into a direction at kick-off');
    assert.match(windBattle.value, /^4\.8\s*[→←]$/u);
    assert.equal(windBattle.flow, windBattle.wind.sign > 0 ? 'right' : 'left');

    // Locked once the battle runs: the forecast would otherwise change under the shell.
    assert.equal(
      await page.evaluate(() => {
        window.__TANK_GAME__.setWind('high');
        return window.__TANK_GAME__.getWind().level;
      }),
      'medium',
      'Wind is a pre-battle setting',
    );

    const windForecast = await page.evaluate(() => {
      const api = window.__TANK_GAME__;
      api.readyToFire();
      for (const elevation of [52, 45, 60, 40, 35]) {
        for (let power = 46; power <= 72; power += 2) {
          const { prediction } = api.setControls({ elevation, power });
          if (prediction?.impacts.length === 1 && prediction.impacts[0].type === 'terrain' && !prediction.outOfBounds) {
            return { elevation, power, impacts: prediction.impacts };
          }
        }
      }
      return null;
    });
    assert.ok(windForecast, 'a wind shot reaches open ground');
    await page.click('#fire-button');
    await advanceUntil(page, (game) => game.lastVolley?.owner === game.player);
    const windFired = await page.evaluate(() => window.__TANK_GAME__.getState());
    assert.equal(windFired.stats.playerShots, 1);
    assert.equal(windFired.wind.speed, WIND.levels.medium.speed);
    const windKeys = (impacts) => impacts.map(({ type, point }) => JSON.stringify([type, point])).sort();
    assert.deepEqual(windKeys(windFired.lastVolley.impacts), windKeys(windForecast.impacts), 'wind: preview/live parity');

    assert.deepEqual(pageErrors, []);
    console.log(
      'E2E smoke passed: menu, wind, shop, manoeuvre, preview/live parity, AI, restart, cluster dud, classic points, practice, excavation and waves A–F.',
    );
  } finally {
    await browser?.close().catch(() => {});
    if (server) {
      server.kill();
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        server.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

run().catch((error) => {
  console.error(error.stack ?? error);
  process.exitCode = 1;
});
