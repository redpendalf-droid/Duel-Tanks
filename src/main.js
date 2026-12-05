import '@fontsource/exo-2/400.css';
import '@fontsource/exo-2/500.css';
import '@fontsource/exo-2/600.css';
import '@fontsource/exo-2/700.css';
import '@fontsource/exo-2/800.css';
import './ui/styles/base.css';
import { Game } from './core/Game.js';

const container = document.querySelector('#game');
const uiRoot = document.querySelector('#ui');
const boot = document.querySelector('#boot');

function fail(message) {
  boot.classList.remove('is-hidden');
  boot.innerHTML = `
    <div class="boot-screen__mark">
      <span class="boot-screen__bracket"></span>
      <span class="boot-screen__title">СИСТЕМА НЕДОСТУПНА</span>
      <span class="boot-screen__hint" style="max-width:520px;text-align:center;line-height:1.7">${message}</span>
    </div>`;
}

try {
  const game = new Game({ container, uiRoot });
  window.__game = game;
  window.__TANK_GAME__ = {
    game,
    getState: () => game.debugSnapshot(),
    start: () => game.startBattle(),
    acceptShop: () => game.acceptShop(),
    dealHands: () => game.dealHands(),
    redealHand: () => game.redealHand(),
    selectAmmoSlot: (index) => game.selectAmmoSlot(index),
    restart: () => game.restartBattle(),
    fire: () => game.firePlayer(),
    moveStep: (direction) => game.movePlayer(direction),
    readyToFire: () => game.finishMovePhase(),
    setMode: (modeId) => game.setMode(modeId),
    setWind: (level) => game.setWindLevel(level),
    getWind: () => ({ ...game.wind, level: game.windLevel }),
    selectAmmo: (id) => game.selectAmmo(id),
    setControls: (values = {}) => {
      if (values.elevation !== undefined) game.setControl('elevation', values.elevation);
      if (values.power !== undefined) game.setControl('power', values.power);
      if (values.azimuth !== undefined) game.setControl('azimuth', values.azimuth);
      if (values.ammo) game.selectAmmo(values.ammo);
      game.predictionDirty = true;
      game.updatePrediction(0, true);
      return game.debugSnapshot();
    },
    advance: (seconds, options) => game.advance(seconds, options),
    setTimeScale: (scale) => game.setTimeScale(scale),
    getPrediction: () => game.debugSnapshot().prediction,
    getLastVolley: () => game.debugSnapshot().lastVolley,
  };

  document.fonts?.ready
    .then(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          window.setTimeout(() => boot.classList.add('is-hidden'), 120);
        });
      });
    })
    .catch(() => boot.classList.add('is-hidden'));
} catch (error) {
  console.error(error);
  fail(
    `Не удалось запустить WebGL-сцену. Проверьте поддержку WebGL2 и обновите драйверы видеокарты. Детали: ${error.message}`,
  );
}
