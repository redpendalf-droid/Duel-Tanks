import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

function findChromium() {
  const roots = [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright')].filter(Boolean);
  for (const base of roots) {
    if (!fs.existsSync(base)) continue;
    for (const entry of fs.readdirSync(base).filter((e) => e.startsWith('chromium-'))) {
      const c = path.join(base, entry, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(c)) return c;
    }
  }
  return null;
}

const url = process.env.SHOT_URL ?? 'http://127.0.0.1:5173/?test=1';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: findChromium(),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-lcd-text'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__game && window.__TANK_GAME__, null, { timeout: 30000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(outDir, '01-menu.png') });

await page.click('#start-button');
await page.waitForFunction(() => window.__game.state !== 'menu', null, { timeout: 20000 });
await page.waitForTimeout(2500);
await page.screenshot({ path: path.join(outDir, '02-battle.png') });

// Fire a heavy shell into the middle of the field and watch the crater appear.
await page.evaluate(() => {
  window.__TANK_GAME__.setControls({ elevation: 34, power: 78, azimut: 0, ammo: 'heavy' });
});
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(outDir, '03-aim.png') });

await page.evaluate(() => { window.__TANK_GAME__.fire(); });
await page.evaluate(() => {
  const game = window.__game;
  for (let i = 0; i < 60 * 40; i += 1) game.advance(1 / 60, { render: false });
});
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(outDir, '04-impact.png') });

console.log(JSON.stringify({
  errors,
  state: await page.evaluate(() => window.__TANK_GAME__.getState()),
}, null, 2));
await browser.close();
