import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';
import { COMBAT, WORLD } from '../../src/core/GameConfig.js';
import { AMMO } from '../../src/gameplay/AmmoCatalog.js';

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
      server = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'], {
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

    // Enter must launch the battle, and must not leak into PlayerController as FIRE.
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__game.state === 'player_aim');
    const started = await stateSnapshot(page);
    assert.equal(started.state, 'player_aim');
    assert.equal(started.stats.playerShots, 0, 'Enter on the start screen must not fire a shell');
    assert.equal(started.prediction.impacts.length, 1);
    assert.equal(started.prediction.impacts[0].type, 'terrain');
    assert.equal(started.prediction.impacts[0].dud, false);
    // Invariant instead of a frozen coordinate: the opening shot clears the
    // central ridge and comes down on the enemy half of the sector.
    const openingX = started.prediction.impacts[0].point.x;
    assert.ok(openingX > 0 && openingX < WORLD.maxX, `Opening shot landed at x=${openingX}`);
    assert.equal(started.mode, 'duel');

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
    const expectedDirect = Math.round(AMMO.standard.damage * COMBAT.directHitMultiplier);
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

    await advanceUntil(page, (game) => ['player_aim', 'game_over'].includes(game.state));
    const afterEnemy = await stateSnapshot(page);
    assert.ok(['player_aim', 'game_over'].includes(afterEnemy.state));
    assert.ok(afterEnemy.stats.enemyShots >= 1, 'The enemy commander should have taken its turn');

    // Restart from a live turn, then exercise cluster dud accounting.
    await page.evaluate(() => window.__TANK_GAME__.restart());
    await page.waitForFunction(() => window.__game.state === 'player_aim');
    const restarted = await stateSnapshot(page);
    assert.equal(restarted.health[0], COMBAT.maxHealth);
    assert.equal(restarted.health[1], COMBAT.maxHealth);
    assert.equal(restarted.turn, 1);
    assert.equal(restarted.stats.playerShots, 0);

    await page.evaluate(() => window.__TANK_GAME__.setControls({ elevation: 10, power: 100, ammo: 'cluster' }));
    const dudPrediction = await stateSnapshot(page);
    assert.equal(dudPrediction.prediction.impacts.length, 1);
    assert.equal(dudPrediction.prediction.impacts[0].dud, true);
    assert.equal(dudPrediction.ammo.cluster, 2);
    await page.evaluate(() => window.__TANK_GAME__.fire());
    await advanceUntil(page, (game) => game.lastVolley?.owner?.id === 'player');
    const dudVolley = await stateSnapshot(page);
    assert.equal(dudVolley.lastVolley.impacts[0].dud, true);
    assert.equal(dudVolley.lastVolley.impacts[0].summary.totalDamage, 0);
    assert.equal(dudVolley.health[1], COMBAT.maxHealth, 'A dud must not damage the target');
    assert.equal(dudVolley.ammo.cluster, 1);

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
    await page.waitForFunction(() => window.__game.state === 'player_aim');
    const afterResultRestart = await stateSnapshot(page);
    assert.equal(afterResultRestart.state, 'player_aim');
    assert.equal(afterResultRestart.stats.playerShots, 0, 'Enter on restart must not fire a shell');
    assert.equal(afterResultRestart.health[0], COMBAT.maxHealth);
    assert.equal(afterResultRestart.health[1], COMBAT.maxHealth);
    assert.equal(afterResultRestart.turn, 1);

    assert.deepEqual(pageErrors, []);
    console.log('E2E smoke passed: menu -> Enter start -> preview/live parity -> AI turn -> restart -> cluster dud -> result -> keyboard restart.');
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
