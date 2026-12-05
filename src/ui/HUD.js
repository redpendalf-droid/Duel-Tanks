import { AMMO_ORDER, getAmmo } from '../gameplay/AmmoCatalog.js';
import { minAimElevation, payloadOf } from '../gameplay/WeaponSpec.js';
import { BALLISTICS, COMBAT, MODES, MODE_ORDER } from '../core/GameConfig.js';
import { formatNumber } from '../core/MathUtils.js';
import './styles/hud.css';
import './styles/overlays.css';

const ICONS = {
  sound: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4Z"/><path class="wave" d="M16 8.5c1.5 1 2.2 2.2 2.2 3.5S17.5 14.5 16 15.5"/><path class="wave" d="M18.2 6.2c2.2 1.5 3.3 3.4 3.3 5.8s-1.1 4.3-3.3 5.8"/></svg>`,
  help: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.2c.2-1.4 1.2-2.2 2.6-2.2 1.5 0 2.5.9 2.5 2.3 0 1-.5 1.6-1.6 2.3-.8.5-1.1 1-1.1 1.8v.5"/><circle class="solid" cx="12" cy="17.2" r="1"/></svg>`,
  restart: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.4"/><path d="M19.6 4.8v4.6h-4.6"/></svg>`,
  chevron: `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4"/></svg>`,
  stepBack: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 6.5 5.5 12 11 17.5"/><path d="M6 12h12.5"/></svg>`,
  stepForward: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 6.5 18.5 12 13 17.5"/><path d="M18 12H5.5"/></svg>`,
  target: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 7 3v6c0 4.3-2.8 7.4-7 9-4.2-1.6-7-4.7-7-9V6l7-3Z"/><path d="m8.8 12 2.1 2.1 4.4-4.4"/></svg>`,
};

function slotLabel(index) {
  return String(index + 1).padStart(2, '0');
}

function ammoCard(ammo, index, inventory) {
  const rounds = inventory?.[ammo.id] ?? ammo.uses;
  const count = rounds === Infinity ? '∞' : rounds;
  return `
    <button class="ammo-card" type="button" data-ammo="${ammo.id}" style="--ammo-accent:${ammo.uiColor}; --ammo-order:${index}" aria-pressed="false">
      <span class="ammo-card__index">${slotLabel(index)}</span>
      <span class="ammo-card__code">${ammo.code}</span>
      <span class="ammo-card__name">${ammo.name}</span>
      <span class="ammo-card__count" data-count>${count}</span>
      <span class="ammo-card__rule"></span>
      <span class="ammo-card__meter"><i style="width:${ammo.stats.damage}%"></i></span>
      <span class="ammo-card__foot"><span>УРОН</span><b>${ammo.stats.damage}</b></span>
    </button>`;
}

/**
 * Plain-language trait of a round, read from the catalog fields themselves:
 * a new weapon documents itself as soon as it declares its behaviour.
 */
function ammoTrait(ammo) {
  if (ammo.delivery === 'self') return 'ПРЫЖОК СВОЕГО ТАНКА';
  if (ammo.bounce?.repeatImpact) return `${ammo.bounce.count + 1} УДАРОВ В ОДНУ ТОЧКУ`;
  if (ammo.bounce?.count) return `${ammo.bounce.count} ОТСКОКА ПО РЕЛЬЕФУ`;
  if (ammo.roll) return ammo.roll.downhill ? 'КАТИТСЯ ПОД УКЛОН' : 'ЕДЕТ ПО РЕЛЬЕФУ';
  if (ammo.terrain?.label) return ammo.terrain.label;
  if (ammo.dig) return 'ВЗРЫВ ПОД ЗЕМЛЁЙ';
  if (ammo.terrain?.mode === 'raise') return 'НАСЫПАЕТ ВАЛ';
  if (ammo.homing) return 'САМОНАВЕДЕНИЕ';
  const stages = payloadOf(ammo, 'submunitions')?.stages;
  if (stages?.length) {
    const total = stages.reduce((sum, stage) => sum + (stage.count ?? 0), 0);
    return `ДЕЛИТСЯ: ${total} СУББОЕПРИПАСА`;
  }
  const hazard = payloadOf(ammo, 'hazard');
  if (hazard) return `ЗОНА ГОРЕНИЯ · ${hazard.turns} ХОДА`;
  if (payloadOf(ammo, 'impulse')) return 'ТОЛКАЕТ СВОЙ ЭКИПАЖ';
  return 'БАЛЛИСТИЧЕСКИЙ СНАРЯД';
}

function arsenalRow(ammo) {
  const rounds = ammo.uses === Infinity ? '∞' : ammo.uses;
  return `
    <div class="help-weapons__row" style="--ammo-accent:${ammo.uiColor}">
      <span class="help-weapons__code">${ammo.code}</span>
      <b class="help-weapons__name">${ammo.name}</b>
      <span class="help-weapons__trait">${ammoTrait(ammo)}</span>
      <span class="help-weapons__rounds">${rounds}</span>
      <span class="help-weapons__damage">${ammo.stats.damage}</span>
    </div>`;
}

function modeRow(mode) {
  return `
    <div class="help-modes__row">
      <b>${mode.short}</b>
      <span>${mode.tagline}</span>
      <em>${mode.training ? mode.rule : mode.volleys === Infinity ? 'ДО УНИЧТОЖЕНИЯ' : `${mode.volleys} ЗАЛПОВ`}</em>
    </div>`;
}

function shopCard(ammo, index, inventory) {
  const rounds = inventory?.[ammo.id] ?? ammo.uses;
  return `
    <article class="shop-card" style="--ammo-accent:${ammo.uiColor}" data-shop-ammo="${ammo.id}">
      <header><span class="shop-card__slot">${slotLabel(index)}</span><span class="shop-card__code">${ammo.code}</span></header>
      <b class="shop-card__name">${ammo.name}</b>
      <p class="shop-card__description">${ammo.description}</p>
      <footer>
        <span class="shop-card__rounds">${rounds === Infinity ? '∞ ЗАРЯДОВ' : `ЗАРЯДОВ · ${rounds}`}</span>
        <span class="shop-card__damage">УРОН ${ammo.stats.damage}</span>
      </footer>
    </article>`;
}

function healthBar(side) {
  return `
    <div class="health-block">
      <div class="health-block__head">
        <span class="health-block__label">${ICONS.shield}<span>БРОНЯ</span></span>
        <span class="health-block__value" data-hp>${COMBAT.maxHealth}</span>
      </div>
      <div class="health-track" role="progressbar" aria-valuemin="0" aria-valuemax="${COMBAT.maxHealth}" aria-valuenow="${COMBAT.maxHealth}" data-health-track>
        <i class="health-track__fill" data-health-fill></i>
        <i class="health-track__glint" data-health-glint></i>
        <span class="health-track__segments"></span>
      </div>
      <div class="health-block__meta"><span data-status>СИСТЕМЫ В НОРМЕ</span><span data-hp-percent>100%</span></div>
    </div>`;
}

function tankCard(side, identity) {
  return `
    <article class="tank-card tank-card--${side}" data-tank-card="${side}" style="--side-accent:${identity.accentCss}">
      <span class="tank-card__corner tank-card__corner--tl"></span>
      <span class="tank-card__corner tank-card__corner--br"></span>
      <header class="tank-card__header">
        <span class="tank-card__role">${side === 'player' ? 'ВАШ ТАНК' : 'ПРОТИВНИК'}</span>
        <span class="tank-card__signal"><i></i><i></i><i></i></span>
      </header>
      <div class="tank-card__identity">
        <span class="tank-card__callsign">${identity.callsign}</span>
        <span class="tank-card__designation">${identity.designation}</span>
      </div>
      ${healthBar(side)}
      <footer class="tank-card__footer">
        <span>${identity.role}</span>
        <span class="tank-card__score" data-score="${side}"><small>ОЧКИ</small><b data-score-value>0</b></span>
        <span class="tank-card__state" data-tank-state>ОЖИДАНИЕ</span>
      </footer>
    </article>`;
}

