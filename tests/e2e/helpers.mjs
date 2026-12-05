/**
 * Shared helpers for the optional manual QA scripts in this folder.
 * `smoke.mjs` is self-contained because it must run with zero setup.
 */
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const SHOTS_DIR = path.join(ROOT, 'screenshots');
export const DEFAULT_URL = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:5173/';

export function findChromium() {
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
    for (const entry of fs.readdirSync(base).filter((name) => name.startsWith('chromium-'))) {
      const candidates = [
        path.join(base, entry, 'chrome-win64', 'chrome.exe'),
        path.join(base, entry, 'chrome-linux', 'chrome'),
        path.join(base, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      ];
      const found = candidates.find((candidate) => fs.existsSync(candidate));
      if (found) return found;
    }
  }
  throw new Error('Chromium not found. Install it with `pnpm exec playwright-core install chromium`.');
}

export const LAUNCH_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

export async function openGame(chromium, { url = DEFAULT_URL, viewport = { width: 1280, height: 720 } } = {}) {
  const browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
    args: LAUNCH_ARGS,
  });
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${url}?test=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__TANK_GAME__), null, { timeout: 20000 });
  return { browser, page, errors };
}

export async function advanceUntil(page, predicate, maxSeconds = 40) {
  const source = typeof predicate === 'function' ? predicate.toString() : predicate;
  return page.evaluate(
    ({ source, maxSeconds }) => {
      const game = window.__game;
      const test = new Function('game', `return (${source})(game);`);
      let steps = 0;
      const limit = Math.ceil(maxSeconds * 60);
      while (steps < limit && !test(game)) {
        game.advance(1 / 60, { render: false });
        steps += 1;
      }
      return steps;
    },
    { source, maxSeconds },
  );
}

export async function waitForSettledFrame(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

export async function screenshot(page, name) {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${name}.png`);
  await waitForSettledFrame(page);
  await page.screenshot({ path: file });
  return file;
}

export function state(page) {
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
      lastVolley: window.__TANK_GAME__.getLastVolley(),
      craters: game.world.terrain.craterCount,
    };
  });
}
