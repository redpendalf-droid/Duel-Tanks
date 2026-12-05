import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const prefix = process.env.SHOT_PREFIX ?? 'before';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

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
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-lcd-text'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(process.env.SHOT_URL ?? 'http://127.0.0.1:5173/?test=1', { waitUntil: 'load' });
await page.waitForFunction(() => window.__game && window.__TANK_GAME__);
await page.waitForTimeout(1200);

const shot = (name) => page.screenshot({ path: path.join(outDir, `${prefix}-${name}.png`) });

await shot('01-menu');
await page.click('#start-button');
await page.waitForFunction(() => window.__game.state !== 'menu');
await page.waitForTimeout(2200);
await shot('02-battle');

// Freeze the camera rig so we can compose a close-up of freshly carved terrain.
const measurements = await page.evaluate(async () => {
  const game = window.__game;
  const terrain = game.world.terrain;
  const catalog = await import('/src/gameplay/AmmoCatalog.js');
  const rows = [];
  const probes = [];
  const spots = [
    { id: 'standard', x: -20, z: 0 },
    { id: 'heavy', x: -12, z: 0 },
    { id: 'cluster', x: -4, z: 0 },
  ];

  for (const spot of spots) {
    const ammo = catalog.getAmmo(spot.id);
    const base = terrain.rawHeight(spot.x, spot.z);
    terrain.carveCrater({ x: spot.x, y: base, z: spot.z }, ammo.craterRadius, ammo.craterDepth);
    let deepest = 0;
    let rim = -Infinity;
    for (let dx = -14; dx <= 14; dx += 0.2) {
      const delta = terrain.heightAt(spot.x + dx, spot.z) - terrain.rawHeight(spot.x + dx, spot.z);
      deepest = Math.min(deepest, delta);
      rim = Math.max(rim, delta);
    }
    rows.push({
      id: spot.id,
      radius: ammo.craterRadius,
      depthNm: ammo.craterDepth,
      measuredDepth: +deepest.toFixed(2),
      measuredRim: +rim.toFixed(2),
      craterWidthM: +((ammo.craterRadius * 2.7)).toFixed(1),
      depthToWidthRatio: +(Math.abs(deepest) / (ammo.craterRadius * 2.7)).toFixed(3),
    });

    const camera = game.world.cameraRig.camera;
    probes.push({ spot, camera: { x: camera.position.x, y: camera.position.y, z: camera.position.z } });
  }

  const rig = game.world.cameraRig;
  const base = terrain.heightAt(-12, 0);
  rig.update = () => {};
  const camera = rig.camera;
  camera.position.set(-12, base + 4.2, 21);
  camera.lookAt(-12, base + 0.2, 0);
  camera.updateProjectionMatrix();
  document.querySelector('#start-screen').classList.add('is-hidden');
  return { rows, groundAtRow: +base.toFixed(2) };
});

await page.waitForTimeout(900);
await shot('03-craters-closeup');

await page.evaluate(() => {
  const rig = window.__game.world.cameraRig;
  rig.reset();
  const camera = rig.camera;
  camera.position.set(8, 20, 52);
  camera.lookAt(-4, 6, 0);
  camera.updateProjectionMatrix();
});
await page.waitForTimeout(900);
await shot('04-craters-field');

console.log(JSON.stringify({ errors, measurements }, null, 1));
await browser.close();
