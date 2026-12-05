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
const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
page.on('pageerror', (e) => console.error('PAGE ERROR', e));
await page.goto('http://127.0.0.1:5173/?test=1', { waitUntil: 'load' });
await page.waitForFunction(() => window.__game && window.__TANK_GAME__);
const out = await page.evaluate(async () => {
  const game = window.__game;
  const terrain = game.world.terrain;
  const catalog = await import('/src/gameplay/AmmoCatalog.js');
  const ammo = catalog.getAmmo('heavy');
  const spot = { x: -10, z: 0 };
  const base = terrain.rawHeight(spot.x, spot.z);
  terrain.carveCrater({ x: spot.x, y: base, z: spot.z }, ammo.craterRadius, ammo.craterDepth);
  const color = terrain.colorAttribute ?? terrain.geometry.getAttribute('color');
  const grass = terrain.material.color;
  const at = (x, z) => {
    const ix = Math.round((x - -76) / terrain.cellX);
    const iz = Math.round((z - -30) / terrain.cellZ);
    const i = terrain.getVertexIndex(ix, iz);
    return {
      dH: +(terrain.heights[i] - terrain.baseHeights[i]).toFixed(2),
      scorch: +terrain.scorch[i].toFixed(2),
      rgb: [+color.array[i * 3].toFixed(2), +color.array[i * 3 + 1].toFixed(2), +color.array[i * 3 + 2].toFixed(2)],
    };
  };
  return {
    vertexColors: terrain.material.vertexColors,
    materialHasMap: !!terrain.material.map,
    cellX: terrain.cellX,
    cellZ: terrain.cellZ,
    center: at(spot.x, spot.z),
    rimZ: at(spot.x, spot.z + 5.5),
    near1: at(spot.x + 1, spot.z),
    outside: at(spot.x + 22, spot.z),
    blades: game.world.scenery ? Object.keys(game.world.scenery) : null,
  };
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
