/**
 * Manual visual QA: captures the final screenshot set against a running
 * `pnpm dev` server (default http://127.0.0.1:5173/).
 *
 * Usage: pnpm dev  (in another terminal), then:
 *        node tests/e2e/capture.mjs
 */
import { chromium } from 'playwright-core';
import { advanceUntil, openGame, screenshot, state } from './helpers.mjs';

const flushFrames = async (page, frames = 3) => {
  for (let i = 0; i < frames; i += 1) {
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  }
};

const advance = async (page, seconds) => {
  await page.evaluate((value) => window.__game.advance(value, { render: false }), seconds);
  await flushFrames(page);
};

async function run() {
  const { browser, page, errors } = await openGame(chromium, {
    viewport: { width: 1600, height: 900 },
  });
  try {
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    await page.waitForFunction(() => document.querySelector('#boot')?.classList.contains('is-hidden'), null, {
      timeout: 15000,
    }).catch(() => {});
    await flushFrames(page, 6);

    console.log('menu');
    await screenshot(page, 'final-01-menu');

    await page.evaluate(() => window.__game.hud.openHelp());
    await flushFrames(page, 3);
    await screenshot(page, 'final-02-help');
    await page.evaluate(() => window.__game.hud.closeHelp());
    await flushFrames(page, 2);

    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__game.state === 'player_aim');
    await advance(page, 2.2);
    console.log('aim / opening near-miss');
    await screenshot(page, 'final-03-aim');

    // A solved direct shot: the preview and the live shell share one trajectory.
    await page.evaluate(() => window.__TANK_GAME__.setControls({ elevation: 52, power: 57, ammo: 'standard' }));
    await advance(page, 0.3);
    await screenshot(page, 'final-04-direct-preview');

    await page.evaluate(() => window.__TANK_GAME__.fire());
    await advance(page, 1.15);
    console.log('flight');
    await screenshot(page, 'final-05-flight');

    await advanceUntil(page, (game) => game.lastVolley?.owner?.id === 'player');
    // Capture the impact before the turn-switch timer starts the enemy volley.
    await flushFrames(page, 3);
    console.log('impact');
    await screenshot(page, 'final-06-impact');

    await advance(page, 1.8);
    await screenshot(page, 'final-07-smoke');

    await advanceUntil(page, (game) => ['player_aim', 'game_over'].includes(game.state));
    const afterAi = await state(page);
    if (afterAi.state !== 'player_aim') {
      throw new Error(`Expected another player turn, got ${afterAi.state}`);
    }

    await page.evaluate(() => window.__TANK_GAME__.setControls({ elevation: 62, power: 70, ammo: 'cluster' }));
    await advance(page, 0.4);
    await screenshot(page, 'final-08-cluster-preview');

    await page.evaluate(() => window.__TANK_GAME__.fire());
    await advanceUntil(
      page,
      (game) => game.projectiles.volleys.some((volley) => volley.projectiles.size > 1),
    );
    await advance(page, 0.05);
    console.log('cluster split');
    await screenshot(page, 'final-09-cluster-split');

    await advanceUntil(page, (game) => game.lastVolley?.owner?.id === 'player');
    await advance(page, 0.25);
    await screenshot(page, 'final-10-cluster-impact');

    await advanceUntil(page, (game) => ['player_aim', 'game_over'].includes(game.state));
    await page.evaluate(() => {
      const game = window.__game;
      game.restartBattle();
      game.advance(1.4, { render: false });
    });
    await flushFrames(page, 3);

    await page.evaluate(() => window.__TANK_GAME__.setControls({ elevation: 52, power: 57, ammo: 'standard' }));
    await page.evaluate(() => window.__TANK_GAME__.fire());
    await advanceUntil(page, (game) => ['enemy_thinking', 'enemy_aiming'].includes(game.state));
    await advance(page, 0.2);
    console.log('enemy turn');
    await screenshot(page, 'final-11-enemy-turn');

    await page.evaluate(() => {
      const game = window.__game;
      game.enemy.health = 0;
      game.enemy.alive = false;
      game.finishBattle();
      game.advance(1.6, { render: false });
    });
    await flushFrames(page, 4);
    console.log('victory');
    await screenshot(page, 'final-12-victory');

    // Narrow viewport sanity pass.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      const game = window.__game;
      game.restartBattle();
      game.advance(1.6, { render: false });
    });
    await flushFrames(page, 4);
    const overflow = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      bodyWidth: document.body.scrollWidth,
    }));
    console.log('mobile overflow', overflow);
    if (overflow.documentWidth > overflow.viewport + 1) {
      throw new Error(`Horizontal overflow on mobile: ${JSON.stringify(overflow)}`);
    }
    await screenshot(page, 'final-13-mobile');

    if (errors.length) throw new Error(`Page errors:\n${errors.join('\n')}`);
    console.log('Captured final screenshots in screenshots/.');
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error.stack ?? error);
  process.exitCode = 1;
});