export class HUD {
  constructor({ root, bus, actions, player, enemy, projectToScreen }) {
    this.root = root;
    this.bus = bus;
    this.actions = actions;
    this.player = player;
    this.enemy = enemy;
    this.projectToScreen = projectToScreen;
    this.bannerTimer = null;
    this.logTimer = null;
    this.startVisible = true;
    this.shopVisible = false;
    this.hand = [];
    this.muted = false;
    this.currentAmmo = 'standard';
    this.phase = 'menu';
    this.build(player.identity, enemy.identity);
    this.bind();
  }

  build(playerIdentity, enemyIdentity) {
    this.root.innerHTML = `
      <div class="hud" id="hud">
        <div class="top-rail">
          <div class="brand">
            <span class="brand__mark">${ICONS.target}</span>
            <span class="brand__text"><b>TACTICAL TANK COMBAT</b><small>2.5D · ARTILLERY DUEL</small></span>
          </div>
          <div class="top-rail__center"><span>СЕКТОР</span><b>07 · АРКТУР</b><i></i><span>ПРОТОКОЛ</span><b id="mode-value">ДУЭЛЬ</b></div>
          <div class="tools">
            <button class="tool-button" type="button" data-action="mute" aria-label="Выключить звук" title="Звук">${ICONS.sound}</button>
            <button class="tool-button" type="button" data-action="help" aria-label="Управление" title="Управление">${ICONS.help}</button>
            <button class="tool-button" type="button" data-action="restart" aria-label="Начать заново" title="Новый бой">${ICONS.restart}</button>
          </div>
        </div>

        <div class="turn-ribbon" id="turn-ribbon" data-side="player">
          <span class="turn-ribbon__edge"></span>
          <div class="turn-ribbon__kicker">ТАКТИЧЕСКИЙ ХОД <b id="turn-number">01</b><i class="turn-ribbon__volley" id="volley-slot" hidden></i></div>
          <div class="turn-ribbon__main"><span class="turn-ribbon__diamond"></span><b id="turn-label">ВАШ ХОД</b></div>
          <div class="turn-ribbon__sub" id="turn-sub">СИСТЕМА ГОТОВА · ВЫБЕРИТЕ ОГОНЬ</div>
          <span class="turn-ribbon__edge turn-ribbon__edge--right"></span>
        </div>

        ${tankCard('player', playerIdentity)}
        ${tankCard('enemy', enemyIdentity)}

        <div class="hazard-strip" id="hazard-strip" role="status" hidden>
          <span class="hazard-strip__label">ГОРЯЩИЕ ЗОНЫ</span>
          <ul class="hazard-strip__list" id="hazard-list"></ul>
        </div>

        <div class="combat-log" id="combat-log" aria-live="polite">
          <div class="combat-log__title"><span>КАНАЛ СВЯЗИ</span><i></i></div>
          <ol class="combat-log__list" id="log-list"></ol>
        </div>

        <section class="command-deck" id="command-deck">
          <span class="command-deck__corner command-deck__corner--tl"></span>
          <span class="command-deck__corner command-deck__corner--br"></span>
          <div class="ammo-panel">
            <div class="panel-heading"><span>БОЕКОМПЛЕКТ</span><small>ВЫБОР СНАРЯДА</small></div>
            <div class="ammo-list" role="group" aria-label="Выбор боеприпаса" id="ammo-list"></div>
            <div class="move-panel" id="move-panel" data-active="false">
              <div class="move-panel__head">
                <span>МАНЕВР</span>
                <small>← / →</small>
              </div>
              <div class="move-panel__row">
                <button class="move-step" type="button" data-move="-1" aria-label="Шаг назад" title="Шаг назад (←)">
                  ${ICONS.stepBack}
                </button>
                <div class="move-panel__gauge">
                  <b id="move-steps">0</b><span id="move-total">/ 0</span>
                </div>
                <button class="move-step" type="button" data-move="1" aria-label="Шаг вперёд" title="Шаг вперёд (→)">
                  ${ICONS.stepForward}
                </button>
              </div>
              <div class="move-panel__pips" id="move-pips" aria-hidden="true"></div>
              <button class="move-ready" type="button" id="move-ready" disabled>К ПРИЦЕЛУ</button>
            </div>
          </div>

          <div class="fire-control">
            <div class="panel-heading fire-control__heading">
              <span>ОГНЕВОЙ РАСЧЁТ</span>
              <small class="solution-state" id="solution-state">РЕШЕНИЕ ГОТОВО</small>
            </div>
            <div class="control-grid">
              <label class="control">
                <span class="control__label"><span>УГОЛ ВОЗВЫШЕНИЯ</span><b id="angle-value">49°</b></span>
                <input type="range" id="elevation" min="${BALLISTICS.minElevation}" max="${BALLISTICS.maxElevation}" step="1" value="${BALLISTICS.initialElevation}" aria-label="Угол возвышения" />
                <span class="control__scale"><i></i><span id="elevation-min-label">08°</span><span>82°</span></span>
              </label>
              <label class="control">
                <span class="control__label"><span>МОЩНОСТЬ ВЫСТРЕЛА</span><b id="power-value">66</b></span>
                <input type="range" id="power" min="${BALLISTICS.minPower}" max="${BALLISTICS.maxPower}" step="1" value="${BALLISTICS.initialPower}" aria-label="Мощность выстрела" />
                <span class="control__scale"><i></i><span>30</span><span>100</span></span>
              </label>
              <label class="control control--azimuth">
                <span class="control__label"><span>АЗИМУТ</span><b id="azimuth-value">+0.0°</b></span>
                <input type="range" id="azimuth" min="${BALLISTICS.minAzimuth}" max="${BALLISTICS.maxAzimuth}" step="${BALLISTICS.azimuthIncrement}" value="${BALLISTICS.initialAzimuth}" aria-label="Азимут" />
                <span class="control__scale control__scale--center"><span>−10°</span><i></i><span>+10°</span></span>
              </label>
            </div>
            <div class="fire-row">
              <div class="fire-hint"><kbd>ПРОБЕЛ</kbd><span>ПОДТВЕРДИТЬ ЗАЛП</span></div>
              <button class="fire-button" type="button" id="fire-button">
                <span class="fire-button__sweep"></span>
                <span class="fire-button__main">FIRE</span>
                <span class="fire-button__sub">ОГОНЬ</span>
                <span class="fire-button__corners"></span>
              </button>
            </div>
          </div>

          <aside class="telemetry">
            <div class="panel-heading"><span>БАЛЛИСТИКА</span><small id="ammo-code">AP-42</small></div>
            <div class="telemetry__grid">
              <div><span>ДАЛЬНОСТЬ</span><b id="impact-distance">—</b></div>
              <div><span>ВРЕМЯ</span><b id="flight-time">—</b></div>
              <div><span>ОЖИД. УРОН</span><b id="expected-damage">—</b></div>
            </div>
            <p class="telemetry__note" id="solution-note">Дуга прогноза рассчитана тем же интегратором, что и полёт снаряда.</p>
            <p id="tracer-hint" class="telemetry__tracer" role="status" hidden></p>
            <div class="telemetry__ammo">
              <span id="ammo-name">${getAmmo('standard').name}</span>
              <p id="ammo-description">${getAmmo('standard').description}</p>
            </div>
            <div class="telemetry__status"><i></i><span id="prediction-status">ПРОГНОЗ АКТИВЕН</span></div>
          </aside>
        </section>

        <div class="target-marker" id="target-marker" aria-hidden="true">
          <span class="target-marker__corner target-marker__corner--tl"></span>
          <span class="target-marker__corner target-marker__corner--tr"></span>
          <span class="target-marker__corner target-marker__corner--bl"></span>
          <span class="target-marker__corner target-marker__corner--br"></span>
          <span class="target-marker__label">ЦЕЛЬ · ЦЕРБЕР</span>
          <span class="target-marker__range" id="target-range">095 М</span>
        </div>

        <div class="banner" id="banner" aria-live="polite">
          <span class="banner__kicker" id="banner-kicker">СИСТЕМА</span>
          <strong class="banner__title" id="banner-title">ВАШ ХОД</strong>
          <span class="banner__sub" id="banner-sub">ВЫБЕРИТЕ ПАРАМЕТРЫ ЗАЛПА</span>
        </div>

        <div class="screen-flash" id="screen-flash" aria-hidden="true"></div>
        <div class="damage-layer" id="damage-layer" aria-hidden="true"></div>
        <div class="phase-fade" id="phase-fade" aria-hidden="true"><span>СЛЕДУЮЩИЙ ХОД</span></div>
      </div>

      <section class="start-screen" id="start-screen">
        <div class="start-screen__veil"></div>
        <div class="start-screen__grid">
          <div class="start-screen__panel">
            <div class="start-screen__eyebrow"><span>07</span> АРТИЛЛЕРИЙСКИЙ ПРОТОКОЛ <i></i> 2.5D</div>
            <h1 class="start-screen__title">ТАНКОВАЯ<br /><em>ДУЭЛЬ</em></h1>
            <p class="start-screen__lead">Два экипажа. Один сектор. Точный расчёт траектории решает исход боя.</p>
            <p class="start-screen__copy">Управляйте углом, мощностью и азимутом орудия. Учитывайте рельеф и выбирайте боеприпас: бронебойный, фугасный или кассетный. Каждое попадание меняет ландшафт.</p>
            <div class="mode-switch" role="group" aria-label="Режим боя">
              <span class="mode-switch__label">ПРОТОКОЛ БОЯ</span>
              <div class="mode-switch__row">
                ${MODE_ORDER.map((modeId) => {
                  const mode = MODES[modeId];
                  return `<button class="mode-option" type="button" data-mode="${modeId}" aria-pressed="false">
                  <b>${mode.title}</b><small>${mode.tagline}</small>
                </button>`;
                }).join('')}
              </div>
            </div>
            <div class="start-screen__actions">
              <button class="start-button" type="button" id="start-button">
                <span class="start-button__icon">${ICONS.target}</span>
                <span><b>НАЧАТЬ БОЙ</b><small>ВОЙТИ В СЕКТОР</small></span>
                <span class="start-button__key">ENTER</span>
              </button>
              <button class="ghost-button" type="button" data-action="help">УПРАВЛЕНИЕ</button>
            </div>
            <div class="start-screen__specs">
              <div><span>РЕЖИМ</span><b id="mode-spec">БРОНЯ РЕШАЕТ</b></div>
              <div><span>ПРОТИВНИК</span><b id="mode-opponent">ТАКТИЧЕСКИЙ ИИ</b></div>
              <div><span>СНАРЯДОВ</span><b id="mode-ammo">∞ / 3 / 2</b></div>
            </div>
          </div>

          <aside class="start-brief">
            <div class="start-brief__head"><span>БОЕВОЙ ПРИКАЗ</span><b>// 01</b></div>
            <div class="start-brief__tank start-brief__tank--player">
              <span class="start-brief__tag">ВАШ ЭКИПАЖ</span>
              <strong>${playerIdentity.callsign}</strong>
              <small>${playerIdentity.designation}</small>
              <span class="start-brief__line"></span>
              <em data-start-armour>${COMBAT.maxHealth} ЕД. БРОНИ</em>
            </div>
            <div class="start-brief__versus"><span></span><b>VS</b><span></span></div>
            <div class="start-brief__tank start-brief__tank--enemy">
              <span class="start-brief__tag">НЕИЗВЕСТНЫЙ ЭКИПАЖ</span>
              <strong>${enemyIdentity.callsign}</strong>
              <small>${enemyIdentity.designation}</small>
              <span class="start-brief__line"></span>
              <em data-start-armour>${COMBAT.maxHealth} ЕД. БРОНИ</em>
            </div>
            <div class="start-brief__intel">
              <span>РАЗВЕДДАННЫЕ</span>
              <p>Противник ведёт огонь с дальней дистанции. Укрытий нет. Центральный хребет блокирует низкие траектории.</p>
            </div>
          </aside>
        </div>

        <div class="start-schematic" aria-hidden="true">
          <svg viewBox="0 0 560 300" fill="none">
            <g stroke="currentColor" stroke-width="1.2">
              <path d="M58 221h420M84 236l30-15h338l32 15" opacity=".5"/>
              <path d="M92 212h338l24 20H72l20-20Z" opacity=".8"/>
              <path d="M130 212v-42h210v42" opacity=".8"/>
              <path d="m158 170 30-30h174l20 30" opacity=".8"/>
              <path d="M198 143h152l-9-36H214l-16 36Z" opacity=".9"/>
              <path d="M330 118h145v10H330z" opacity=".9"/>
              <path d="M470 112h28v18h-28z" opacity=".8"/>
              <circle cx="142" cy="222" r="14"/><circle cx="190" cy="222" r="14"/><circle cx="238" cy="222" r="14"/>
              <circle cx="352" cy="222" r="14"/><circle cx="404" cy="222" r="14"/>
              <path d="M112 198h60M126 186h30M160 155h18M196 126h22" opacity=".35"/>
              <path d="M76 272h402M76 266v12M478 266v12" opacity=".35"/>
            </g>
            <g fill="currentColor" opacity=".7" font-family="monospace" font-size="9" letter-spacing="2">
              <text x="76" y="290">T-14 / 152 MM</text>
              <text x="400" y="290">SEC-07</text>
            </g>
            <g stroke="currentColor" fill="none" opacity=".35">
              <circle cx="476" cy="92" r="34"/><circle cx="476" cy="92" r="21"/>
              <path d="M476 46v18M476 120v18M430 92h18M504 92h18"/>
            </g>
          </svg>
        </div>

        <div class="start-screen__ticker"><span>СИСТЕМА: ОНЛАЙН</span><span>ВЕТЕР: 0.0 М/С</span><span>ВИДИМОСТЬ: 4.2 КМ</span><span>ПРОТОТИП · СБОРКА 1.0</span></div>
      </section>

      <section class="result-screen" id="result-screen" aria-hidden="true">
        <div class="result-screen__backdrop"></div>
        <div class="result-screen__panel">
          <span class="result-screen__eyebrow" id="result-eyebrow">ОПЕРАЦИЯ ЗАВЕРШЕНА</span>
          <h2 class="result-screen__title" id="result-title">ПОБЕДА</h2>
          <p class="result-screen__sub" id="result-sub">Противник уничтожен. Сектор под контролем.</p>
          <div class="result-screen__scoreline" id="result-scoreline" hidden></div>
          <div class="result-screen__stats" id="result-stats"></div>
          <div class="result-screen__actions">
            <button class="start-button" type="button" id="result-restart">
              <span class="start-button__icon">${ICONS.restart}</span>
              <span><b>НОВЫЙ БОЙ</b><small>ПЕРЕЗАПУСТИТЬ ДУЭЛЬ</small></span>
            </button>
            <button class="ghost-button" type="button" id="result-dismiss">ОСМОТРЕТЬ ПОЛЕ</button>
          </div>
        </div>
      </section>

      <section class="shop-screen" id="shop-screen" aria-hidden="true">
        <div class="shop-screen__backdrop"></div>
        <div class="shop-screen__panel">
          <span class="shop-screen__eyebrow">АРСЕНАЛ · РАЗДАЧА ОРУЖИЯ</span>
          <h2 class="shop-screen__title">ВАША РУКА</h2>
          <p class="shop-screen__sub" id="shop-sub">Четыре оружия на один бой. Конечные заряды тратятся, и опустевшую руку арсенал заменяет новой.</p>
          <div class="shop-screen__hands">
            <div class="shop-hand shop-hand--player">
              <div class="shop-hand__head"><span id="shop-player-title">ВАШ ЭКИПАЖ</span><b id="shop-player-seed">СИД 0000</b></div>
              <div class="shop-hand__list" id="shop-player-list"></div>
            </div>
            <div class="shop-hand shop-hand--enemy">
              <div class="shop-hand__head"><span id="shop-enemy-title">ЭКИПАЖ ЦЕРБЕРА</span><b>РАЗВЕДКА</b></div>
              <div class="shop-hand__list" id="shop-enemy-list"></div>
            </div>
          </div>
          <div class="shop-screen__actions">
            <button class="start-button" type="button" id="shop-accept">
              <span class="start-button__icon">${ICONS.shield}</span>
              <span><b>ПРИНЯТЬ РУКУ</b><small>И НАЧАТЬ БОЙ</small></span>
              <span class="start-button__key">ENTER</span>
            </button>
          </div>
        </div>
      </section>

      <section class="help-modal" id="help-modal" aria-hidden="true">
        <div class="help-modal__backdrop" data-close-help></div>
        <div class="help-modal__panel">
          <header><span>ПОЛЕВОЕ РУКОВОДСТВО</span><button type="button" data-close-help aria-label="Закрыть">×</button></header>
          <h2>УПРАВЛЕНИЕ ОРУДИЕМ</h2>
          <div class="help-grid">
            <div><kbd>W</kbd><kbd>S</kbd><span>Угол возвышения</span></div>
            <div><kbd>Q</kbd><kbd>E</kbd><span>Мощность выстрела</span></div>
            <div><kbd>A</kbd><kbd>D</kbd><span>Азимут / горизонт</span></div>
            <div><kbd>1</kbd>…<kbd>4</kbd><span>Слот руки оружия</span></div>
            <div><kbd>←</kbd><kbd>→</kbd><span>Манёвр: шаг назад / вперёд</span></div>
            <div><kbd>ПРОБЕЛ</kbd><span>К прицелу, затем залп</span></div>
            <div><kbd>ESC</kbd><span>Закрыть окно</span></div>
          </div>
          <h3 class="help-section">РЕЖИМЫ БОЯ</h3>
          <div class="help-modes">${MODE_ORDER.map((id) => modeRow(MODES[id])).join('')}</div>
          <h3 class="help-section">АРСЕНАЛ</h3>
          <div class="help-weapons">
            <div class="help-weapons__head"><span>КОД</span><span>ОРУЖИЕ</span><span>ОСОБЕННОСТЬ</span><span>ЗАРЯД</span><span>УРОН</span></div>
            ${AMMO_ORDER.map((id) => arsenalRow(getAmmo(id))).join('')}
          </div>
          <div class="help-notes">
            <p><b>БАЛЛИСТИКА.</b> Снаряд летит по физической дуге. Чем выше мощность, тем дальше залп. Высокие углы позволяют перебросить снаряд через хребет.</p>
            <p><b>БОЕПРИПАСЫ.</b> Перед боем арсенал выдаёт руку из четырёх оружий: обычный снаряд бесконечен, остальное конечно. Тяжёлый фугас даёт большую воронку, кассетный раскрывается в апогее.</p>
            <p><b>РЕЛЬЕФ.</b> Воронки меняют ландшафт и влияют на последующие выстрелы. Наведите курсор на дугу прогноза, чтобы оценить решение.</p>
            <p><b>ОСОБЫЕ СНАРЯДЫ.</b> Рикошет отскакивает от склонов трижды, каток катится по грунту, крот вгрызается в землю и взрывается под поверхностью, вал насыпает укрытие, охотник доворачивает на цель, шрапнель раскрывается дважды, напалм оставляет горящую зону на несколько ходов, прыжок толкает свой экипаж по направлению выстрела.</p>
            <p><b>ЗОНЫ.</b> Огонь напалма горит несколько ходов и обжигает любой танк в радиусе в начале его хода; список активных зон — в индикаторе «ГОРЯЩИЕ ЗОНЫ». Насыпанный вал работает как укрытие: он гасит настильные выстрелы, но его можно срыть воронкой.</p>
            <p><b>МАНЁВР.</b> Ход начинается с манёвра: у экипажа есть несколько шагов, чтобы сменить позицию. Крутой подъём, обрыв или воронка шаг отменяют, а стрельба открывается только после остановки — сначала «К ПРИЦЕЛУ», затем залп.</p>
          </div>
          <footer><span>СОВЕТ: ПРЯМОЕ ПОПАДАНИЕ НАНОСИТ ПОВЫШЕННЫЙ УРОН</span><button type="button" class="ghost-button" data-close-help>ПОНЯТНО</button></footer>
        </div>
      </section>
    `;

    this.hud = this.q('#hud');
    this.startScreen = this.q('#start-screen');
    this.resultScreen = this.q('#result-screen');
    this.shopScreen = this.q('#shop-screen');
    this.helpModal = this.q('#help-modal');
    this.turnRibbon = this.q('#turn-ribbon');
    this.banner = this.q('#banner');
    this.logList = this.q('#log-list');
    this.hazardStrip = this.q('#hazard-strip');
    this.hazardList = this.q('#hazard-list');
    this.damageLayer = this.q('#damage-layer');
    this.targetMarker = this.q('#target-marker');
    this.cards = {
      player: this.q('[data-tank-card="player"]'),
      enemy: this.q('[data-tank-card="enemy"]'),
    };
    this.inputs = {
      elevation: this.q('#elevation'),
      power: this.q('#power'),
      azimuth: this.q('#azimuth'),
    };
    this.outputs = {
      elevation: this.q('#angle-value'),
      power: this.q('#power-value'),
      azimuth: this.q('#azimuth-value'),
    };
  }

