import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AMMO_ORDER, getAmmo } from '../../src/gameplay/AmmoCatalog.js';
import { MODES, MODE_ORDER } from '../../src/core/GameConfig.js';

/**
 * The HUD owns a lot of static markup - the manual and the arsenal table are
 * generated from the catalog. There is no browser in the unit suite, so the
 * panel is built against a small DOM stand-in: enough to prove the markup
 * generation does not throw and produces what the styles expect.
 */
function createElement(tag = 'div') {
  const classes = new Set();
  const element = {
    tagName: tag.toUpperCase(),
    children: [],
    dataset: {},
    style: { setProperty() {} },
    innerHTML: '',
    textContent: '',
    value: '',
    disabled: false,
    hidden: false,
    offsetWidth: 120,
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const on = force ?? !classes.has(name);
        if (on) classes.add(name);
        else classes.delete(name);
        return on;
      },
    },
    appendChild(child) {
      element.children.push(child);
      return child;
    },
    removeChild(child) {
      element.children = element.children.filter((entry) => entry !== child);
      return child;
    },
    remove() {},
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => createElement('div'),
    querySelectorAll: () => [],
    blur() {},
    focus() {},
    scrollIntoView() {},
    getBoundingClientRect: () => ({ width: 100, height: 100, left: 0, top: 0, right: 100, bottom: 100 }),
  };
  return element;
}

let originalDocument;
let originalWindow;

beforeAll(async () => {
  originalDocument = globalThis.document;
  originalWindow = globalThis.window;
  const registry = new Map();
  const root = createElement('div');
  root.querySelector = (selector) => {
    if (!registry.has(selector)) registry.set(selector, createElement('div'));
    return registry.get(selector);
  };
  globalThis.document = {
    createElement,
    addEventListener() {},
    removeEventListener() {},
    body: createElement('body'),
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout: (id) => clearTimeout(id),
  };
  const { HUD } = await import('../../src/ui/HUD.js');
  const hud = new HUD({
    root,
    bus: { on() {}, emit() {} },
    actions: {},
    player: { identity: { callsign: 'ГРОМ', role: 'ЭКИПАЖ', tag: '01' } },
    enemy: { identity: { callsign: 'ЦЕРБЕР', role: 'ПРОТИВНИК', tag: '02' } },
    projectToScreen: () => ({ x: 0, y: 0, visible: false }),
  });
  globalThis.__hud = hud;
  globalThis.__markup = root.innerHTML;
});

afterAll(() => {
  globalThis.document = originalDocument;
  globalThis.window = originalWindow;
});

describe('HUD markup', () => {
  it('builds the battlefield HUD with a floating hazard indicator', () => {
    const hud = globalThis.__hud;
    expect(hud).toBeTruthy();
    expect(hud.root.innerHTML).toContain('id="hazard-strip"');
    // The indicator must not live inside the combat log: the log is hidden on
    // narrow screens, and a burning zone still matters there.
    const logIndex = hud.root.innerHTML.indexOf('class="combat-log"');
    const hazardIndex = hud.root.innerHTML.indexOf('id="hazard-strip"');
    expect(hazardIndex).toBeLessThan(logIndex);
  });

  it('documents every mode in the manual', () => {
    const markup = globalThis.__markup;
    expect(markup.split('help-modes__row').length - 1).toBe(MODE_ORDER.length);
    for (const id of MODE_ORDER) {
      expect(markup, id).toContain(MODES[id].tagline);
    }
  });

  it('documents every weapon from the catalog', () => {
    const markup = globalThis.__markup;
    expect(markup.split('help-weapons__row').length - 1).toBe(AMMO_ORDER.length);
    for (const id of AMMO_ORDER) {
      const ammo = getAmmo(id);
      expect(markup, id).toContain(ammo.code);
      expect(markup, id).toContain(ammo.name);
      expect(markup, id).toContain(ammo.description.slice(0, 0) + `${ammo.stats.damage}`);
    }
  });

  it('lists burning zones with their remaining life and bite', () => {
    const hud = globalThis.__hud;
    hud.setHazards([{ ammo: 'napalm', turnsLeft: 3, damagePerTurn: 9 }]);
    expect(hud.hazardStrip.hidden).toBe(false);
    expect(hud.hazardList.innerHTML).toContain('НАПАЛМ');
    expect(hud.hazardList.innerHTML).toContain('3 ХОДА');
    expect(hud.hazardList.innerHTML).toContain('−9/ХОД');

    hud.setHazards([{ ammo: 'napalm', turnsLeft: 1, damagePerTurn: 4 }]);
    expect(hud.hazardList.innerHTML).toContain('1 ХОД');

    hud.setHazards([]);
    expect(hud.hazardStrip.hidden).toBe(true);
    expect(hud.hazardList.innerHTML).toBe('');
  });
});