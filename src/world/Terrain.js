import * as THREE from 'three';
import { COMBAT, MOVE, PALETTE, TERRAIN, WORLD } from '../core/GameConfig.js';
import {
  clamp,
  fbm2D,
  makeValueNoise2D,
  mulberry32,
  smoothstep,
} from '../core/MathUtils.js';

import { TerrainVolume, subtract } from '../gameplay/TerrainVolume.js';

const { volume } = TERRAIN;
const COLOR = {
  grassLow: new THREE.Color(PALETTE.grassLow),
  grassHigh: new THREE.Color(PALETTE.grassHigh),
  grassDry: new THREE.Color(PALETTE.grassDry),
  dirt: new THREE.Color(PALETTE.dirt),
  rock: new THREE.Color(PALETTE.rock),
  scorch: new THREE.Color(PALETTE.scorch),
  ash: new THREE.Color(0x3a3025),
  // Freshly dumped earth from a builder shell: packed, pale and ungrassed.
  built: new THREE.Color(0xa8895a),
};

const TANK_PLATFORM_HEIGHT = 8.1;

/**
 * Deformable heightfield shared by rendering and physics. The surface mesh is
 * the visual representation of `heights`, so craters affect gameplay and looks
 * at the same time.
 */
export class Terrain {
  constructor(scene, { seed = 872341 } = {}) {
    this.scene = scene;
    this.seed = seed;
    this.segmentsX = WORLD.terrainXSegments;
    this.segmentsZ = WORLD.terrainZSegments;
    this.verticesX = this.segmentsX + 1;
    this.verticesZ = this.segmentsZ + 1;
    this.cellX = (WORLD.maxX - WORLD.minX) / this.segmentsX;
    this.cellZ = (WORLD.maxZ - WORLD.minZ) / this.segmentsZ;
    this.noise = makeValueNoise2D(seed);
    this.smallNoise = makeValueNoise2D(seed + 41);
    this.random = mulberry32(seed + 7);

    this.baseHeights = new Float32Array(this.verticesX * this.verticesZ);
    this.heights = new Float32Array(this.verticesX * this.verticesZ);
    this.scorch = new Float32Array(this.verticesX * this.verticesZ);
    // 0..1 mask of terrain that was raised by a builder, not generated.
    this.built = new Float32Array(this.verticesX * this.verticesZ);
    this.positionAttribute = null;
    this.colorAttribute = null;
    this.normalAttribute = null;
    this.craterCount = 0;
    this.moundCount = 0;
    // Bumped on every deformation. Consumers that cache height/analytic
    // queries (AI shot scoring, preview rebuilds) key their cache on it.
    this.revision = 0;

    this.group = new THREE.Group();
    this.group.name = 'Terrain';
    this.scene.add(this.group);

    this.volume = new TerrainVolume({ surface: (x, z) => this.heightAt(x, z), cellX: this.cellX, cellZ: this.cellZ });
    this.volumeGroup = new THREE.Group();
    this.volumeGroup.name = 'TerrainVolume';
    this.group.add(this.volumeGroup);
    this.generateBaseHeightfield();
    this.buildMesh();
    this.buildForeground();
    this.buildSkirt();
  }

  rawHeight(x, z) {
    const centralRidge =
      7.7 * Math.exp(-Math.pow(x / 10.4, 2)) * (0.92 + 0.08 * Math.cos(z * 0.22));
    const leftShoulder = 2.2 * Math.exp(-Math.pow((x + 27) / 12, 2));
    const rightShoulder = 1.8 * Math.exp(-Math.pow((x - 24.5) / 10.5, 2));
    const broad = 2.35 * Math.sin(x * 0.063 + 0.42) + 1.15 * Math.sin(x * 0.157 - 0.9);
    const depthWave = 0.72 * Math.cos(z * 0.19 + x * 0.033) + 0.3 * Math.sin(z * 0.41 - 0.8);
    const micro = fbm2D(this.noise, x * 0.055 + 11, z * 0.055 + 3, 3) * 1.4;
    const fine = fbm2D(this.smallNoise, x * 0.15 - 4, z * 0.16 + 8, 2) * 0.32;
    const edgeRise = Math.pow(smoothstep(58, 76, Math.abs(x)), 1.4) * 6.5;

    return 5.45 + broad + centralRidge + leftShoulder + rightShoulder + depthWave + micro + fine + edgeRise;
  }

