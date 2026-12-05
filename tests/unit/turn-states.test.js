import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `Game` needs a WebGL renderer, so the turn state machine cannot be built in
 * node. This reads the two files that have to agree instead: the states the
 * game enters and the phases the HUD can label. The plan lists a forgotten
 * state or a mistyped phase as a soft-lock risk - a phase with no label falls
 * back to the menu banner and the player never learns whose turn it is.
 */
function sourceOf(relative) {
  return fs.readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
}

const gameSource = sourceOf('../../src/core/Game.js');
const hudSource = sourceOf('../../src/ui/HUD.js');

/** Keys of the `labels` map inside `HUD.setPhase`. */
function hudPhases() {
  const start = hudSource.indexOf('const labels = {');
  expect(start).toBeGreaterThan(-1);
  const block = hudSource.slice(start, hudSource.indexOf('};', start));
  return [...block.matchAll(/^\s+([a-z_]+):\s*\[/gm)].map((match) => match[1]);
}

/** Everything inside the parentheses of every `callee` call site, depth aware. */
function callArguments(source, callee) {
  const calls = [];
  let index = source.indexOf(callee);
  while (index !== -1) {
    let depth = 0;
    let cursor = index + callee.length - 1;
    for (; cursor < source.length; cursor += 1) {
      if (source[cursor] === '(') depth += 1;
      else if (source[cursor] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    calls.push(source.slice(index + callee.length, cursor + 1));
    index = source.indexOf(callee, cursor);
  }
  return calls;
}

/** First string literal of an expression - for `setPhase('phase', {...})`. */
function firstLiteral(expression) {
  const match = /'([a-z_]+)'/.exec(expression);
  return match ? match[1] : null;
}

/** Every string literal in an expression - for a ternary state assignment. */
function literals(expression) {
  return [...expression.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
}

/** The body of one method, from its definition to the closing brace. */
function methodBody(source, signature) {
  const start = source.indexOf(`${signature} {`);
  expect(start, `missing ${signature}`).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf('\n  }', start));
}

describe('turn states', () => {
  it('labels every phase the game asks the HUD to show', () => {
    const phases = hudPhases();
    expect(phases.length).toBeGreaterThan(5);
    const asked = callArguments(gameSource, 'setPhase(').map(firstLiteral);
    expect(asked.length).toBeGreaterThan(5);
    expect(asked).not.toContain(null);
    // `shop` is the one deliberate exception: the Weapon Shop is a menu-like
    // pause that shows the menu banner instead of a turn banner.
    const missing = asked.filter((phase) => !phases.includes(phase) && phase !== 'shop');
    expect(missing).toEqual([]);
    // The firing phases never appear as literals: the launch call passes
    // `this.state` straight through, so both of them must be label keys.
    expect(phases).toContain('player_firing');
    expect(phases).toContain('enemy_firing');
    expect(gameSource).toContain("this.hud.setPhase(this.state === 'shop' ? 'menu' : this.state");
    expect(phases).toContain('menu');
  });

  it('enters only states the HUD knows how to label', () => {
    const labels = [...hudPhases(), 'shop'];
    const assigned = [...gameSource.matchAll(/this\.state = ([^;]+);/g)].flatMap((match) =>
      literals(match[1]),
    );
    expect(assigned.length).toBeGreaterThan(5);
    const unknown = [...new Set(assigned)].filter((state) => !labels.includes(state));
    expect(unknown).toEqual([]);
    // Both firing states exist, and the phases the player lives through.
    for (const state of [
      'menu',
      'shop',
      'player_move',
      'player_aim',
      'player_firing',
      'enemy_firing',
      'resolving',
      'game_over',
    ]) {
      expect(assigned).toContain(state);
    }
  });

  it('keeps firing behind the gunnery phase and the overlays', () => {
    const gate = methodBody(gameSource, '  canPlayerAct()');
    expect(gate).toContain("this.state === 'player_aim'");
    expect(gate).toContain('overlaysClosed()');
    // Aiming and manoeuvring stay open one step earlier, moving later.
    const adjust = methodBody(gameSource, '  canPlayerAdjust()');
    expect(adjust).toContain("this.state === 'player_aim'");
    expect(adjust).toContain("this.state === 'player_move'");
    const move = methodBody(gameSource, '  canPlayerMove()');
    expect(move).toContain("this.state === 'player_move'");
    // Every gate is closed while an overlay is open.
    expect(move).toContain('overlaysClosed()');
    expect(adjust).toContain('overlaysClosed()');
  });
});