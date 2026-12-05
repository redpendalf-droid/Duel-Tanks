import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
function findChromium() {
  const base = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
  for (const e of fs.readdirSync(base).filter((x) => x.startsWith('chromium-'))) {
    const c = path.join(base, e, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(c)) return c;
  }
  return null;
}
const browser = await chromium.launch({ executablePath: findChromium(), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
page.on('pageerror', (e) => console.error('PAGE ERROR', e));
await page.goto('http://127.0.0.1:5173/?test=1', { waitUntil: 'load' });
await page.waitForFunction(() => window.__game && window.__TANK_GAME__);
await page.waitForTimeout(1000);
const info = await page.evaluate(async () => {
  const game = window.__game;
  const world = game.world;
  const terrain = world.terrain;
  const catalog = await import('/src/gameplay/AmmoCatalog.js');
  for (const [id, x] of [['standard', -22], ['heavy', -10], ['cluster', 2]]) {
    const ammo = catalog.getAmmo(id);
    const base = terrain.rawHeight(x, 0);
    terrain.carveCrater({ x, y: base, z: 0 }, ammo.craterRadius, ammo.craterDepth);
  }
  document.querySelector('#start-screen').classList.add('is-hidden');
  document.querySelector('#hud')?.classList.add('is-hidden');
  const rig = world.cameraRig;
  rig.update = () => {};
  const cam = rig.camera;
  cam.position.set(-10, 34, 16);
  cam.lookAt(-10, 4, 0);
  cam.updateProjectionMatrix();
  const names = [];
  world.scene?.traverse?.((o) => { if (o.isMesh) names.push(`${o.name || o.type}:${o.geometry?.attributes?.position?.count ?? 0}`); });
  return { meshes: names.slice(0, 24), foregroundVisible: world.terrain.foreground ? world.terrain.foreground.visible : null };
});
await page.waitForTimeout(1000);
await page.screenshot({ path: 'shots/before-05-topdown.png' });
console.log(JSON.stringify(info, null, 1));
await browser.close();