  generateBaseHeightfield() {
    for (let iz = 0; iz < this.verticesZ; iz += 1) {
      const z = WORLD.minZ + iz * this.cellZ;
      for (let ix = 0; ix < this.verticesX; ix += 1) {
        const x = WORLD.minX + ix * this.cellX;
        let height = this.rawHeight(x, z);

        // Give both duellists a readable, nearly level firing platform while
        // keeping enough tilt for a natural silhouette.
        for (const tankX of [-WORLD.tankX, WORLD.tankX]) {
          const distance = Math.abs(x - tankX);
          if (distance < 9.5) {
            const mask = 1 - smoothstep(4.5, 9.5, distance);
            const platform =
              TANK_PLATFORM_HEIGHT +
              (x - tankX) * 0.025 +
              Math.sin(z * 0.18) * 0.08 +
              fbm2D(this.smallNoise, x * 0.18, z * 0.18, 2) * 0.16;
            height = height * (1 - mask * 0.9) + platform * (mask * 0.9);
          }
        }

        const index = iz * this.verticesX + ix;
        this.baseHeights[index] = height;
        this.heights[index] = height;
      }
    }
  }

  getVertexIndex(ix, iz) {
    return iz * this.verticesX + ix;
  }

  getHeightAtIndex(ix, iz) {
    const safeX = clamp(ix, 0, this.verticesX - 1);
    const safeZ = clamp(iz, 0, this.verticesZ - 1);
    return this.heights[this.getVertexIndex(safeX, safeZ)];
  }

  /**
   * Bilinear height lookup used by every physics query in the game.
   * Results stay valid until `revision` changes.
   */
  heightAt(x, z, transform = null) {
    const normalizedX = (x - WORLD.minX) / this.cellX;
    const normalizedZ = (z - WORLD.minZ) / this.cellZ;
    const ix = clamp(Math.floor(normalizedX), 0, this.verticesX - 2);
    const iz = clamp(Math.floor(normalizedZ), 0, this.verticesZ - 2);
    const fx = clamp(normalizedX - ix, 0, 1);
    const fz = clamp(normalizedZ - iz, 0, 1);

    const height = (vx, vz) => {
      const y = this.getHeightAtIndex(vx, vz);
      return transform ? transform(WORLD.minX + vx * this.cellX, WORLD.minZ + vz * this.cellZ, y) : y;
    };
    const h00 = height(ix, iz);
    const h10 = height(ix + 1, iz);
    const h01 = height(ix, iz + 1);
    const h11 = height(ix + 1, iz + 1);
    const bottom = h00 * (1 - fx) + h10 * fx;
    const top = h01 * (1 - fx) + h11 * fx;
    return bottom * (1 - fz) + top * fz;
  }

  isSolid(x, y, z) {
    return this.volume?.isSolid(x, y, z) ?? y <= this.heightAt(x, z);
  }

  materialAt(x, y, z) {
    if (this.volume?.wallAt(x, y, z)) return 'rock';
    if (!this.isSolid(x, y, z)) return null;
    const [ix, iz] = this.volume.indices(x, z);
    const index = this.getVertexIndex(clamp(ix, 0, this.verticesX - 1), clamp(iz, 0, this.verticesZ - 1));
    if (this.built[index] > 0.1) return 'packed-earth';
    return y <= TERRAIN.floor ? 'rock' : 'earth';
  }

  firstWallHit(from, to) {
    return this.volume?.firstWallHit(from, to) ?? null;
  }

