import * as THREE from 'three';
import { PREVIEW } from '../core/GameConfig.js';
import { clamp } from '../core/MathUtils.js';

const UP = new THREE.Vector3(0, 1, 0);
const _normal = new THREE.Vector3();

function decimate(points, maxPoints = 180) {
  if (!points || points.length === 0) return [];
  if (points.length <= maxPoints) return points;
  const step = Math.ceil(points.length / maxPoints);
  const result = [];
  for (let i = 0; i < points.length; i += step) result.push(points[i]);
  if (result[result.length - 1] !== points[points.length - 1]) result.push(points[points.length - 1]);
  return result;
}

/**
 * Holographic firing solution overlay. Uses the exact prediction produced by
 * the shared ballistics simulation, including cluster bomblet paths.
 */
export class TrajectoryPreview {
  constructor(scene, terrain) {
    this.scene = scene;
    this.terrain = terrain;
    this.group = new THREE.Group();
    this.group.name = 'TrajectoryPreview';
    this.group.visible = false;
    this.scene.add(this.group);

    this.color = new THREE.Color(0x7bf0d6);
    this.elapsed = 0;
    this.markerPulse = 1;

    this.paths = [];
    for (let i = 0; i < PREVIEW.pathPool; i += 1) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(180 * 3), 3));
      const material = new THREE.LineDashedMaterial({
        color: this.color,
        dashSize: 0.7,
        gapSize: 0.55,
        transparent: true,
        opacity: i === 0 ? 0.5 : 0.22,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      const line = new THREE.Line(geometry, material);
      line.frustumCulled = false;
      line.renderOrder = 20;
      this.group.add(line);
      this.paths.push(line);
    }

    const dotGeometry = new THREE.BufferGeometry();
    dotGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(240 * 3), 3));
    this.dotMaterial = new THREE.PointsMaterial({
      color: this.color,
      size: 0.24,
      map: this.createDotTexture(),
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
      toneMapped: false,
    });
    this.dots = new THREE.Points(dotGeometry, this.dotMaterial);
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 21;
    this.group.add(this.dots);

    this.ringGeometry = new THREE.RingGeometry(0.62, 0.84, 40, 1);
    this.beamGeometry = new THREE.CylinderGeometry(0.035, 0.035, 3.2, 6, 1, true);

    this.markerGroup = new THREE.Group();
    this.group.add(this.markerGroup);
    this.markers = [];
    this.createMarkerPool(PREVIEW.markerPool);

    this.splitMarker = this.createSplitMarker();
    this.group.add(this.splitMarker);
  }

  createDotTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.9)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  createMarkerPool(count) {
    for (let i = 0; i < count; i += 1) {
      const marker = new THREE.Group();
      const ringMaterial = new THREE.MeshBasicMaterial({
        color: this.color,
        transparent: true,
        opacity: 0.75,
        depthTest: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const ring = new THREE.Mesh(this.ringGeometry, ringMaterial);
      marker.add(ring);

      const beamMaterial = new THREE.MeshBasicMaterial({
        color: this.color,
        transparent: true,
        opacity: 0.35,
        depthTest: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const beam = new THREE.Mesh(this.beamGeometry, beamMaterial);
      beam.position.y = 1.6;
      marker.add(beam);

      const coreMaterial = new THREE.SpriteMaterial({
        color: this.color,
        transparent: true,
        opacity: 0.5,
        depthTest: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        map: this.dotMaterial.map,
        toneMapped: false,
      });
      const core = new THREE.Sprite(coreMaterial);
      core.scale.set(2.2, 2.2, 1);
      core.position.y = 0.2;
      marker.add(core);

      marker.visible = false;
      marker.userData = { ring, beam, core };
      this.markerGroup.add(marker);
      this.markers.push(marker);
    }
  }

  createSplitMarker() {
    const group = new THREE.Group();
    const material = new THREE.MeshBasicMaterial({
      color: 0x9bf6e1,
      transparent: true,
      opacity: 0.8,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      wireframe: true,
      toneMapped: false,
    });
    const octahedron = new THREE.Mesh(new THREE.OctahedronGeometry(0.72, 0), material);
    group.add(octahedron);
    const ringMaterial = material.clone();
    ringMaterial.opacity = 0.36;
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.16, 32), ringMaterial);
    ring.rotation.x = Math.PI / 2;
    group.add(ring);
    group.visible = false;
    group.userData = { octahedron, ring };
    return group;
  }

  setColor(color) {
    this.color.set(color);
    for (const path of this.paths) path.material.color.set(color);
    this.dotMaterial.color.set(color);
    for (const marker of this.markers) {
      marker.userData.ring.material.color.set(color);
      marker.userData.beam.material.color.set(color);
      marker.userData.core.material.color.set(color);
    }
    this.splitMarker.userData.octahedron.material.color.set(color);
    this.splitMarker.userData.ring.material.color.set(color);
  }

  assignPath(line, points) {
    const positions = line.geometry.getAttribute('position');
    const path = decimate(points, 180);
    const max = Math.min(path.length, positions.count);
    for (let i = 0; i < max; i += 1) {
      positions.setXYZ(i, path[i].x, path[i].y, path[i].z);
    }
    positions.needsUpdate = true;
    line.geometry.setDrawRange(0, max);
    if (max > 1) {
      line.computeLineDistances();
      line.material.opacity = 0.42;
      line.visible = true;
    } else {
      line.visible = false;
    }
    return path;
  }

  showPrediction(prediction, { color = 0x7bf0d6, ammo = null } = {}) {
    if (!prediction) {
      this.hide();
      return;
    }
    this.setColor(color);
    this.group.visible = true;
    this.lastPrediction = prediction;
    const mainPath = prediction.trajectory ?? [];
    this.assignPath(this.paths[0], mainPath);

    for (let i = 1; i < this.paths.length; i += 1) this.paths[i].visible = false;

    const extraPaths = [...(prediction.additionalPaths ?? []), ...(prediction.bombletPaths ?? [])];
    if (extraPaths.length) {
      extraPaths.forEach((entry, index) => {
        const path = this.paths[index + 1];
        if (!path) return;
        this.assignPath(path, entry.trajectory);
        path.material.opacity = 0.23;
        path.visible = true;
      });
    }

    const mainPoints = decimate(mainPath, 110);
    const dotPositions = this.dots.geometry.getAttribute('position');
    for (let i = 0; i < dotPositions.count; i += 1) {
      const point = mainPoints[i];
      if (point) dotPositions.setXYZ(i, point.x, point.y, point.z);
      else dotPositions.setXYZ(i, 0, -1000, 0);
    }
    this.dots.geometry.setDrawRange(0, Math.min(dotPositions.count, mainPoints.length));
    dotPositions.needsUpdate = true;
    this.dotMaterial.opacity = 0.88;

    let markerIndex = 0;
    for (const marker of this.markers) marker.visible = false;
    const impacts = prediction.impacts ?? [];
    for (const impact of impacts) {
      const marker = this.markers[markerIndex];
      if (!marker) break;
      markerIndex += 1;
      marker.visible = true;
      const isTerrain = impact.type === 'terrain';
      const groundY = isTerrain ? impact.point.y : impact.point.y;
      marker.position.set(impact.point.x, groundY + 0.08, impact.point.z);
      if (isTerrain) {
        _normal.copy(this.terrain.normalAt(impact.point.x, impact.point.z));
        marker.quaternion.setFromUnitVectors(UP, _normal);
      } else {
        marker.quaternion.identity();
      }
      const isDirect = impact.type === 'tank' && !impact.trace;
      marker.scale.setScalar(isDirect ? 1.35 : 1);
      marker.userData.ring.material.opacity = isDirect ? 0.95 : 0.65;
      marker.userData.beam.visible = isTerrain;
      marker.userData.beam.position.y = 1.6;
      marker.userData.core.visible = true;
    }

    const split = prediction.splitPoint;
    if (split) {
      this.splitMarker.visible = true;
      this.splitMarker.position.set(split.x, split.y, split.z);
    } else {
      this.splitMarker.visible = false;
    }

    this.ammo = ammo;
  }

  update(dt, elapsed) {
    this.elapsed = elapsed;
    if (!this.group.visible) return;
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4.2);
    this.markerPulse = pulse;
    for (const marker of this.markers) {
      if (!marker.visible) continue;
      marker.userData.core.material.opacity = 0.25 + pulse * 0.32;
      marker.userData.ring.material.opacity = 0.5 + pulse * 0.3;
      marker.userData.ring.rotation.z += dt * 0.5;
    }
    if (this.splitMarker.visible) {
      this.splitMarker.scale.setScalar(0.9 + pulse * 0.18);
      this.splitMarker.rotation.y += dt * 1.2;
      this.splitMarker.rotation.x += dt * 0.4;
    }
    this.dotMaterial.opacity = 0.72 + pulse * 0.18;
  }

  hide() {
    this.group.visible = false;
  }

  show() {
    this.group.visible = true;
  }

  dispose() {
    this.group.traverse((child) => {
      child.geometry?.dispose();
      if (child.material) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    });
    this.scene.remove(this.group);
  }
}
