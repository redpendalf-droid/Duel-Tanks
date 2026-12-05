import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/core/EventBus.js';
import { StateMachine } from '../../src/core/StateMachine.js';
import { clamp, lerp, gaussianRandom } from '../../src/core/MathUtils.js';

describe('EventBus', () => {
  it('delivers payloads and supports unsubscribe', () => {
    const bus = new EventBus();
    const handler = vi.fn();
    const off = bus.on('hit', handler);
    bus.emit('hit', { amount: 5 });
    off();
    bus.emit('hit', { amount: 9 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ amount: 5 });
  });

  it('fires once handlers a single time', () => {
    const bus = new EventBus();
    const handler = vi.fn();
    bus.once('boom', handler);
    bus.emit('boom');
    bus.emit('boom');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('isolates a throwing listener from the rest', () => {
    const bus = new EventBus();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const healthy = vi.fn();
    bus.on('event', () => {
      throw new Error('listener failed');
    });
    bus.on('event', healthy);
    bus.emit('event');
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('survives a listener that unsubscribes during emit', () => {
    const bus = new EventBus();
    const order = [];
    const first = () => {
      order.push('first');
      bus.off('event', second);
    };
    const second = () => order.push('second');
    bus.on('event', first);
    bus.on('event', second);
    bus.emit('event');
    expect(order).toEqual(['first', 'second']);
    order.length = 0;
    bus.emit('event');
    expect(order).toEqual(['first']);
  });
});

describe('StateMachine', () => {
  it('only accepts declared transitions and notifies listeners', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onChange = vi.fn();
    const machine = new StateMachine({
      initial: 'menu',
      transitions: { menu: ['player_aim'], player_aim: ['firing'] },
      onChange,
    });

    expect(machine.set('firing')).toBe(false);
    expect(machine.state).toBe('menu');
    expect(warn).toHaveBeenCalledTimes(1);

    expect(machine.set('player_aim')).toBe(true);
    expect(machine.previous).toBe('menu');
    expect(onChange).toHaveBeenCalledWith('player_aim', 'menu', undefined);
    expect(machine.is('menu', 'player_aim')).toBe(true);
    warn.mockRestore();
  });
});

describe('MathUtils', () => {
  it('clamps and interpolates', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(0.4, 0, 1)).toBe(0.4);
    expect(lerp(0, 10, 0.25)).toBe(2.5);
  });

  it('produces a centred gaussian distribution', () => {
    let sum = 0;
    const samples = 20000;
    for (let i = 0; i < samples; i += 1) sum += gaussianRandom();
    expect(Math.abs(sum / samples)).toBeLessThan(0.05);
  });
});