  lineOfSight(from, to) {
    if (this.firstWallHit(from, to) !== null) return false;
    const distance = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    const { nearLimit, groundClearance } = COMBAT.lineOfSight;
    if (distance < nearLimit) return !this.isSolid((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
    const steps = Math.ceil(distance / volume.sampleSpacing);
    for (let i = 1; i < steps; i += 1) {
      const t = i / steps;
      if (this.volume.isSolid(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, from.z + (to.z - from.z) * t, groundClearance)) return false;
    }
    return true;
  }

  /** Select the nearest reachable floor, with space for the hull above it. */
  tankSupport(x, z, previousY, maxChange = Infinity) {
    const surface = this.heightAt(x, z);
    const candidates = [surface, ...this.volume.voids(x, z).map(([low]) => low).filter((low) => low < surface)];
    candidates.sort((a, b) => Math.abs(a + volume.hullSkin - previousY) - Math.abs(b + volume.hullSkin - previousY));
    for (const floor of candidates) {
      const y = floor + volume.hullSkin;
      if (Math.abs(y - previousY) > maxChange) continue;
      const center = y + volume.hullCenter;
      const inTunnel = center < surface && this.volume.isVoid(x, center, z);
      if (floor === surface && this.volume.isVoid(x, surface, z)) continue;
      if (this.volume.isSolid(x, y + volume.hullHeight, z)) continue;
      if (floor < surface && this.volume.voids(x, z).some(([low, high]) => low === floor && high < y + volume.hullHeight && high < surface)) continue;
      return { y, inTunnel, belowSurface: floor < surface };
    }
    return null;
  }

  /** A swept step follows the same floor that Tank.settle uses in the animation. */
  tankStep(from, to) {
    if (!this.volume) return undefined;
    if (this.volume.columns.size === 0 && this.volume.walls.length === 0) return undefined;
    const distance = Math.hypot(to.x - from.x, to.z - from.z);
    const steps = Math.max(1, Math.ceil(distance / volume.sampleSpacing));
    let y = from.y ?? this.heightAt(from.x, from.z) + volume.hullSkin;
    let usesTunnel = false;
    for (let i = 0; i <= steps; i += 1) {
      const x = from.x + (to.x - from.x) * i / steps;
      const z = from.z + (to.z - from.z) * i / steps;
      const support = this.tankSupport(x, z, y, i === 0 ? MOVE.maxDrop : MOVE.maxRise / 3);
      if (!support) return false;
      y = support.y;
      if (this.volume.walls.some(({ min, max }) => x + volume.hullHalfLength >= min.x && x - volume.hullHalfLength <= max.x && z + volume.hullHalfWidth >= min.z && z - volume.hullHalfWidth <= max.z && y <= max.y && y + volume.hullHeight >= min.y)) return false;
      if (!support.belowSurface) continue;
      usesTunnel = true;
      for (const dx of [-volume.hullHalfLength, 0, volume.hullHalfLength]) {
        for (const dz of [-volume.hullHalfWidth, volume.hullHalfWidth]) {
          // The tracks and hull pitch with the ramp, so their ends may be
          // above or below the floor at the centre of the vehicle.
          const corner = this.tankSupport(x + dx, z + dz, y, Math.abs(dx) * MOVE.maxSlope + MOVE.maxDrop);
          if (!corner) return false;
        }
      }
    }
    return usesTunnel ? true : undefined;
  }

  carveTunnel(path, radius, options) {
    if (!this.volume.carveTunnel(path, radius, options)) return false;
    this.volumeChanged();
    return true;
  }

  boreTunnel(path, radius, { pierceWalls = false } = {}) {
    const excavated = this.volume.carveTunnel(path, radius);
    const breached = pierceWalls && this.volume.breachWalls(path);
    if (excavated || breached) this.volumeChanged();
    return excavated || breached;
  }

  /** The drill opens a driveable ramp along its underground path. */
  drillTunnel(path) {
    return this.carveTunnel(this.drillRamp(path), volume.tunnelCarveRadius, { height: volume.tunnelHeight, followFloor: true });
  }

  drillRamp(path) {
    if (path.length === 0) return [];
    const entry = path[0];
    const entrance = this.heightAt(entry.x, entry.z);
    let distance = 0;
    return path.map((point, i) => {
      if (i > 0) distance += Math.hypot(point.x - path[i - 1].x, point.z - path[i - 1].z);
      const bottom = Math.max(TERRAIN.floor, entrance - distance * volume.tunnelRampSlope, point.y - volume.hullSkin);
      return { ...point, y: bottom + volume.tunnelHeight / 2 };
    });
  }

  raiseWall(x, z, height, thickness = volume.wallThickness, width = volume.wallWidth) {
    const wall = this.volume.raiseWall(x, z, height, thickness, width);
    if (wall) this.volumeChanged();
    return wall;
  }

  collapse(point, radius) {
    if (!this.volume.collapse(point, radius)) return false;
    this.volumeChanged();
    return true;
  }

  clearAround(point, radius) {
    const wallRemoved = this.volume.clearWalls(point, radius);
    const excavated = this.volume.carveTunnel([point], radius);
    if (wallRemoved || excavated) this.volumeChanged();
    return wallRemoved || excavated;
  }

  bury(tank) {
    return this.addMound({ x: tank.x, z: tank.z }, volume.excavationRadius, volume.hullHeight * 1.5);
  }

  digOut(tank) {
    return this.clearAround({ x: tank.x, y: tank.baseY + volume.hullCenter, z: tank.z }, volume.excavationRadius);
  }

  volumeChanged() {
    this.revision += 1;
    this.updateVolumeGeometry();
  }

  setCutaway(enabled) {
    if (this.material.transparent === enabled) return;
    this.material.transparent = enabled;
    this.material.opacity = enabled ? 0.42 : 1;
    this.material.depthWrite = !enabled;
    this.material.needsUpdate = true;
  }

  updateVolumeGeometry() {
    if (!this.volumeGroup) return;
    for (const child of [...this.volumeGroup.children]) {
      child.geometry.dispose();
      child.material.dispose();
      child.removeFromParent();
    }
    if (this.volume.columns.size === 0) this.geometry.setIndex(new THREE.BufferAttribute(this.surfaceIndices, 1));
    const surface = [];
    const cavities = [];
    const quad = (a, b, c, d) => cavities.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let iz = 0; this.volume.columns.size > 0 && iz < this.segmentsZ; iz += 1) {
      for (let ix = 0; ix < this.segmentsX; ix += 1) {
        const intervals = this.volume.intervals(ix, iz);
        const { x, z } = this.volume.center(ix, iz);
        const h = this.heightAt(x, z);
        if (!intervals.some(([low, high]) => low < h && high > h)) {
          const offset = (iz * this.segmentsX + ix) * 6;
          for (let i = 0; i < 6; i += 1) surface.push(this.surfaceIndices[offset + i]);
        }
        if (intervals.length === 0) continue;
        const x0 = x - this.cellX / 2;
        const x1 = x + this.cellX / 2;
        const z0 = z - this.cellZ / 2;
        const z1 = z + this.cellZ / 2;
        for (const [low, high] of intervals) {
          if (low >= h) continue;
          const top = Math.min(high, h);
          quad([x0, low, z0], [x0, low, z1], [x1, low, z1], [x1, low, z0]);
          if (high < h) quad([x0, high, z0], [x1, high, z0], [x1, high, z1], [x0, high, z1]);
          const sides = [
            [-1, 0, x0, z1, x0, z0], [1, 0, x1, z0, x1, z1],
            [0, -1, x0, z0, x1, z0], [0, 1, x1, z1, x0, z1],
          ];
          for (const [dx, dz, ax, az, bx, bz] of sides) {
            let exposed = [[low, top]];
            for (const [a, b] of this.volume.intervals(ix + dx, iz + dz)) exposed = subtract(exposed, a, b);
            const neighbor = this.volume.center(ix + dx, iz + dz);
            const neighborHeight = this.heightAt(neighbor.x, neighbor.z);
            for (const [a, b] of exposed) {
              const ceiling = Math.min(b, neighborHeight);
              if (ceiling > a) quad([ax, a, az], [bx, a, bz], [bx, ceiling, bz], [ax, ceiling, az]);
            }
          }
        }
      }
    }
    if (surface.length > 0) this.geometry.setIndex(surface);
    if (cavities.length > 0) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(cavities, 3));
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x584331, roughness: 1 }));
      mesh.name = 'TunnelInterior';
      this.volumeGroup.add(mesh);
    }
    for (const { min, max } of this.volume.walls) {
      const geometry = new THREE.BoxGeometry(max.x - min.x, max.y - min.y, max.z - min.z);
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x997e61, roughness: 0.95 }));
      mesh.name = 'TerrainWall';
      mesh.position.set((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
      mesh.receiveShadow = true;
      this.volumeGroup.add(mesh);
    }
  }

  slopeAt(x, z, sampleDistance = 1.1) {
    const left = this.heightAt(x - sampleDistance, z);
    const right = this.heightAt(x + sampleDistance, z);
    const back = this.heightAt(x, z - sampleDistance);
    const front = this.heightAt(x, z + sampleDistance);
    return {
      x: (right - left) / (sampleDistance * 2),
      z: (front - back) / (sampleDistance * 2),
    };
  }

  normalAt(x, z, target = new THREE.Vector3()) {
    const slope = this.slopeAt(x, z, 0.8);
    return target.set(-slope.x, 1, -slope.z).normalize();
  }

  createDetailTexture() {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    const image = context.createImageData(size, size);
    const noise = makeValueNoise2D(this.seed + 91);

    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const coarse = fbm2D(noise, x * 0.035, y * 0.035, 4) * 0.5 + 0.5;
        const fine = noise(x * 0.4, y * 0.4) * 0.15;
        const value = clamp(0.79 + coarse * 0.27 + fine, 0, 1);
        const index = (y * size + x) * 4;
        image.data[index] = 255 * value;
        image.data[index + 1] = 255 * value;
        image.data[index + 2] = 255 * value;
        image.data[index + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(1, 1);
    texture.anisotropy = 4;
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  /** Height of the visual foreground extension (outside the combat bounds). */
  foregroundHeightAt(x, z) {
    if (z <= WORLD.maxZ) return this.heightAt(x, z);
    const farZ = 66;
    const t = clamp((z - WORLD.maxZ) / (farZ - WORLD.maxZ), 0, 1);
    const eased = t * t * (3 - 2 * t);
    const edge = this.heightAt(x, WORLD.maxZ);
    const ripple = Math.sin(x * 0.21 + t * 2.2) * 0.22 + Math.sin(x * 0.07 - 1.4) * 0.3;
    return edge * (1 - eased) - 2.4 * eased + ripple * t;
  }

  buildMesh() {
    const positionCount = this.verticesX * this.verticesZ;
    const positions = new Float32Array(positionCount * 3);
    const colors = new Float32Array(positionCount * 3);
    const uvs = new Float32Array(positionCount * 2);
    const indices = new Uint32Array(this.segmentsX * this.segmentsZ * 6);

    let indexOffset = 0;
    for (let iz = 0; iz < this.verticesZ; iz += 1) {
      const z = WORLD.minZ + iz * this.cellZ;
      for (let ix = 0; ix < this.verticesX; ix += 1) {
        const x = WORLD.minX + ix * this.cellX;
        const index = this.getVertexIndex(ix, iz);
        const offset = index * 3;
        positions[offset] = x;
        positions[offset + 1] = this.heights[index];
        positions[offset + 2] = z;
        uvs[index * 2] = (x - WORLD.minX) / 8;
        uvs[index * 2 + 1] = (z - WORLD.minZ) / 8;

        if (iz < this.segmentsZ && ix < this.segmentsX) {
          const a = index;
          const b = index + 1;
          const c = index + this.verticesX;
          const d = c + 1;
          indices[indexOffset] = a;
          indices[indexOffset + 1] = c;
          indices[indexOffset + 2] = b;
          indices[indexOffset + 3] = b;
          indices[indexOffset + 4] = c;
          indices[indexOffset + 5] = d;
          indexOffset += 6;
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    this.positionAttribute = new THREE.BufferAttribute(positions, 3);
    this.positionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.colorAttribute = new THREE.BufferAttribute(colors, 3);
    this.colorAttribute.setUsage(THREE.DynamicDrawUsage);
    this.normalAttribute = new THREE.BufferAttribute(new Float32Array(positionCount * 3), 3);
    geometry.setAttribute('position', this.positionAttribute);
    geometry.setAttribute('color', this.colorAttribute);
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    this.normalAttribute = geometry.getAttribute('normal');
    this.normalAttribute.setUsage(THREE.DynamicDrawUsage);

    this.computeVertexColors();

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.createDetailTexture(),
      roughness: 0.94,
      metalness: 0.0,
      dithering: true,
      envMapIntensity: 0.3,
    });

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'DeformableTerrain';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);

    this.surfaceIndices = indices;
    this.geometry = geometry;
    this.material = material;
    this.needsColorUpdate = false;
  }

  /**
   * Grassy continuation of the heightfield toward the camera. It hides the
   * open edge of the diorama and turns the former vertical cut into a readable
   * foreground slope.
   */
  buildForeground() {
    const rows = 14;
    const farZ = 66;
    const positionCount = this.verticesX * (rows + 1);
    const positions = new Float32Array(positionCount * 3);
    const colors = new Float32Array(positionCount * 3);
    const uvs = new Float32Array(positionCount * 2);
    const indices = [];
    const grassLow = new THREE.Color(PALETTE.grassLow);
    const grassHigh = new THREE.Color(PALETTE.grassHigh);
    const grassDry = new THREE.Color(PALETTE.grassDry);
    const temp = new THREE.Color();

    for (let iz = 0; iz <= rows; iz += 1) {
      const t = iz / rows;
      const eased = t * t * (3 - 2 * t);
      const z = WORLD.maxZ + (farZ - WORLD.maxZ) * t;
      for (let ix = 0; ix < this.verticesX; ix += 1) {
        const x = WORLD.minX + ix * this.cellX;
        const edge = this.heightAt(x, WORLD.maxZ);
        const ripple = Math.sin(x * 0.21 + t * 2.2) * 0.22 + Math.sin(x * 0.07 - 1.4) * 0.3;
        const y = edge * (1 - eased) - 2.4 * eased + ripple * t;
        const index = iz * this.verticesX + ix;
        positions[index * 3] = x;
        positions[index * 3 + 1] = y;
        positions[index * 3 + 2] = z;
        uvs[index * 2] = (x - WORLD.minX) / 8;
        uvs[index * 2 + 1] = (z - WORLD.minZ) / 8;

        const patch = fbm2D(this.noise, x * 0.07 + 13, z * 0.07 - 8, 3) * 0.5 + 0.5;
        const dry = clamp(fbm2D(this.smallNoise, x * 0.045, z * 0.05 + 9, 2) * 0.5 + 0.5, 0, 1);
        temp.copy(grassLow).lerp(grassHigh, clamp(patch * 1.25, 0, 1));
        temp.lerp(grassDry, smoothstep(0.6, 0.92, dry) * 0.38);
        const shade = 1.06 - eased * 0.34 + patch * 0.08;
        temp.multiplyScalar(shade);
        colors[index * 3] = temp.r;
        colors[index * 3 + 1] = temp.g;
        colors[index * 3 + 2] = temp.b;
      }
    }

    for (let iz = 0; iz < rows; iz += 1) {
      for (let ix = 0; ix < this.verticesX - 1; ix += 1) {
        const a = iz * this.verticesX + ix;
        const b = a + 1;
        const c = a + this.verticesX;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    this.foreground = new THREE.Mesh(geometry, this.material);
    this.foreground.name = 'ForegroundSlope';
    this.foreground.receiveShadow = true;
    this.foreground.castShadow = false;
    this.group.add(this.foreground);
  }

  buildSkirt() {
    const positions = [];
    const colors = [];
    const indices = [];
    const dirt = new THREE.Color(0x4b3e2d);
    const deep = new THREE.Color(0x241e18);
    const bottom = -7;

    const addWall = (points) => {
      const start = positions.length / 3;
      for (let i = 0; i < points.length; i += 1) {
        const point = points[i];
        positions.push(point.x, point.y, point.z);
        const color = dirt.clone().lerp(deep, i / Math.max(1, points.length - 1));
        colors.push(color.r, color.g, color.b);
        positions.push(point.x, bottom, point.z);
        colors.push(deep.r, deep.g, deep.b);
      }
      for (let i = 0; i < points.length - 1; i += 1) {
        const a = start + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, c, b, d);
      }
    };

    const front = [];
    const back = [];
    const left = [];
    const right = [];
    for (let ix = 0; ix < this.verticesX; ix += 1) {
      const x = WORLD.minX + ix * this.cellX;
      front.push({ x, y: this.heightAt(x, WORLD.maxZ), z: WORLD.maxZ });
      back.push({ x, y: this.heightAt(x, WORLD.minZ), z: WORLD.minZ });
    }
    for (let iz = 0; iz < this.verticesZ; iz += 1) {
      const z = WORLD.minZ + iz * this.cellZ;
      left.push({ x: WORLD.minX, y: this.heightAt(WORLD.minX, z), z });
      right.push({ x: WORLD.maxX, y: this.heightAt(WORLD.maxX, z), z });
    }
    addWall(back);
    addWall(left);
    addWall(right);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    this.skirt = new THREE.Mesh(geometry, material);
    this.skirt.receiveShadow = true;
    this.skirt.castShadow = false;
    this.group.add(this.skirt);
  }

  computeVertexColors() {
    const colors = this.colorAttribute.array;
    const grassLow = COLOR.grassLow;
    const grassHigh = COLOR.grassHigh;
    const grassDry = COLOR.grassDry;
    const dirt = COLOR.dirt;
    const rock = COLOR.rock;
    const scorch = COLOR.scorch;
    const ash = COLOR.ash;
    const temp = new THREE.Color();
    const rockTemp = new THREE.Color();

    for (let iz = 0; iz < this.verticesZ; iz += 1) {
      for (let ix = 0; ix < this.verticesX; ix += 1) {
        const index = this.getVertexIndex(ix, iz);
        const offset = index * 3;
        const x = WORLD.minX + ix * this.cellX;
        const z = WORLD.minZ + iz * this.cellZ;
        const h = this.heights[index];

        const left = this.getHeightAtIndex(ix - 1, iz);
        const right = this.getHeightAtIndex(ix + 1, iz);
        const back = this.getHeightAtIndex(ix, iz - 1);
        const front = this.getHeightAtIndex(ix, iz + 1);
        const slope = Math.hypot((right - left) / (this.cellX * 2), (front - back) / (this.cellZ * 2));

        const patch = fbm2D(this.noise, x * 0.065 + 40, z * 0.065 - 21, 3) * 0.5 + 0.5;
        const dryness = clamp(fbm2D(this.smallNoise, x * 0.035 + 4, z * 0.04 + 18, 2) * 0.5 + 0.5, 0, 1);

        temp.copy(grassLow).lerp(grassHigh, clamp(patch * 1.3, 0, 1));
        temp.lerp(grassDry, smoothstep(0.58, 0.9, dryness) * 0.45);
        const steep = smoothstep(0.72, 1.65, slope);
        rockTemp.copy(dirt).lerp(rock, smoothstep(0.2, 1.05, slope));
        temp.lerp(rockTemp, steep * 0.82);
        temp.lerp(rock, smoothstep(14.2, 17.2, h) * 0.38);

        const cavity = clamp((7.2 - h) * 0.06, 0, 0.15);
        temp.multiplyScalar(0.9 + patch * 0.15 - cavity);
        temp.multiplyScalar(0.92 + (this.smallNoise(x * 0.32, z * 0.32) * 0.5 + 0.5) * 0.14);

        const packed = this.built[index];
        if (packed > 0.001) {
          rockTemp.copy(COLOR.built).lerp(rock, patch * 0.35);
          temp.lerp(rockTemp, clamp(packed, 0, 1) * 0.92);
        }

        const burn = this.scorch[index];
        if (burn > 0.001) {
          const burnColor = scorch.clone().lerp(ash, patch * 0.5);
          temp.lerp(burnColor, clamp(burn, 0, 1) * 0.94);
        }

        colors[offset] = temp.r;
        colors[offset + 1] = temp.g;
        colors[offset + 2] = temp.b;
      }
    }
    this.colorAttribute.needsUpdate = true;
  }

  updateGeometry({ recolor = true } = {}) {
    const positions = this.positionAttribute.array;
    for (let iz = 0; iz < this.verticesZ; iz += 1) {
      for (let ix = 0; ix < this.verticesX; ix += 1) {
        const index = this.getVertexIndex(ix, iz);
        positions[index * 3 + 1] = this.heights[index];
      }
    }
    this.positionAttribute.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.normalAttribute = this.geometry.getAttribute('normal');
    this.normalAttribute.setUsage(THREE.DynamicDrawUsage);
    if (recolor) this.computeVertexColors();
    this.geometry.computeBoundingSphere();
  }

  /**
   * Carves a crater, adds a scorched rim and marks nearby vertices dirty.
   * Returns the world-space crater centre on the surface.
   */
  carveCrater(point, radius, depth, { run = 0, heading = { x: 1, z: 0 }, flatBottom = 0, rim = true } = {}) {
    const safeRadius = Math.max(TERRAIN.minDeformationRadius, radius);
    const profile = TERRAIN.crater;
    const scorchRadius = safeRadius * profile.scorchRadiusScale;
    const endX = point.x + heading.x * run;
    const endZ = point.z + heading.z * run;
    const minX = Math.min(point.x, endX) - scorchRadius;
    const maxX = Math.max(point.x, endX) + scorchRadius;
    const minZ = Math.min(point.z, endZ) - scorchRadius;
    const maxZ = Math.max(point.z, endZ) + scorchRadius;

    const ixStart = clamp(Math.floor((minX - WORLD.minX) / this.cellX), 0, this.verticesX - 1);
    const ixEnd = clamp(Math.ceil((maxX - WORLD.minX) / this.cellX), 0, this.verticesX - 1);
    const izStart = clamp(Math.floor((minZ - WORLD.minZ) / this.cellZ), 0, this.verticesZ - 1);
    const izEnd = clamp(Math.ceil((maxZ - WORLD.minZ) / this.cellZ), 0, this.verticesZ - 1);

    for (let iz = izStart; iz <= izEnd; iz += 1) {
      for (let ix = ixStart; ix <= ixEnd; ix += 1) {
        const index = this.getVertexIndex(ix, iz);
        const x = WORLD.minX + ix * this.cellX;
        const z = WORLD.minZ + iz * this.cellZ;
        const along = clamp((x - point.x) * heading.x + (z - point.z) * heading.z, 0, run);
        const distance = Math.hypot(x - point.x - heading.x * along, z - point.z - heading.z * along);

        if (distance < safeRadius) {
          const cut = flatBottom > 0
            ? 1 - smoothstep(safeRadius * flatBottom, safeRadius, distance)
            : Math.pow(1 - distance / safeRadius, profile.falloff);
          const offset = (distance - safeRadius * profile.innerRimCenter) / (safeRadius * profile.innerRimWidth);
          const raisedRim = rim ? Math.exp(-Math.pow(offset, 2)) * depth * profile.innerRimHeight : 0;
          this.heights[index] = Math.max(TERRAIN.floor, this.heights[index] - depth * cut + raisedRim);
          if (!rim) this.built[index] *= 1 - cut;
        } else if (rim && distance < safeRadius * profile.outerRimRadius) {
          const offset = (distance - safeRadius * profile.outerRimCenter) / (safeRadius * profile.outerRimWidth);
          this.heights[index] += Math.exp(-Math.pow(offset, 2)) * depth * profile.outerRimHeight;
        }

        if (distance < scorchRadius) {
          const burn = smoothstep(scorchRadius, safeRadius * 0.3, distance);
          this.scorch[index] = Math.max(this.scorch[index], burn * 0.95);
        }
      }
    }

    const wallRemoved = this.volume?.clearWalls({ ...point, y: point.y ?? this.heightAt(point.x, point.z) }, safeRadius);
    this.craterCount += 1;
    this.revision += 1;
    this.updateGeometry();
    if (wallRemoved || this.volume?.columns.size) this.updateVolumeGeometry();
    return { x: point.x, y: this.heightAt(point.x, point.z), z: point.z };
  }

  reset() {
    if (this.volume) {
      this.volume.columns.clear();
      this.volume.walls = [];
      this.setCutaway(false);
    }
    this.heights.set(this.baseHeights);
    this.scorch.fill(0);
    this.built.fill(0);
    this.craterCount = 0;
    this.moundCount = 0;
    this.revision += 1;
    this.updateGeometry();
    this.updateVolumeGeometry();
  }

  /**
   * Raises a mound of packed earth: the counterpart of carveCrater, just as
   * local (a 1.45 r skirt against its 1.55 r scorch window). A mound only ever
   * touches `heights`, never
   * `baseHeights`, so a fresh battle starts on the pristine heightfield, and it
   * bumps `moundCount` instead of `craterCount` (craters are counted by the
   * stats panel and by the e2e checks).
   */
  addMound(point, radius, height, { material = 1, chevron, heading = { x: 1, z: 0 } } = {}) {
    const safeRadius = Math.max(TERRAIN.minDeformationRadius, radius);
    const profile = TERRAIN.mound;
    const skirtRadius = safeRadius * profile.skirtRadiusScale;
    const reach = skirtRadius + (chevron ? Math.hypot(chevron.run, chevron.spread) : 0);
    const minX = point.x - reach;
    const maxX = point.x + reach;
    const minZ = point.z - reach;
    const maxZ = point.z + reach;
    const distanceToShape = (x, z) => {
      const dx = x - point.x;
      const dz = z - point.z;
      if (!chevron) return Math.hypot(dx, dz);
      // Reflect across the heading to use the same segment for both arms.
      const forward = dx * heading.x + dz * heading.z;
      const lateral = Math.abs(-dx * heading.z + dz * heading.x);
      const { run, spread } = chevron;
      const t = clamp((forward * run + lateral * spread) / (run ** 2 + spread ** 2), 0, 1);
      return Math.hypot(forward - run * t, lateral - spread * t);
    };

    const ixStart = clamp(Math.floor((minX - WORLD.minX) / this.cellX), 0, this.verticesX - 1);
    const ixEnd = clamp(Math.ceil((maxX - WORLD.minX) / this.cellX), 0, this.verticesX - 1);
    const izStart = clamp(Math.floor((minZ - WORLD.minZ) / this.cellZ), 0, this.verticesZ - 1);
    const izEnd = clamp(Math.ceil((maxZ - WORLD.minZ) / this.cellZ), 0, this.verticesZ - 1);

    const affectedVoids = [];
    for (const [key, intervals] of this.volume?.columns ?? []) {
      const cell = this.volume.center(...key.split(',').map(Number));
      if (distanceToShape(cell.x, cell.z) >= skirtRadius) continue;
      affectedVoids.push({ key, intervals, cell, before: this.heightAt(cell.x, cell.z) });
    }
    let raised = 0;
    for (let iz = izStart; iz <= izEnd; iz += 1) {
      for (let ix = ixStart; ix <= ixEnd; ix += 1) {
        const index = this.getVertexIndex(ix, iz);
        const x = WORLD.minX + ix * this.cellX;
        const z = WORLD.minZ + iz * this.cellZ;
        const distance = distanceToShape(x, z);
        const before = this.heights[index];

        if (distance < safeRadius) {
          // A broad top with a domed crown: the mesh has a single layer, so a
          // wall must read as a steep slope rather than a spike.
          const falloff = Math.pow(clamp(1 - distance / safeRadius, 0, 1), profile.falloff);
          const crown = Math.cos((distance / safeRadius) * Math.PI) * profile.crownHeight + profile.crownBase;
          this.heights[index] = Math.min(
            TERRAIN.ceiling,
            this.heights[index] + height * falloff * crown,
          );
          this.built[index] = Math.max(this.built[index], clamp(falloff * 1.4, 0, 1) * material);
        } else {
          // The vertex window is a square around a round mound, so corner
          // vertices land outside the skirt: their tail has to be clamped to
          // zero. `Math.pow` of a negative base is NaN, and one NaN vertex
          // would take the whole surface patch and every height query with it.
          const tail = Math.pow(clamp(1 - (distance - safeRadius) / (skirtRadius - safeRadius), 0, 1), profile.skirtFalloff);
          this.heights[index] = Math.min(TERRAIN.ceiling, this.heights[index] + height * tail * profile.skirtHeight);
          this.built[index] = Math.max(this.built[index], tail * 0.5 * material);
        }

        if (this.heights[index] !== before) raised += 1;
      }
    }

    for (const { key, intervals, cell, before } of affectedVoids) {
      const next = subtract(intervals, before, this.heightAt(cell.x, cell.z));
      if (next.length > 0) this.volume.columns.set(key, next);
      else this.volume.columns.delete(key);
    }
    this.moundCount += 1;
    this.revision += 1;
    this.updateGeometry();
    if (this.volume?.columns.size || affectedVoids.length) this.updateVolumeGeometry();
    return {
      x: point.x,
      y: this.heightAt(point.x, point.z),
      z: point.z,
      radius: safeRadius,
      height,
      raised,
    };
  }

  dispose() {
    this.volume.columns.clear();
    this.volume.walls = [];
    this.updateVolumeGeometry();
    this.geometry?.dispose();
    this.material?.map?.dispose();
    this.material?.dispose();
    this.skirt?.geometry.dispose();
    this.skirt?.material.dispose();
    this.scene.remove(this.group);
  }
}
