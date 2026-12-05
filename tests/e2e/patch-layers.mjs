import { chromium } from 'playwright-core';
import { advanceUntil, openGame, screenshot } from './helpers.mjs';

const flush = (page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const { browser, page } = await openGame(chromium, { viewport: { width: 1600, height: 900 } });
try {
  await page.waitForFunction(() => document.querySelector('#boot')?.classList.contains('is-hidden'));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__game.state === 'player_aim');
  await page.evaluate(() => window.__game.advance(1.5, { render: false }));
  await page.evaluate(() => window.__TANK_GAME__.setControls({ elevation: 52, power: 57, ammo: 'standard' }));
  await page.evaluate(() => window.__TANK_GAME__.fire());
  await advanceUntil(page, (game) => game.lastVolley?.owner?.id === 'player');
  await flush(page);
  await page.evaluate(() => {
    document.querySelector('.ui-layer').style.display = 'none';
  });

  const labels = { 3: 'back', 4: 'mid', 5: 'near' };
  for (const [index, label] of Object.entries(labels)) {
    await page.evaluate(
      ({ index }) => {
        const atmosphere = window.__game.world.scene.getObjectByName('Atmosphere');
        atmosphere.children.forEach((child, i) => {
          child.visible = i !== Number(index);
        });
      },
      { index },
    );
    await flush(page);
    await screenshot(page, `probe-patch-no-${label}`);
  }

  const screen = await page.evaluate(() => {
    const camera = window.__game.world.camera;
    const atmosphere = window.__game.world.scene.getObjectByName('Atmosphere');
    const result = {};
    for (const [index, label] of [
      [3, 'back'],
      [4, 'mid'],
      [5, 'near'],
    ]) {
      const mesh = atmosphere.children[index];
      const positions = mesh.geometry.getAttribute('position');
      const points = [];
      for (let i = 0; i < positions.count; i += 2) {
        const v = mesh.position.clone().fromBufferAttribute(positions, i);
        mesh.localToWorld(v);
        v.project(camera);
        points.push({
          x: Math.round((v.x * 0.5 + 0.5) * 1600),
          y: Math.round((-v.y * 0.5 + 0.5) * 900),
        });
      }
      result[label] = {
        first: points[0],
        last: points[points.length - 1],
        minY: Math.min(...points.map((p) => p.y)),
        maxY: Math.max(...points.map((p) => p.y)),
      };
    }
    return result;
  });
  console.log(JSON.stringify(screen, null, 1));
} finally {
  await browser.close();
}