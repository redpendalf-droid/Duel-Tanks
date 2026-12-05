import * as THREE from 'three';
import { WORLD } from '../core/GameConfig.js';
import { mulberry32 } from '../core/MathUtils.js';

const dummy = new THREE.Object3D();

function randomPoint(random, minX = WORLD.minX + 5, maxX = WORLD.maxX - 5) {
  return minX + random() * (maxX - minX);
}

/**
 * Instanced scenery that reacts to artillery strikes. Each record keeps its
 * base transform so resetting a battle restores the original environment.
 */
export class Scenery {
  constructor(scene, terrain, { seed = 5501 } = {}) {
    this.scene = scene;
    this.terrain = terrain;
    this.random = mulberry32(seed);
    this.group = new THREE.Group();
    this.group.name = 'Scenery';
    this.scene.add(this.group);

    this.records = {
      trees: [],
      rocks: [],
      bushes: [],
      grass: [],
    };

    this.buildTrees();
    this.buildRocks();
    this.buildBushes();
    this.buildGrass();
    this.buildForeground();
    this.buildForegroundVegetation();
  }

  isNearTank(x, z, radius = 9) {
    return (
      Math.hypot(x + WORLD.tankX, z) < radius || Math.hypot(x - WORLD.tankX, z) < radius
    );
  }