  q(selector, scope = this.root) {
    return scope.querySelector(selector);
  }

  bind() {
    this.q('#start-button').addEventListener('click', () => this.actions.start());
    this.q('#shop-accept').addEventListener('click', () => this.acceptShop());
    this.q('#fire-button').addEventListener('click', () => this.actions.fire());
    this.q('#result-restart').addEventListener('click', () => this.actions.restart());
    this.q('#result-dismiss').addEventListener('click', () => this.hideResult(true));
    this.q('[data-action="restart"]').addEventListener('click', () => this.actions.restart());
    this.q('[data-action="mute"]').addEventListener('click', () => {
      this.muted = !this.muted;
      this.setMuted(this.muted);
      this.actions.toggleMute(this.muted);
    });
    this.root.querySelectorAll('[data-action="help"]').forEach((button) => {
      button.addEventListener('click', () => this.openHelp());
    });
    this.root.querySelectorAll('[data-close-help]').forEach((button) => {
      button.addEventListener('click', () => this.closeHelp());
    });

    this.bindAmmoCards();

    this.root.querySelectorAll('[data-move]').forEach((button) => {
      button.addEventListener('click', () => {
        if (button.disabled) return;
        this.actions.moveStep(Number(button.dataset.move));
      });
    });
    this.q('#move-ready').addEventListener('click', () => {
      if (this.q('#move-ready').disabled) return;
      this.actions.readyToFire();
    });

    this.root.querySelectorAll('[data-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        // Drop focus: a focused button would swallow the next Space/FIRE key.
        button.blur();
        this.actions.setMode(button.dataset.mode);
      });
    });

    for (const [key, input] of Object.entries(this.inputs)) {
      input.addEventListener('input', () => {
        const value = Number(input.value);
        this.actions.setControl(key, value);
        this.updateRangeFill(input);
      });
    }

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.helpModal.classList.contains('is-visible')) {
        this.closeHelp();
        return;
      }
      // The shop swallows Esc and Enter: the hand has to be accepted, or the
      // battle would sit behind an invisible overlay forever.
      if ((event.key === 'Escape' || event.key === 'Enter') && this.shopVisible) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.acceptShop();
        return;
      }
      // Enter belongs to the start button while the menu is up; any other
      // focused button (e.g. a mode card) handles its own activation.
      const focused = event.target;
      const ownsEnter =
        focused instanceof HTMLElement &&
        Boolean(focused.closest('button')) &&
        focused.id !== 'start-button';
      if (
        event.key === 'Enter' &&
        this.startVisible &&
        !ownsEnter &&
        !this.helpModal.classList.contains('is-visible')
      ) {
        event.preventDefault();
        // Stop the player controller from interpreting the same keydown as a
        // FIRE command after the battle transitions to player_aim.
        event.stopImmediatePropagation();
        this.actions.start();
      }
    });

    this.bus.on('tank:damaged', (payload) => this.onTankDamaged(payload));
    this.bus.on('tank:destroyed', (payload) => this.onTankDestroyed(payload));
  }

  setMuted(muted) {
    this.muted = muted;
    const button = this.q('[data-action="mute"]');
    button.classList.toggle('is-muted', muted);
    button.setAttribute('aria-label', muted ? 'Включить звук' : 'Выключить звук');
  }

  openHelp() {
    this.helpModal.classList.add('is-visible');
    this.helpModal.setAttribute('aria-hidden', 'false');
  }

  closeHelp() {
    this.helpModal.classList.remove('is-visible');
    this.helpModal.setAttribute('aria-hidden', 'true');
  }

  hideStart() {
    if (!this.startVisible) return;
    this.startVisible = false;
    this.startScreen.classList.add('is-leaving');
    this.hud.classList.add('is-active');
    window.setTimeout(() => this.startScreen.classList.add('is-hidden'), 700);
  }

  showStart() {
    this.startVisible = true;
    this.startScreen.classList.remove('is-hidden');
    this.startScreen.classList.remove('is-leaving');
    this.hud.classList.remove('is-active');
  }

  setTurn(turn, side) {
    this.q('#turn-number').textContent = String(turn).padStart(2, '0');
    this.turnRibbon.dataset.side = side;
  }

  /** (Re)binds the ammunition cards: the list is rebuilt for every hand. */
  bindAmmoCards() {
    this.root.querySelectorAll('[data-ammo]').forEach((button) => {
      button.addEventListener('click', () => {
        if (button.disabled) return;
        this.actions.selectAmmo(button.dataset.ammo);
      });
    });
  }

  /**
   * Rebuilds the command deck from the dealt hand: slot count, codes, damage
   * meters and counters all follow the loadout instead of a fixed arsenal.
   */
  setHand(ids = [], inventory = {}) {
    this.hand = [...ids];
    this.q('#ammo-list').innerHTML = this.hand
      .map((id, index) => ammoCard(getAmmo(id), index, inventory))
      .join('');
    this.bindAmmoCards();
    if (this.currentAmmo) this.setAmmo(inventory, this.currentAmmo);
  }

  /** Weapon Shop: both hands, the protocol in play and the seed of the deal. */
  showShop({ seed = 0, player = null, enemy = null, mode = null } = {}) {
    const fill = (hand, titleId, listId) => {
      if (!hand) return;
      this.q(titleId).textContent = hand.title;
      this.q(listId).innerHTML = hand.ids
        .map((id, index) => shopCard(getAmmo(id), index, hand.inventory))
        .join('');
    };
    fill(player, '#shop-player-title', '#shop-player-list');
    fill(enemy, '#shop-enemy-title', '#shop-enemy-list');
    this.q('#shop-player-seed').textContent = `СИД ${String(seed).padStart(4, '0')}`;
    const spec = mode?.title ? `${mode.title} · ${mode.tagline}. ` : '';
    this.q('#shop-sub').textContent =
      `${spec}Четыре оружия на бой: конечные заряды тратятся, и опустевшую руку арсенал заменяет новой.`;
    this.shopVisible = true;
    this.shopScreen.classList.add('is-visible');
    this.shopScreen.setAttribute('aria-hidden', 'false');
    this.q('#shop-accept').focus();
  }

  hideShop() {
    this.shopVisible = false;
    this.shopScreen.classList.remove('is-visible');
    this.shopScreen.setAttribute('aria-hidden', 'true');
  }

  /** Accepting the hand is the only way out of the shop. */
  acceptShop() {
    this.hideShop();
    this.actions.acceptShop();
  }

  /**
   * Arms the HUD with a victory model: the protocol label, the start-screen
   * selector, the score slots and the volley counter all read from one call.
   */
  setMode({ id, title, short, rule, volleys, volleyIndex = 0, scores = {}, scored = false, training = false } = {}) {
    this.mode = id;
    this.scored = scored;
    this.training = training;
    this.q('#mode-value').textContent = short ?? title ?? '';
    this.q('#mode-spec').textContent = rule ?? '';
    this.q('#mode-opponent').textContent = training ? 'МИШЕНЬ' : 'ТАКТИЧЕСКИЙ ИИ';
    this.q('#mode-ammo').textContent = training ? 'ВСЕ · ∞' : '∞ / 3 / 2';
    this.root.querySelectorAll('[data-mode]').forEach((button) => {
      const active = button.dataset.mode === id;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    this.hud.classList.toggle('is-scored', scored);
    this.hud.classList.toggle('is-training', training);
    this.q('.tank-card--enemy .tank-card__role').textContent = training ? 'МИШЕНЬ' : 'ПРОТИВНИК';
    this.root.querySelectorAll('[data-start-armour]').forEach((node) => {
      node.hidden = scored || training;
    });
    this.setVolley(volleyIndex, { limit: volleys });
    this.setScores(scores);
  }

  /** "ЗАЛП 03 / 10" in the turn ribbon; a duel has no volley counter. */
  setVolley(volleyIndex = 0, { limit = Infinity } = {}) {
    const slot = this.q('#volley-slot');
    if (!Number.isFinite(limit)) {
      slot.hidden = true;
      slot.textContent = '';
      return;
    }
    const played = Math.min(Math.max(0, volleyIndex), limit);
    slot.hidden = false;
    slot.textContent = ` · ЗАЛП ${String(Math.min(played + 1, limit)).padStart(2, '0')} / ${limit}`;
  }

  setScores({ player = 0, enemy = 0 } = {}) {
    for (const [side, value] of Object.entries({ player, enemy })) {
      const slot = this.q(`[data-score="${side}"]`);
      const node = slot?.querySelector('[data-score-value]');
      if (node) node.textContent = formatNumber(value);
    }
  }

  /** Floating "+36 ОЧКИ" popup, only where points actually decide the match. */
  showScoreAward({ point, points, own = true } = {}) {
    if (!points || !this.scored) return;
    this.spawnDamageNumber(point, points, {
      score: true,
      enemy: !own,
      label: points < 0 ? 'САМОУРОН' : 'ОЧКИ',
    });
  }

  setPhase(phase, { side = 'player', title, sub, busy = true } = {}) {
    this.phase = phase;
    this.turnRibbon.dataset.side = side;
    const labels = {
      player_move: ['ВАШ ХОД', 'МАНЕВР · РАСХОДУЙТЕ ШАГИ'],
      player_aim: ['ВАШ ХОД', 'РЕШЕНИЕ ГОТОВО · ВЫБЕРИТЕ ОГОНЬ'],
      player_firing: ['СНАРЯД В ПОЛЁТЕ', 'СОПРОВОЖДЕНИЕ · НАБЛЮДЕНИЕ'],
      enemy_thinking: ['ХОД ПРОТИВНИКА', 'ЦЕЛЬ ЗАХВАЧЕНА · РАСЧЁТ ТРАЕКТОРИИ'],
      enemy_aiming: ['ХОД ПРОТИВНИКА', 'ОРУДИЕ НАВОДИТСЯ · УКРЫТИЕ'],
      enemy_firing: ['ОГОНЬ ПРОТИВНИКА', 'ВХОДЯЩИЙ СНАРЯД · ОПАСНОСТЬ'],
      resolving: ['ОЦЕНКА УЩЕРБА', 'СКАНИРОВАНИЕ СЕКТОРА'],
      game_over: ['ДУЭЛЬ ЗАВЕРШЕНА', 'ПРОТОКОЛ БОЯ ЗАКРЫТ'],
      menu: ['ОЖИДАНИЕ', 'СИСТЕМА ГОТОВА'],
    };
    const [defaultTitle, defaultSub] = labels[phase] ?? labels.menu;
    this.q('#turn-label').textContent = title ?? defaultTitle;
    this.q('#turn-sub').textContent = sub ?? defaultSub;

    this.cards.player.classList.toggle('is-active', side === 'player' && phase !== 'game_over');
    this.cards.enemy.classList.toggle('is-active', side === 'enemy' && phase !== 'game_over');
    this.cards.player.classList.toggle('is-dimmed', side !== 'player' && phase !== 'game_over');
    this.cards.enemy.classList.toggle('is-dimmed', side !== 'enemy' && phase !== 'game_over');
    this.q('[data-tank-state]', this.cards.player).textContent =
      side === 'player' && !busy ? 'ГОТОВ' : side === 'player' ? 'АКТИВЕН' : 'ОЖИДАНИЕ';
    this.q('[data-tank-state]', this.cards.enemy).textContent =
      side === 'enemy' ? 'АКТИВЕН' : 'ОЖИДАНИЕ';
    // Aiming stays live while manoeuvring so the dotted arc tracks the hull,
    // but firing is reserved for the gunnery phase.
    const canAim = phase === 'player_aim' || phase === 'player_move';
    const canFire = phase === 'player_aim';
    this.hud.dataset.phase = phase;
    this.setControlsEnabled(canAim);
    this.q('#fire-button').disabled = !canFire;
    this.q('#command-deck').classList.toggle('is-locked', !canAim);
    this.q('#move-panel').classList.toggle('is-active', phase === 'player_move');
    this.q('#solution-state').textContent =
      phase === 'player_aim'
        ? 'РЕШЕНИЕ ГОТОВО'
        : phase === 'player_move'
          ? 'МАНЕВР'
          : phase === 'player_firing'
            ? 'СНАРЯД В ПОЛЁТЕ'
            : 'ЗАБЛОКИРОВАНО';
    this.q('#solution-state').classList.toggle('is-alert', phase === 'enemy_firing' || phase === 'enemy_aiming');
  }

  setControlsEnabled(enabled) {
    for (const input of Object.values(this.inputs)) input.disabled = !enabled;
    this.root.querySelectorAll('[data-ammo]').forEach((button) => {
      button.disabled = !enabled || button.dataset.count === '0' || button.dataset.depleted === 'true';
    });
  }

  setAmmo(inventory, selectedId) {
    this.currentAmmo = selectedId;
    this.root.querySelectorAll('[data-ammo]').forEach((button) => {
      const id = button.dataset.ammo;
      const count = inventory[id] ?? 0;
      const countNode = button.querySelector('[data-count]');
      countNode.textContent = count === Infinity ? '∞' : String(count);
      button.dataset.count = count === Infinity ? '∞' : String(count);
      button.dataset.depleted = String(count <= 0);
      const selected = id === selectedId;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
      const phase = this.hud.dataset.phase;
      button.disabled = (phase !== 'player_aim' && phase !== 'player_move') || count <= 0;
    });
    const ammo = getAmmo(selectedId);
    const minimum = minAimElevation(ammo);
    this.inputs.elevation.min = minimum;
    this.q('#elevation-min-label').textContent = `${String(minimum).padStart(2, '0')}°`;
    this.updateRangeFill(this.inputs.elevation);
    this.q('#ammo-code').textContent = ammo.code;
    this.q('#ammo-name').textContent = ammo.name;
    this.q('#ammo-description').textContent = ammo.description;
    this.root.style.setProperty('--ammo-accent', ammo.uiColor);
    this.q('#expected-damage').style.color = ammo.uiColor;
  }

  /**
   * Reflects the manoeuvre phase: remaining steps, whether a step is legal and
   * whether the hull is currently animating one.
   */
  setMoveState({
    active = false,
    isMoving = false,
    stepsLeft = 0,
    stepsTotal = 0,
    canStepBackward = false,
    canStepForward = false,
  } = {}) {
    const panel = this.q('#move-panel');
    panel.dataset.active = String(active);
    panel.classList.toggle('is-moving', isMoving);
    const unlimited = stepsTotal === Infinity;
    this.q('#move-steps').textContent = unlimited ? '∞' : String(Math.max(0, stepsLeft));
    this.q('#move-total').textContent = unlimited ? '' : `/ ${stepsTotal}`;

    const blocked = !active || isMoving;
    this.q('[data-move="-1"]').disabled = blocked || !canStepBackward;
    this.q('[data-move="1"]').disabled = blocked || !canStepForward;
    this.q('#move-ready').disabled = !active;

    const pips = this.q('#move-pips');
    const pipCount = unlimited ? 0 : stepsTotal;
    if (pips.childElementCount !== pipCount) {
      pips.innerHTML = Array.from({ length: pipCount }, () => '<i></i>').join('');
    }
    // Pips drain from the left: what is still lit is what is still walkable.
    const spent = unlimited ? 0 : Math.max(0, stepsTotal - stepsLeft);
    [...pips.children].forEach((pip, index) => {
      pip.classList.toggle('is-spent', index < spent);
    });
  }

  setControlValues({ elevation, power, azimuth }) {
    this.inputs.elevation.value = elevation;
    this.inputs.power.value = power;
    this.inputs.azimuth.value = azimuth;
    this.outputs.elevation.textContent = `${Math.round(elevation)}°`;
    this.outputs.power.textContent = String(Math.round(power));
    this.outputs.azimuth.textContent = `${azimuth >= 0 ? '+' : ''}${Number(azimuth).toFixed(1)}°`;
    for (const input of Object.values(this.inputs)) this.updateRangeFill(input);
  }

  updateRangeFill(input) {
    const min = Number(input.min);
    const max = Number(input.max);
    const value = Number(input.value);
    const fill = ((value - min) / (max - min)) * 100;
    input.style.setProperty('--fill', `${fill}%`);
    if (input.id === 'azimuth') {
      const zero = ((0 - min) / (max - min)) * 100;
      input.style.setProperty('--zero', `${zero}%`);
    }
  }

  setFireAction(tank, phase) {
    const button = this.q('#fire-button');
    button.disabled = phase !== 'player_aim' || (!tank.buried && tank.canFire === false);
    button.querySelector('.fire-button__main').textContent = tank.buried ? 'DIG' : 'FIRE';
    button.querySelector('.fire-button__sub').textContent = tank.buried ? 'РАСКОПАТЬСЯ' : 'ОГОНЬ';
  }

  syncTank(tank, side) {
    const card = this.cards[side];
    if (!card) return;
    const ratio = tank.getHealthRatio();
    const hp = Math.max(0, Math.round(tank.health));
    const fill = card.querySelector('[data-health-fill]');
    fill.style.width = `${ratio * 100}%`;
    fill.classList.toggle('is-low', ratio <= 0.28);
    fill.classList.toggle('is-mid', ratio > 0.28 && ratio <= 0.55);
    card.querySelector('[data-hp]').textContent = String(hp);
    card.querySelector('[data-hp-percent]').textContent = `${Math.round(ratio * 100)}%`;
    const track = card.querySelector('[data-health-track]');
    track.setAttribute('aria-valuenow', String(hp));
    const status = card.querySelector('[data-status]');
    status.textContent = !tank.alive
      ? 'БРОНЯ ПРОБИТА'
      : ratio > 0.72
        ? 'СИСТЕМЫ В НОРМЕ'
        : ratio > 0.4
          ? 'ПОВРЕЖДЕНИЯ КОРПУСА'
          : 'КРИТИЧЕСКИЙ УРОН';
    status.classList.toggle('is-critical', ratio <= 0.4 || !tank.alive);
    card.classList.toggle('is-destroyed', !tank.alive);
    const terrainStatus = tank.buried ? 'ЗАСЫПАН' : tank.inTunnel ? 'В НОРЕ' : null;
    const activeStatus = card.classList.contains('is-active') ? 'АКТИВЕН' : 'ОЖИДАНИЕ';
    card.querySelector('[data-tank-state]').textContent = tank.alive ? terrainStatus ?? activeStatus : 'УНИЧТОЖЕН';
  }

  setPrediction(prediction, { ammo, expectedDamage = 0, targetHit = false, dud = false, from = null } = {}) {
    const status = this.q('#prediction-status');
    const solutionState = this.q('#solution-state');
    if (!prediction) {
      this.q('#impact-distance').textContent = '—';
      this.q('#flight-time').textContent = '—';
      this.q('#expected-damage').textContent = '—';
      status.textContent = 'НЕТ РЕШЕНИЯ';
      status.classList.remove('is-hit');
      this.q('#solution-note').textContent = 'Не удалось рассчитать траекторию.';
      solutionState.textContent = 'НЕТ РЕШЕНИЯ';
      solutionState.classList.remove('is-hit');
      return;
    }
    const impact = prediction.impacts?.[0] ?? null;
    if (!impact) {
      this.q('#impact-distance').textContent = 'ВНЕ ЗОНЫ';
      this.q('#flight-time').textContent = `${prediction.duration.toFixed(1)} с`;
      this.q('#expected-damage').textContent = '0';
      status.textContent = 'ЦЕЛЬ НЕ ДОСТИГНУТА';
      status.classList.remove('is-hit');
      this.q('#solution-note').textContent = 'Снаряд покидает сектор. Уменьшите мощность или измените угол.';
      solutionState.textContent = 'ВНЕ ЗОНЫ';
      solutionState.classList.remove('is-hit');
      return;
    }
    const dx = impact.point.x - (from?.x ?? 0);
    const dz = impact.point.z - (from?.z ?? 0);
    const distance = Math.round(Math.hypot(dx, dz));
    this.q('#impact-distance').textContent = `${String(distance).padStart(3, '0')} М`;
    this.q('#flight-time').textContent = `${prediction.duration.toFixed(1)} с`;
    this.q('#expected-damage').textContent = expectedDamage > 0 ? `${this.scored ? '' : '−'}${expectedDamage}` : '0';

    const predictsTank =
      !dud &&
      (targetHit || (impact.type === 'tank' && impact.tankId === this.enemy.id));
    if (impact.type === 'landing') {
      status.textContent = impact.blocked ? 'ПРЫЖОК БЛОКИРОВАН' : 'ТОЧКА ПРИЗЕМЛЕНИЯ';
      status.classList.remove('is-hit');
      solutionState.textContent = impact.blocked ? 'ПОМЕХА' : 'ПРЫЖОК ГОТОВ';
      solutionState.classList.remove('is-hit');
      this.q('#solution-note').textContent = impact.blocked
        ? 'Препятствие прерывает прыжок. Измените угол или мощность.'
        : 'Дуга показывает путь своего танка и точку приземления.';
    } else if (impact.trace) {
      status.textContent = 'ТРАССА СНАРЯДА';
      status.classList.remove('is-hit');
      solutionState.textContent = 'ТРАССА ГОТОВА';
      solutionState.classList.remove('is-hit');
      this.q('#solution-note').textContent = 'Пять трассеров проверяют угол без урона и дают поправку на следующий ход.';
    } else if (impact.beam) {
      status.textContent = predictsTank ? 'ЛУЧ ПОПАДАЕТ' : 'ЛУЧ ПЕРЕКРЫТ';
      status.classList.toggle('is-hit', predictsTank);
      solutionState.textContent = predictsTank ? 'ЦЕЛЬ ВИДНА' : 'ПОМЕХА';
      solutionState.classList.toggle('is-hit', predictsTank);
      this.q('#solution-note').textContent = predictsTank
        ? 'Луч попадает в корпус и наносит фиксированный урон.'
        : 'Препятствие перекрывает луч. Измените угол или позицию.';
    } else if (dud) {
      status.textContent = 'КАССЕТА НЕ РАСКРЫТА';
      status.classList.remove('is-hit');
      solutionState.textContent = 'ПРЕЖДЕВРЕМЕННЫЙ КОНТАКТ';
      solutionState.classList.remove('is-hit');
      this.q('#solution-note').textContent =
        'Снаряд задел рельеф до апогея и не раскрылся. Поднимите угол или добавьте мощность.';
    } else {
      status.textContent = predictsTank
        ? 'ПРЯМОЕ ПОПАДАНИЕ'
        : expectedDamage > 0
          ? 'УРОН ПО ПЛОЩАДИ'
          : 'ПРОМАХ';
      status.classList.toggle('is-hit', predictsTank || expectedDamage > 0);
      solutionState.textContent = predictsTank ? 'ЦЕЛЬ ЗАХВАЧЕНА' : 'РЕШЕНИЕ ГОТОВО';
      solutionState.classList.toggle('is-hit', predictsTank);
      this.q('#solution-note').textContent = predictsTank
        ? 'Прямое попадание. Прогноз совпадает с реальной баллистикой снаряда.'
        : expectedDamage > 0
          ? 'Осколочное поражение в радиусе взрыва. Рельеф учтён.'
          : 'Траектория свободна, но цель вне зоны поражения.';
    }
    if (ammo) {
      this.q('#ammo-code').textContent = ammo.code;
      this.q('#expected-damage').style.color = ammo.uiColor;
    }
  }

  setTracerHint(hint) {
    const element = this.q('#tracer-hint');
    element.hidden = !hint;
    if (!hint) {
      element.textContent = '';
    } else if (hint.delta == null) {
      element.textContent = 'ТРАССЕР · ПОПРАВКА НЕДОСТУПНА';
    } else {
      const sign = hint.delta < 0 ? '−' : '+';
      const amount = Number(Math.abs(hint.delta).toFixed(1));
      element.textContent = `ТРАССЕР · ${sign}${amount}° К УГЛУ (${Math.round(hint.elevation)}°) · AP-42 / ${Math.round(hint.power)}`;
    }
  }

  showBanner(kicker, title, sub, tone = 'player', duration = 2400) {
    window.clearTimeout(this.bannerTimer);
    const banner = this.banner;
    banner.dataset.tone = tone;
    this.q('#banner-kicker').textContent = kicker;
    this.q('#banner-title').textContent = title;
    this.q('#banner-sub').textContent = sub ?? '';
    banner.classList.remove('is-visible');
    void banner.offsetWidth;
    banner.classList.add('is-visible');
    this.bannerTimer = window.setTimeout(() => banner.classList.remove('is-visible'), duration);
  }

  hideBanner() {
    window.clearTimeout(this.bannerTimer);
    this.banner.classList.remove('is-visible');
  }

  log(text, tone = 'neutral') {
    const item = document.createElement('li');
    item.className = `is-${tone}`;
    item.innerHTML = `<span class="combat-log__mark"></span><span>${text}</span>`;
    this.logList.prepend(item);
    while (this.logList.children.length > 4) this.logList.lastElementChild.remove();
    window.setTimeout(() => item.classList.add('is-fading'), 6000);
  }

/**
   * Persistent hazards are a battle state, not a one-off message: the strip
   * lists every burning zone with its remaining life and its bite per turn.
   */
  setHazards(zones = []) {
    if (zones.length === 0) {
      this.hazardStrip.hidden = true;
      this.hazardList.innerHTML = '';
      return;
    }
    this.hazardStrip.hidden = false;
    this.hazardList.innerHTML = zones
      .map((zone) => {
        const ammo = getAmmo(zone.ammo);
        const turns = zone.turnsLeft === 1 ? '1 ХОД' : `${zone.turnsLeft} ХОДА`;
        return `<li><b>${ammo?.name ?? zone.ammo}</b><span>${turns}</span><em>−${zone.damagePerTurn}/ХОД</em></li>`;
      })
      .join('');
  }

  flash(tone = 'hit') {
    const flash = this.q('#screen-flash');
    flash.dataset.tone = tone;
    flash.classList.remove('is-active');
    void flash.offsetWidth;
    flash.classList.add('is-active');
  }

  onTankDamaged(payload) {
    const isPlayer = payload.tank === this.player;
    const card = isPlayer ? this.cards.player : this.cards.enemy;
    card.classList.remove('is-hit');
    void card.offsetWidth;
    card.classList.add('is-hit');
    this.flash(payload.direct && isPlayer ? 'danger' : payload.direct ? 'hit' : 'splash');
    if (this.scored) return;
    const point = payload.point ?? payload.impactPoint;
    if (point) this.spawnDamageNumber(point, payload.amount, {
      direct: payload.direct,
      blocked: payload.blocked,
      self: payload.self,
      enemy: !isPlayer,
    });
    const prefix = isPlayer ? 'ПО ВАМ' : 'ПОПАДАНИЕ';
    const amount = this.training ? `${payload.amount} УРОНА` : `−${payload.amount} БРОНИ`;
    this.log(
      `${prefix}: ${amount}${payload.direct ? ' · ПРЯМОЕ' : payload.blocked ? ' · УКРЫТИЕ' : ''}`,
      isPlayer ? 'danger' : payload.direct ? 'success' : 'neutral',
    );
  }

  onTankDestroyed(payload) {
    const isPlayer = payload.tank === this.player;
    this.showBanner(
      'СИСТЕМА',
      isPlayer ? 'МАШИНА УНИЧТОЖЕНА' : 'ЦЕЛЬ УНИЧТОЖЕНА',
      isPlayer ? 'ЭКИПАЖ НЕ ОТВЕЧАЕТ' : 'СЕКТОР СВОБОДЕН',
      isPlayer ? 'danger' : 'success',
      3200,
    );
  }

  spawnDamageNumber(point, amount, { direct, blocked, self, enemy, score = false, label } = {}) {
    const screen = this.projectToScreen?.(point);
    if (!screen || !screen.visible) return;
    const el = document.createElement('div');
    el.className = 'damage-number';
    if (score) el.classList.add('is-score');
    if (direct) el.classList.add('is-direct');
    if (blocked) el.classList.add('is-blocked');
    if (enemy) el.classList.add('is-enemy');
    const caption = label ?? (score ? 'ОЧКИ' : direct ? 'ПРЯМОЕ ПОПАДАНИЕ' : blocked ? 'УКРЫТИЕ' : 'ОСКОЛКИ');
    const sign = score && amount > 0 ? '+' : '−';
    el.innerHTML = `<b>${sign}${formatNumber(Math.abs(amount))}</b><span>${caption}</span>`;
    el.style.left = `${screen.x}px`;
    el.style.top = `${screen.y}px`;
    this.damageLayer.appendChild(el);
    window.setTimeout(() => el.remove(), 1500);
  }

  setTargetMarker(screen, visible, distance = null) {
    if (!visible || !screen || !screen.visible) {
      this.targetMarker.classList.remove('is-visible');
      return;
    }
    this.targetMarker.classList.add('is-visible');
    this.targetMarker.style.left = `${screen.x}px`;
    this.targetMarker.style.top = `${screen.y}px`;
    if (distance !== null) this.q('#target-range').textContent = `${String(Math.round(distance)).padStart(3, '0')} М`;
  }

  showResult({ outcome, title, sub, eyebrow, stats, scoreline = null }) {
    this.resultScreen.classList.add('is-visible');
    this.resultScreen.dataset.outcome = outcome;
    this.resultScreen.setAttribute('aria-hidden', 'false');
    this.q('#result-eyebrow').textContent = eyebrow ?? 'ОПЕРАЦИЯ ЗАВЕРШЕНА';
    this.q('#result-title').textContent = title;
    this.q('#result-sub').textContent = sub;
    // A scored match gets its own scoreline above the per-shot statistics.
    const scoreRoot = this.q('#result-scoreline');
    if (scoreline) {
      scoreRoot.hidden = false;
      scoreRoot.innerHTML =
        `<span>${scoreline.label ?? 'ОЧКИ'}</span><b>${formatNumber(scoreline.player)}</b>` +
        `<i>:</i><b>${formatNumber(scoreline.enemy)}</b>` +
        (scoreline.note ? `<small>${scoreline.note}</small>` : '');
    } else {
      scoreRoot.hidden = true;
      scoreRoot.innerHTML = '';
    }
    const statsRoot = this.q('#result-stats');
    statsRoot.innerHTML = stats
      .map(
        (stat) => `<div><span>${stat.label}</span><b>${stat.value}</b>${stat.note ? `<small>${stat.note}</small>` : ''}</div>`,
      )
      .join('');
    this.hideBanner();
  }

  hideResult(keepViewing = false) {
    this.resultScreen.classList.remove('is-visible');
    this.resultScreen.setAttribute('aria-hidden', 'true');
    if (keepViewing) this.hud.classList.add('is-free-view');
  }

  reset() {
    this.hideStart();
    this.hideResult();
    this.hideShop();
    this.hideBanner();
    this.closeHelp();
    this.setMoveState();
    this.setScores();
    this.hud.classList.remove('is-free-view');
    this.logList.innerHTML = '';
    this.setHazards([]);
    this.setTracerHint(null);
    this.damageLayer.innerHTML = '';
    this.q('#screen-flash').classList.remove('is-active');
    this.root.querySelectorAll('.tank-card').forEach((card) => {
      card.classList.remove('is-destroyed', 'is-hit', 'is-active', 'is-dimmed');
    });
  }

  update(dt) {
    // Health values are synced by the game loop; CSS owns all micro-animation.
    if (this.phase === 'player_aim') {
      this.q('#solution-state').classList.toggle('is-hit', this.q('#prediction-status').classList.contains('is-hit'));
    }
  }
}
