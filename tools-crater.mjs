import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

function findChromium() {
  const base = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
  for (const entry of fs.readdirSync(base).filter((e) => e.startsWith('chromium-'))) {
    const c = path.join(base, entry, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const browser = await chromium.launch({
  executablePath: findChromium(),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, reducedMotion: 'reduce' });
page.on('pageerror', (e) => console.error('PAGE ERROR', e));
await page.goto('http://127.0.0.1:5173/?test=1', { waitUntil: 'load' });
await page.waitForFunction(() => window.__game && window.__TANK_GAME__);
await page.waitForTimeout(800);

const report = await page.evaluate(async () => {
  const game = window.__game;
  const terrain = game.world.terrain;
  const AMMO = game.combat ? null : null;
  const catalog = await import('/src/gameplay/AmmoCatalog.js');
  const probe = (x, z) => +(terrain.heightAt(x, z) - terrain.rawHeight(x, z)).toFixed(3);

  const rows = [];
  const spot = { x: -10, z: 0 };
  for (const id of ['standard', 'heavy', 'cluster']) {
    const ammo = catalog.getAmmo(id);
    const base = terrain.rawHeight(spot.x, spot.z);
    terrain.carveCrater({ x: spot.x, y: base, z: spot.z }, ammo.craterRadius, ammo.craterDepth);
    let deepest = 0;
    let rimHighest = -Infinity;
    for (let dx = -14; dx <= 14; dx += 0.25) {
      const d = probe(spot.x + dx, spot.z);
      deepest = Math.min(deepest, d);
      rimHighest = Math.max(rimHighest, d);
    }
    // How many Z cells does a crater span? (grid aliasing along Z, cellZ = 1.36)
    rows.push({
      id,
      craterRadius: ammo.craterRadius,
      craterDepth: ammo.craterDepth,
      measuredDepth: deepest,
      measuredRim: rimHighest,
      spanXCells: +((ammo.craterRadius * 2 * 1.35) / terrain.cellX).toFixed(1),
      spanZCells: +((ammo.craterRadius * 2 * 1.35) / terrain.cellZ).toFixed(1),
    });
    terrain.reset();
  }
  return { rows, craterCount: terrain.craterCount, cell: [terrain.cellX, terrain.cellZ] };
});
console.log(JSON.stringify(report, null, 1));

// Visual proof: dig three craters next to the player tank and look at them.
await page.evaluate(async () => {
  const game = window.__game;
  const terrain = game.world.terrain;
  const catalog = await import('/src/gameplay/AmmoCatalog.js');
  const spots = [
    { id: 'standard', x: -26, z: 0 },
    { id: 'heavy', x: -14, z: 0 },
    { id: 'cluster', x: -3, z: 2 },
  ];
  for (const s of spots) {
    const ammo = catalog.getAmmo(s.id);
    const base = terrain.rawHeight(s.x, s.z);
    terrain.carveCrater({ x: s.x, y: base, z: s.z }, ammo.craterRadius, ammo.craterDepth);
  }
});
await page.waitForTimeout(1200);
await page.screenshot({ path: 'shots/05-craters-now.png' });
await browser.close();
