import { TERRAIN, WORLD } from '../core/GameConfig.js';

const { floor, volume } = TERRAIN;

function union(intervals, low, high) {
  const result = [];
  for (const [a, b] of intervals) {
    if (b < low) result.push([a, b]);
    else if (a > high) {
      result.push([low, high]);
      low = a;
      high = b;
    } else {
      low = Math.min(low, a);
      high = Math.max(high, b);
    }
  }
  result.push([low, high]);
  return result;
}

export function subtract(intervals, low, high) {
  return intervals.flatMap(([a, b]) => {
    if (a >= high || b <= low) return [[a, b]];
    const result = [];
    if (a < low) result.push([a, low]);
    if (b > high) result.push([high, b]);
    return result;
  });
}

function boxEntry(from, to, box) {
  let low = 0;
  let high = 1;
  for (const axis of ['x', 'y', 'z']) {
    const delta = to[axis] - from[axis];
    if (delta === 0) {
      if (from[axis] < box.min[axis] || from[axis] > box.max[axis]) return null;
      continue;
    }
    const a = (box.min[axis] - from[axis]) / delta;
    const b = (box.max[axis] - from[axis]) / delta;
    low = Math.max(low, Math.min(a, b));
    high = Math.min(high, Math.max(a, b));
    if (low > high) return null;
  }
  return low;
}

/** Empty vertical intervals on the same horizontal grid as the terrain mesh. */
export class TerrainVolume {
  constructor({ surface, cellX, cellZ }) {
    this.surface = surface;
    this.cellX = cellX;
    this.cellZ = cellZ;
    this.columns = new Map();
    this.walls = [];
  }

  indices(x, z) {
    return [Math.floor((x - WORLD.minX) / this.cellX), Math.floor((z - WORLD.minZ) / this.cellZ)];
  }

  center(ix, iz) {
    return { x: WORLD.minX + (ix + 0.5) * this.cellX, z: WORLD.minZ + (iz + 0.5) * this.cellZ };
  }

  intervals(ix, iz) {
    return this.columns.get(`${ix},${iz}`) ?? [];
  }

  voids(x, z) {
    return this.intervals(...this.indices(x, z));
  }

  isVoid(x, y, z) {
    return this.voids(x, z).some(([low, high]) => y > low && y < high);
  }

  wallAt(x, y, z) {
    return this.walls.find(({ min, max }) => x >= min.x && x <= max.x && y >= min.y && y <= max.y && z >= min.z && z <= max.z);
  }

  isSolid(x, y, z, clearance = 0) {
    return Boolean(this.wallAt(x, y, z)) || (y <= this.surface(x, z) + clearance && !this.isVoid(x, y, z));
  }

  /** Each stamp cuts a rounded footprint with a level floor and ceiling. */
  carveTunnel(path, radius, { height = radius * 2, followFloor = false } = {}) {
    if (path.length === 0 || radius <= 0 || height <= 0) return false;
    let changed = false;
    const floors = new Map();
    const stamp = (x, y, z) => {
      const [ix0, iz0] = this.indices(x - radius, z - radius);
      const [ix1, iz1] = this.indices(x + radius, z + radius);
      const low = Math.max(floor, y - height / 2);
      const high = y + height / 2;
      if (high <= low) return;
      for (let ix = Math.max(0, ix0); ix <= Math.min(WORLD.terrainXSegments - 1, ix1); ix += 1) {
        for (let iz = Math.max(0, iz0); iz <= Math.min(WORLD.terrainZSegments - 1, iz1); iz += 1) {
          const cell = this.center(ix, iz);
          if (Math.hypot(cell.x - x, cell.z - z) > radius || this.surface(cell.x, cell.z) < low) continue;
          const key = `${ix},${iz}`;
          if (followFloor) floors.set(key, Math.min(floors.get(key) ?? Infinity, low));
          else this.columns.set(key, union(this.columns.get(key) ?? [], low, high));
          changed = true;
        }
      }
    };
    stamp(path[0].x, path[0].y, path[0].z);
    for (let i = 1; i < path.length; i += 1) {
      const a = path[i - 1];
      const b = path[i];
      const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / volume.sampleSpacing);
      for (let j = 1; j <= steps; j += 1) {
        const t = j / steps;
        stamp(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
      }
    }
    for (const [key, low] of floors) {
      this.columns.set(key, union(this.columns.get(key) ?? [], low, low + height));
    }
    return changed;
  }

  raiseWall(x, z, height, thickness, width) {
    if (Math.min(height, thickness, width) <= 0) return null;
    const base = Math.min(this.surface(x, z - width / 2), this.surface(x, z), this.surface(x, z + width / 2));
    const wall = {
      min: { x: x - thickness / 2, y: base, z: z - width / 2 },
      max: { x: x + thickness / 2, y: this.surface(x, z) + height, z: z + width / 2 },
    };
    this.walls.push(wall);
    return wall;
  }

  collapse(point, radius) {
    let changed = false;
    for (const [key, intervals] of this.columns) {
      const cell = this.center(...key.split(',').map(Number));
      const distance = Math.hypot(cell.x - point.x, cell.z - point.z);
      if (distance >= radius) continue;
      const halfHeight = Math.sqrt(radius ** 2 - distance ** 2);
      const next = subtract(intervals, point.y - halfHeight, point.y + halfHeight);
      if (next.length === 0) this.columns.delete(key);
      else this.columns.set(key, next);
      changed = true;
    }
    return changed;
  }

  breachWalls(path) {
    const count = this.walls.length;
    this.walls = this.walls.filter((wall) => !path.slice(1).some((point, i) => boxEntry(path[i], point, wall) !== null));
    return this.walls.length !== count;
  }

  clearWalls(point, radius) {
    const count = this.walls.length;
    this.walls = this.walls.filter(({ min, max }) => {
      const distance = Math.hypot(...['x', 'y', 'z'].map((axis) => Math.max(min[axis] - point[axis], point[axis] - max[axis], 0)));
      return distance > radius;
    });
    return count !== this.walls.length;
  }

  firstWallHit(from, to) {
    let first = null;
    for (const wall of this.walls) {
      const t = boxEntry(from, to, wall);
      if (t !== null && (first === null || t < first)) first = t;
    }
    return first;
  }
}
