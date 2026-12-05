import { chromium } from 'playwright-core';
import { advanceUntil, openGame, screenshot } from './helpers.mjs';

const flush = (page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const { browser, page } = await openGame(chromium, { viewport: { width: 1600, height: 900 } });
try {
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__game.state === 'player_aim');
  await page.evaluate(() => window.__game.advance(1.5, { render: false }));
  await page.evaluate(() => window.__TANK_GAME__.setControls({ elevation: 52, power: 57, ammo: 'standard' }));
  await page.evaluate(() => window.__TANK_GAME__.fire());
  await advanceUntil(page, (game) => game.lastVolley?.owner?.id === 'player');
  await flush(page);

  const hit = await page.evaluate(() =>
    document.elementsFromPoint(400, 300).map((element) => {
      const style = getComputedStyle(element);
      return {
        tag: element.tagName,
        id: element.id,
        classes: element.className?.baseVal ?? element.className,
        background: style.backgroundImage !== 'none' ? style.backgroundImage : style.backgroundColor,
        opacity: style.opacity,
        zIndex: style.zIndex,
        position: style.position,
        size: [element.clientWidth, element.clientHeight],
      };
    }),
  );
  console.log(JSON.stringify(hit, null, 1));

  await page.evaluate(() => {
    const ui = document.querySelector('.ui-layer');
    ui.style.display = 'none';
  });
  await flush(page);
  await screenshot(page, 'probe-patch-no-ui');

  await page.evaluate(() => {
    document.querySelector('.ui-layer').style.display = '';
    window.__game.world.scene.getObjectByName('Atmosphere').visible = false;
  });
  await flush(page);
  await screenshot(page, 'probe-patch-no-atmosphere');

  await page.evaluate(() => {
    const atmosphere = window.__game.world.scene.getObjectByName('Atmosphere');
    atmosphere.visible = true;
    for (const cloud of atmosphere.children.filter((child) => child.isSprite && child.scale.x < 110)) {
      cloud.visible = false;
    }
  });
  await flush(page);
  await screenshot(page, 'probe-patch-no-clouds');
} finally {
  await browser.close();
}