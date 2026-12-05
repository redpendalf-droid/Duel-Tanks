import * as THREE from 'three';
import { WORLD } from '../../src/core/GameConfig.js';
import { directionFromAngles } from '../../src/gameplay/Ballistics.js';

/**
 * Deterministic stand-in for the heightfield: a flat valley with a symmetric
 * central ridge, so ballistics can be checked analytically. It mirrors the
 * surface the real Terrain exposes: analytic queries, deformation and the
 * `revision` counter that caches key on.
 */
/**
 * Textures in this project are painted on a 2D canvas, which node does not
 * have. A fake context is enough for `THREE.CanvasTexture`: it only stores the
 * image until something renders it. Returns a restore function.
 */
export function installCanvasStub() {
  if (typeof globalThis.document !== 'undefined') return () => {};
  const context = {
    fillStyle: null,
    strokeStyle: null,
    lineWidth: 1,
    globalAlpha: 1,
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    clearRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    translate() {},
    putImageData() {},
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    createImageData: (width = 1, height = 1) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
  };
  const createElement = (tag) => {
    if (tag !== 'canvas') {
      return {
        style: {},
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        addEventListener() {},
        setAttribute() {},
        appendChild() {},
      };
    }
    return {
      width: 0,
      height: 0,
      getContext: () => context,
      toDataURL: () => 'data:image/png;base64,',
    };
  };
  const previous = globalThis.document;
  globalThis.document = { createElement, addEventListener() {}, removeEventListener() {}, body: createElement('div') };
  return () => {
    globalThis.document = previous;
  };
}

export function createHeightfield({ ground = 4, ridge = 10, ridgeAt = 0, ridgeWidth = 14 } = {}) {
  const field = {
    revision: 0,
    craterCount: 0,
    moundCount: 0,
    heightAt(x) {
      const t = Math.abs(x - ridgeAt) / ridgeWidth;
      return ground + ridge * Math.exp(-t * t * 1.4);
    },
    slopeAt(x, z = 0, sampleDistance = 1.1) {
      return {
        x: (field.heightAt(x + sampleDistance, z) - field.heightAt(x - sampleDistance, z)) / (sampleDistance * 2),
        z: 0,
      };
    },
    normalAt(x, z = 0, target = { x: 0, y: 1, z: 0 }) {
      const slope = field.slopeAt(x, z, 0.8);
      const length = Math.hypot(-slope.x, 1, -slope.z) || 1;
      target.x = -slope.x / length;
      target.y = 1 / length;
      target.z = -slope.z / length;
      return target;
    },
    carveCrater(point, radius = 1, depth = 0.5) {
      field.craterCount += 1;
      field.revision += 1;
      return { x: point.x, y: field.heightAt(point.x, point.z ?? 0), z: point.z ?? 0, radius, depth };
    },
    addMound(point, radius = 1, height = 0.5) {
      field.moundCount += 1;
      field.revision += 1;
      return { x: point.x, y: field.heightAt(point.x, point.z ?? 0), z: point.z ?? 0, radius, height };
    },
    reset() {
      field.craterCount = 0;
      field.moundCount = 0;
      field.revision += 1;
    },
  };
  return field;
}

export function createTank({
  id = 'player',
  x = 0,
  z = 0,
  // Height of the ground the hull stands on: 0 for the analytic field,
  // `terrain.heightAt(x, z)` for a battle on the real heightfield.
  baseY = 0,
  width = 3.6,
  height = 2.4,
  groups = ['hull'],
  // `health` wins when given, otherwise the hull starts at full armour.
  health = null,
  maxHealth = 120,
  inventory = { standard: Infinity },
  // The real hull carries a facing axis and a turret that turns with it; a
  // stand-in that ignored it would aim every eastern crew at the map edge.
  facingSign = 1,
} = {}) {
  const armour = maxHealth;
  const hitPoints = health ?? armour;
  return {
    id,
    alive: hitPoints > 0,
    x,
    z,
    baseY,
    facingSign,
    health: hitPoints,
    maxHealth: armour,
    inventory,
    parts: { groups },
    aim: { elevation: 52, azimuth: 0 },
    // Positions are read through `this` so a test may move a hull and have
    // every query follow it, exactly like the real Tank parts do.
    getHitBox() {
      return {
        min: { x: this.x - width / 2, y: this.baseY, z: this.z - width / 2 },
        max: { x: this.x + width / 2, y: this.baseY + height, z: this.z + width / 2 },
      };
    },
    /** Real Vector3: CombatSystem measures distances with `distanceTo`. */
    getDamageCenter() {
      return new THREE.Vector3(this.x, this.baseY + height * 0.5, this.z);
    },
    getHealthRatio() {
      return Math.max(0, Math.min(1, this.health / this.maxHealth));
    },
    damage(amount) {
      if (!this.alive) return 0;
      const applied = Math.min(this.health, Math.max(0, Math.round(amount)));
      this.health -= applied;
      if (this.health <= 0) {
        this.health = 0;
        this.alive = false;
      }
      return applied;
    },
    canUseAmmo(ammoId) {
      return (this.inventory[ammoId] ?? 0) > 0;
    },
    consumeAmmo(ammoId) {
      if (this.inventory[ammoId] !== Infinity) {
        this.inventory[ammoId] = Math.max(0, (this.inventory[ammoId] ?? 0) - 1);
      }
    },
    /** Muzzle start point, mirroring Tank.getMuzzleState closely enough for AI tests. */
    getMuzzleState() {
      // directionFromAngles owns the degree->radian conversion; the facing axis
      // decides the sign exactly as the rendered turret does.
      return {
        origin: { x: this.x, y: this.baseY + height + 0.6, z: this.z },
        direction: directionFromAngles(this.aim.elevation, this.aim.azimuth, this.facingSign),
      };
    },

    setAim(elevation, azimuth = 0) {
      this.aim.elevation = elevation;
      this.aim.azimuth = azimuth;
    },
    snapAim() {},
    applyJumpFrame(point, airborne) {
      this.x = point.x;
      this.baseY = point.y;
      this.z = point.z;
      this.isAirborne = airborne;
    },
    /**
     * Mirrors the hull contract `Game.applyVolleyImpulses` looks for. The
     * stand-in records the payload but keeps its position: combat scenarios
     * rely on hulls that do not wander off.
     */
    impulses: [],
    applyImpulse(impulse) {
      if (!this.alive) return false;
      this.impulses.push(impulse);
      return true;
    },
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