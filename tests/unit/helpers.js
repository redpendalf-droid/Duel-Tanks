import { WORLD } from '../../src/core/GameConfig.js';

/**
 * Deterministic stand-in for the heightfield: a flat valley with a symmetric
 * central ridge, so ballistics can be checked analytically.
 */
export function createHeightfield({ ground = 4, ridge = 10, ridgeAt = 0, ridgeWidth = 14 } = {}) {
  return {
    heightAt(x) {
      const t = Math.abs(x - ridgeAt) / ridgeWidth;
      return ground + ridge * Math.exp(-t * t * 1.4);
    },
  };
}

export function createTank({ id = 'player', x = 0, z = 0, width = 3.6, height = 2.4, groups = ['hull'] } = {}) {
  return {
    id,
    alive: true,
    x,
    z,
    getHitBox() {
      return {
        min: { x: x - width / 2, y: 0, z: z - width / 2 },
        max: { x: x + width / 2, y: height, z: z + width / 2 },
      };
    },
    getDamageCenter() {
      return { x, y: height * 0.5, z };
    },
    parts: { groups },
  };
}

export function createContext(tanks = [], terrain = createHeightfield()) {
  return { terrain, tanks };
}

export const DEFAULT_SHOT = Object.freeze({
  position: { x: -40, y: 6, z: 0 },
  direction: { x: 1, y: 0, z: 0 },
  speed: 40,
});

export const WORLD_BOUNDS = WORLD;