  pickGroundPoint({ minZ = -22, maxZ = 15, avoidCenter = false } = {}) {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const x = randomPoint(this.random, -70, 70);
      let z = minZ + this.random() * (maxZ - minZ);
      if (avoidCenter) {
        z = -23 + this.random() * 13;
      }
      if (this.isNearTank(x, z)) continue;
      if (Math.abs(x) < 20 && z > 7) continue;
      if (Math.abs(x) > 65) continue;
      return { x, z, y: this.terrain.heightAt(x, z) };
    }
    return { x: -58, z: -15, y: this.terrain.heightAt(-58, -15) };
  }

  buildTrees() {
    const count = 46;
    const trunkGeometry = new THREE.CylinderGeometry(0.17, 0.3, 3.25, 7, 1);
    const foliageGeometry = new THREE.ConeGeometry(1, 2.1, 7, 1);
    const trunkMaterial = new THREE.MeshStandardMaterial({
      color: 0x3f3223,
      roughness: 0.96,
      metalness: 0,
    });
    const foliageMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.82,
      metalness: 0,
      flatShading: true,
    });

    const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, count);
    const lower = new THREE.InstancedMesh(foliageGeometry, foliageMaterial, count);
    const middle = new THREE.InstancedMesh(foliageGeometry, foliageMaterial, count);
    const upper = new THREE.InstancedMesh(foliageGeometry, foliageMaterial, count);
    const layers = [trunks, lower, middle, upper];
    for (const layer of layers) {
      layer.castShadow = true;
      layer.receiveShadow = true;
      layer.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(layer);
    }

    const palette = [0x435a32, 0x506838, 0x3d5230, 0x5b6c3c, 0x465c36];
    let index = 0;
    while (index < count) {
      const point = this.pickGroundPoint({ minZ: -24, maxZ: 10, avoidCenter: this.random() > 0.42 });
      if (Math.abs(point.x) < 9) continue;
      const scale = 0.75 + this.random() * 0.75;
      const rotation = this.random() * Math.PI * 2;
      const tree = {
        type: 'tree',
        x: point.x,
        z: point.z,
        y: point.y,
        scale,
        rotation,
        index,
        active: true,
      };

      dummy.position.set(point.x, point.y + 1.65 * scale, point.z);
      dummy.rotation.set(0, rotation, 0);
      dummy.scale.set(scale, scale, scale);
      dummy.updateMatrix();
      trunks.setMatrixAt(index, dummy.matrix);

      const layerSettings = [
        { mesh: lower, offset: 2.15, size: 1.8 },
        { mesh: middle, offset: 3.55, size: 1.32 },
        { mesh: upper, offset: 4.7, size: 0.82 },
      ];
      for (const setting of layerSettings) {
        dummy.position.set(point.x, point.y + setting.offset * scale, point.z);
        dummy.rotation.set(0, rotation + setting.offset, 0);
        dummy.scale.set(setting.size * scale, setting.size * scale, setting.size * scale);
        dummy.updateMatrix();
        setting.mesh.setMatrixAt(index, dummy.matrix);
      }

      const color = new THREE.Color(palette[Math.floor(this.random() * palette.length)]);
      color.offsetHSL((this.random() - 0.5) * 0.03, (this.random() - 0.5) * 0.1, (this.random() - 0.5) * 0.06);
      lower.setColorAt(index, color);
      middle.setColorAt(index, color);
      upper.setColorAt(index, color);

      tree.meshes = layers;
      this.records.trees.push(tree);
      index += 1;
    }

    for (const layer of layers) {
      layer.instanceMatrix.needsUpdate = true;
      if (layer.instanceColor) layer.instanceColor.needsUpdate = true;
    }
    this.trees = layers;
  }

  buildRocks() {
    const count = 48;
    const geometry = new THREE.DodecahedronGeometry(1, 0);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.03,
      flatShading: true,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(mesh);

    for (let i = 0; i < count; i += 1) {
      const point = this.pickGroundPoint({ minZ: -23, maxZ: 19 });
      const scale = 0.35 + this.random() * 1.3;
      const record = {
        type: 'rock',
        x: point.x,
        z: point.z,
        y: point.y,
        scale,
        rotation: this.random() * Math.PI,
        index: i,
        mesh,
        active: true,
      };
      dummy.position.set(point.x, point.y + scale * 0.32, point.z);
      dummy.rotation.set(this.random() * 0.7, record.rotation, this.random() * 0.5);
      dummy.scale.set(scale * (0.8 + this.random() * 0.7), scale * 0.75, scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      const color = new THREE.Color(0x726b56).offsetHSL(0, (this.random() - 0.5) * 0.1, (this.random() - 0.5) * 0.12);
      mesh.setColorAt(i, color);
      this.records.rocks.push(record);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.rocks = mesh;
  }

  buildBushes() {
    const count = 74;
    const geometry = new THREE.IcosahedronGeometry(0.82, 1);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0,
      flatShading: true,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(mesh);

    for (let i = 0; i < count; i += 1) {
      const point = this.pickGroundPoint({ minZ: -23, maxZ: 17 });
      const scale = 0.45 + this.random() * 1.0;
      const record = {
        type: 'bush',
        x: point.x,
        z: point.z,
        y: point.y,
        scale,
        rotation: this.random() * Math.PI,
        index: i,
        mesh,
        active: true,
      };
      dummy.position.set(point.x, point.y + scale * 0.38, point.z);
      dummy.rotation.set(0, record.rotation, 0);
      dummy.scale.set(scale * 1.4, scale * 0.65, scale * 1.2);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      const color = new THREE.Color(0x52633b).offsetHSL((this.random() - 0.5) * 0.04, 0, (this.random() - 0.5) * 0.12);
      mesh.setColorAt(i, color);
      this.records.bushes.push(record);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.bushes = mesh;
  }

  buildGrass() {
    const bladeGeometry = new THREE.BufferGeometry();
    const positions = [];
    const blades = 3;
    for (let i = 0; i < blades; i += 1) {
      const angle = (i / blades) * Math.PI;
      const dx = Math.cos(angle) * 0.07;
      const dz = Math.sin(angle) * 0.07;
      const leanX = Math.cos(angle + 0.7) * 0.2;
      const leanZ = Math.sin(angle + 0.7) * 0.2;
      positions.push(-dx, 0, -dz);
      positions.push(dx, 0, dz);
      positions.push(leanX, 0.72 + i * 0.12, leanZ);
    }
    bladeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    bladeGeometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const count = 2600;
    const mesh = new THREE.InstancedMesh(bladeGeometry, material, count);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(mesh);

    const colors = [0x6e833e, 0x7f8e49, 0x5f7435, 0x8a8a4b, 0x536a33];
    for (let i = 0; i < count; i += 1) {
      let x = randomPoint(this.random, -72, 72);
      let z = -27 + this.random() * 51;
      if (this.isNearTank(x, z, 6.7)) {
        i -= 1;
        continue;
      }
      const y = this.terrain.heightAt(x, z);
      const scale = 0.55 + this.random() * 1.25;
      const record = {
        type: 'grass',
        x,
        z,
        y,
        scale,
        rotation: this.random() * Math.PI,
        index: i,
        mesh,
        active: true,
      };
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, record.rotation, 0);
      dummy.scale.set(scale, scale, scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      const color = new THREE.Color(colors[Math.floor(this.random() * colors.length)]);
      color.offsetHSL(0, 0, (this.random() - 0.5) * 0.08);
      mesh.setColorAt(i, color);
      this.records.grass.push(record);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.grass = mesh;
  }

  buildForeground() {
    const material = new THREE.MeshStandardMaterial({
      color: 0x1e261c,
      roughness: 1,
      metalness: 0,
      flatShading: true,
    });
    const grassMaterial = new THREE.MeshStandardMaterial({
      color: 0x202b1c,
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const rockGeometry = new THREE.DodecahedronGeometry(1, 0);
    const foreground = new THREE.Group();
    foreground.name = 'ForegroundSilhouettes';
    this.foreground = foreground;
    this.group.add(foreground);

    const placements = [
      { x: -63, z: 38, s: 2.2 },
      { x: 64, z: 41, s: 1.9 },
      { x: -50, z: 49, s: 1.1 },
      { x: 52, z: 34, s: 0.85 },
    ];
    for (const placement of placements) {
      const mesh = new THREE.Mesh(rockGeometry, material);
      const y = this.terrain.foregroundHeightAt(placement.x, placement.z);
      mesh.position.set(placement.x, y + placement.s * 0.18, placement.z);
      mesh.scale.set(placement.s, placement.s * 0.55, placement.s);
      mesh.rotation.set(this.random(), this.random() * Math.PI, this.random() * 0.3);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      foreground.add(mesh);
    }

    for (let i = 0; i < 22; i += 1) {
      const blade = new THREE.Mesh(
        new THREE.ConeGeometry(0.12 + this.random() * 0.1, 1.8 + this.random() * 2.2, 3),
        grassMaterial,
      );
      const side = i % 2 === 0 ? -1 : 1;
      const x = side * (45 + this.random() * 28);
      const z = 33 + this.random() * 18;
      blade.position.set(x, this.terrain.foregroundHeightAt(x, z), z);
      blade.rotation.z = (this.random() - 0.5) * 0.5;
      blade.castShadow = false;
      foreground.add(blade);
    }
  }

  buildForegroundVegetation() {
    if (!this.grass) return;
    const count = 760;
    const mesh = new THREE.InstancedMesh(this.grass.geometry, this.grass.material, count);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(mesh);

    const colors = [0x63783a, 0x748545, 0x586d33, 0x80864a, 0x4d6330];
    for (let i = 0; i < count; i += 1) {
      const x = randomPoint(this.random, -74, 74);
      const z = 31 + this.random() * 27;
      const y = this.terrain.foregroundHeightAt(x, z);
      const scale = 0.55 + this.random() * 1.15;
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, this.random() * Math.PI, 0);
      dummy.scale.set(scale, scale, scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      const color = new THREE.Color(colors[Math.floor(this.random() * colors.length)]);
      color.offsetHSL(0, 0, (this.random() - 0.5) * 0.09);
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.foregroundGrass = mesh;
  }

  hideRecord(record) {
    if (!record.active) return false;
    record.active = false;
    dummy.position.set(record.x, record.y - 20, record.z);
    dummy.rotation.set(0, record.rotation ?? 0, 0);
    dummy.scale.set(0.001, 0.001, 0.001);
    dummy.updateMatrix();
    if (record.meshes) {
      for (const mesh of record.meshes) {
        mesh.setMatrixAt(record.index, dummy.matrix);
        mesh.instanceMatrix.needsUpdate = true;
      }
    } else {
      record.mesh.setMatrixAt(record.index, dummy.matrix);
      record.mesh.instanceMatrix.needsUpdate = true;
    }
    return true;
  }

  onExplosion(point, radius) {
    let destroyed = 0;
    const killRadius = radius * 1.18;
    for (const records of Object.values(this.records)) {
      for (const record of records) {
        if (!record.active) continue;
        if (Math.hypot(record.x - point.x, record.z - point.z) <= killRadius) {
          if (this.hideRecord(record)) destroyed += 1;
        }
      }
    }
    return destroyed;
  }

  reset() {
    for (const records of Object.values(this.records)) {
      for (const record of records) {
        const scale = record.scale;
        if (record.type === 'tree') {
          const layerSettings = [
            { mesh: record.meshes[0], offset: 1.65, size: 1 },
            { mesh: record.meshes[1], offset: 2.15, size: 1.8 },
            { mesh: record.meshes[2], offset: 3.55, size: 1.32 },
            { mesh: record.meshes[3], offset: 4.7, size: 0.82 },
          ];
          for (const setting of layerSettings) {
            dummy.position.set(record.x, record.y + setting.offset * scale, record.z);
            dummy.rotation.set(0, record.rotation + (setting.offset > 2 ? setting.offset : 0), 0);
            dummy.scale.set(setting.size * scale, setting.size * scale, setting.size * scale);
            dummy.updateMatrix();
            setting.mesh.setMatrixAt(record.index, dummy.matrix);
            setting.mesh.instanceMatrix.needsUpdate = true;
          }
        } else {
          dummy.position.set(record.x, record.y + (record.type === 'grass' ? 0 : scale * 0.32), record.z);
          dummy.rotation.set(0, record.rotation ?? 0, 0);
          dummy.scale.set(
            record.type === 'bush' ? scale * 1.4 : scale,
            record.type === 'bush' ? scale * 0.65 : scale,
            record.type === 'bush' ? scale * 1.2 : scale,
          );
          if (record.type === 'rock') {
            dummy.scale.set(scale * 0.9, scale * 0.75, scale);
            dummy.position.y = record.y + scale * 0.32;
          }
          if (record.type === 'grass') {
            dummy.position.y = record.y;
            dummy.scale.set(scale, scale, scale);
          }
          dummy.updateMatrix();
          record.mesh.setMatrixAt(record.index, dummy.matrix);
          record.mesh.instanceMatrix.needsUpdate = true;
        }
        record.active = true;
      }
    }
  }

  dispose() {
    this.scene.remove(this.group);
    this.group.traverse((child) => {
      child.geometry?.dispose();
      child.material?.dispose();
    });
  }
}
