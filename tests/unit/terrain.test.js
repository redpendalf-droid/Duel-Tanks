import { describe, expect, it } from 'vitest';
import { TERRAIN, WORLD } from '../../src/core/GameConfig.js';
import { Terrain } from '../../src/world/Terrain.js';

/**
 * A real heightfield without the surface mesh: the deformation methods only
 * touch `heights` and friends, and `updateGeometry` is the one piece that needs
 * a renderer. Everything else runs the production code path.
 */
function createBareTerrain({ baseline = 6 } = {}) {
  const terrain = Object.create(Terrain.prototype);
  terrain.segmentsX = WORLD.terrainXSegments;
  terrain.segmentsZ = WORLD.terrainZSegments;
  terrain.verticesX = terrain.segmentsX + 1;
  terrain.verticesZ = terrain.segmentsZ + 1;
  terrain.cellX = (WORLD.maxX - WORLD.minX) / terrain.segmentsX;
  terrain.cellZ = (WORLD.maxZ - WORLD.minZ) / terrain.segmentsZ;
  const size = terrain.verticesX * terrain.verticesZ;
  terrain.heights = new Float32Array(size).fill(baseline);
  terrain.baseHeights = new Float32Array(size).fill(baseline);
  terrain.scorch = new Float32Array(size);
  terrain.built = new Float32Array(size);
  terrain.craterCount = 0;
  terrain.moundCount = 0;
  terrain.revision = 0;
  terrain.geometryUpdates = 0;
  terrain.updateGeometry = () => {
    terrain.geometryUpdates += 1;
  };
  return terrain;
}

/** Vertex indices whose height differs from the pristine field. */
function touchedVertices(terrain, pristine) {
  const touched = [];
  for (let index = 0; index < pristine.length; index += 1) {
    if (terrain.heights[index] !== pristine[index]) touched.push(index);
  }
  return touched;
}

function vertexPosition(terrain, index) {
  const ix = index % terrain.verticesX;
  const iz = Math.floor(index / terrain.verticesX);
  return { x: WORLD.minX + ix * terrain.cellX, z: WORLD.minZ + iz * terrain.cellZ };
}

function countBroken(values) {
  let broken = 0;
  for (const value of values) if (!Number.isFinite(value)) broken += 1;
  return broken;
}

describe('Terrain.addMound', () => {
  it('raises a wall of the requested height at its centre', () => {
    const terrain = createBareTerrain();
    const before = terrain.heightAt(0, 0);
    const mound = terrain.addMound({ x: 0, z: 0 }, 4, 5.6);
    // A broad crown: the top of the wall reaches the requested height.
    expect(terrain.heightAt(0, 0) - before).toBeCloseTo(5.6, 1);
    expect(mound.radius).toBe(4);
    expect(mound.height).toBe(5.6);
    expect(mound.raised).toBeGreaterThan(0);
  });

  it('never writes a broken height, even into a square window around a round mound', () => {
    for (const [x, z, radius, height] of [
      [0, 0, 5, 60],
      [0, 0, 4, 5.6],
      [WORLD.minX, WORLD.minZ, 6, 12],
      [WORLD.maxX, WORLD.maxZ, 6, 12],
      [12, -30, 1.2, 8],
    ]) {
      const terrain = createBareTerrain();
      terrain.addMound({ x, z }, radius, height);
      expect(countBroken(terrain.heights), `heights ${x},${z}`).toBe(0);
      expect(countBroken(terrain.built), `built ${x},${z}`).toBe(0);
      expect(Number.isFinite(terrain.heightAt(x, z))).toBe(true);

      // The search window is square while the mound is round, so its corners
      // land outside the skirt: those vertices must stay pristine instead of
      // turning into NaN. Exactly the clamp is what keeps them quiet.
      const skirtRadius = Math.max(0.8, radius) * 1.45;
      let outside = 0;
      for (let index = 0; index < terrain.heights.length; index += 1) {
        const position = vertexPosition(terrain, index);
        const distance = Math.hypot(position.x - x, position.z - z);
        // Inside the skirt the ground is raised on purpose; the vertices to
        // watch are the ones the square window reaches but the round mound
        // does not.
        if (distance <= skirtRadius) continue;
        const inWindow =
          Math.abs(position.x - x) <= skirtRadius + terrain.cellX &&
          Math.abs(position.z - z) <= skirtRadius + terrain.cellZ;
        if (!inWindow) continue;
        outside += 1;
        expect(terrain.heights[index], `window vertex ${index}`).toBe(6);
      }
      expect(outside, `clipped window ${x},${z}`).toBeGreaterThan(0);
    }
  });

  it('mirrors carveCrater: a bounded footprint, nothing far from the impact', () => {
    const radius = 4;
    const mound = createBareTerrain();
    const crater = createBareTerrain();
    const pristine = Array.from(mound.heights);
    mound.addMound({ x: 10, z: 6 }, radius, 5);
    crater.carveCrater({ x: 10, z: 6 }, radius, 5);

    const moundTouched = touchedVertices(mound, pristine);
    const craterTouched = touchedVertices(crater, pristine);
    expect(moundTouched.length).toBeGreaterThan(4);
    expect(craterTouched.length).toBeGreaterThan(4);
    // Both deformations are just as local: neither may ripple across the map.
    for (const index of [...moundTouched, ...craterTouched]) {
      const { x, z } = vertexPosition(mound, index);
      expect(Math.hypot(x - 10, z - 6)).toBeLessThan(radius * 1.6);
    }
    expect(moundTouched.length).toBeLessThan(pristine.length / 40);
  });

  it('stops at the heightfield ceiling instead of stacking forever', () => {
    const terrain = createBareTerrain();
    for (let i = 0; i < 3; i += 1) terrain.addMound({ x: 0, z: 0 }, 5, 60);
    expect(terrain.heightAt(0, 0)).toBeLessThanOrEqual(TERRAIN.ceiling);
    expect(Math.max(...terrain.heights)).toBeLessThanOrEqual(TERRAIN.ceiling);
    expect(countBroken(terrain.heights)).toBe(0);
  });

  it('never digs below the floor when a shell craters the ground', () => {
    const terrain = createBareTerrain({ baseline: 0.5 });
    for (let i = 0; i < 4; i += 1) terrain.carveCrater({ x: 0, z: 0 }, 5, 4);
    // The stamp is stored as a float32, so the clamp can land a hair below.
    expect(Math.min(...terrain.heights)).toBeGreaterThan(TERRAIN.floor - 1e-4);
  });

  it('keeps baseHeights pristine and restores the field on reset', () => {
    const terrain = createBareTerrain();
    const baseSnapshot = Array.from(terrain.baseHeights);
    terrain.addMound({ x: 6, z: 6 }, 4, 6);
    terrain.carveCrater({ x: -12, z: -4 }, 5, 3);
    expect(Array.from(terrain.baseHeights)).toEqual(baseSnapshot);
    expect(terrain.heightAt(6, 6)).not.toBe(baseSnapshot[0]);

    terrain.reset();
    expect(Array.from(terrain.heights)).toEqual(baseSnapshot);
    expect(terrain.moundCount).toBe(0);
    expect(terrain.craterCount).toBe(0);
    expect(terrain.heightAt(6, 6)).toBe(baseSnapshot[0]);
  });

  it('counts mounds and craters separately and bumps the revision', () => {
    const terrain = createBareTerrain();
    const revision = terrain.revision;
    terrain.addMound({ x: 4, z: 4 }, 3, 4);
    terrain.addMound({ x: -14, z: 2 }, 3, 4);
    terrain.carveCrater({ x: 20, z: -6 }, 3, 2);
    expect(terrain.moundCount).toBe(2);
    expect(terrain.craterCount).toBe(1);
    expect(terrain.revision).toBe(revision + 3);
    expect(terrain.geometryUpdates).toBe(3);
    // The mask that paints raised earth only grows where a builder fired.
    expect(Array.from(terrain.built).filter((value) => value > 0).length).toBeGreaterThan(0);
  });

  it('is bit-for-bit repeatable for the same impact', () => {
    const first = createBareTerrain();
    const second = createBareTerrain();
    first.addMound({ x: 8, z: -4 }, 3.5, 5.1);
    second.addMound({ x: 8, z: -4 }, 3.5, 5.1);
    expect(Array.from(first.heights)).toEqual(Array.from(second.heights));
    expect(Array.from(first.built)).toEqual(Array.from(second.built));
    expect(touchedVertices(first, Array.from(first.baseHeights)).length).toBeGreaterThan(0);
  });

  it('raises ground a plain shell can no longer cross', () => {
    const open = createBareTerrain({ baseline: 4 });
    const walled = createBareTerrain({ baseline: 4 });
    walled.addMound({ x: 0, z: 0 }, 6, 12);
    const openClearance = open.heightAt(0, 0) - open.heightAt(-30, 0);
    const walledClearance = walled.heightAt(0, 0) - walled.heightAt(-30, 0);
    expect(walledClearance - openClearance).toBeGreaterThan(8);
    const steepest = (terrain) => {
      let steep = 0;
      for (let x = -8; x <= 8; x += 0.4) steep = Math.max(steep, Math.abs(terrain.slopeAt(x, 0).x));
      return steep;
    };
    expect(open.slopeAt(0, 0).x).toBeCloseTo(0, 5);
    // A wall has to read as a steep slope, not as a spike or a plateau.
    expect(steepest(open)).toBeLessThan(0.05);
    expect(steepest(walled)).toBeGreaterThan(0.5);
  });
});