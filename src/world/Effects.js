import * as THREE from 'three';
import { clamp } from '../core/MathUtils.js';
import { ParticleSystem } from './ParticleSystem.js';
import {
  createRadialGlowTexture,
  createScorchTexture,
  createSmokeTexture,
  createSoftCircleTexture,
} from './TextureFactory.js';

const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);
const _vector = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();

/**
 * All transient combat visuals: muzzle blasts, tracers, explosions, smoke,
 * sparks, debris, shockwaves, scorch decals and dynamic light flashes.
 */
export class Effects {
  constructor(scene, terrain, { pixelRatio = 1, height = 900, fov = 43 } = {}) {
    this.scene = scene;
    this.terrain = terrain;
    this.group = new THREE.Group();
    this.group.name = 'CombatEffects';
    this.scene.add(this.group);

    this.glowTexture = createRadialGlowTexture(128);
    this.softTexture = createSoftCircleTexture(64);
    this.smokeTexture = createSmokeTexture(128, 41);
    this.scorchTexture = createScorchTexture(128);

    this.sparks = new ParticleSystem(scene, {
      capacity: 1100,
      texture: this.glowTexture,
      blending: THREE.AdditiveBlending,
      name: 'Sparks',
    });
    this.smokeSystem = new ParticleSystem(scene, {
      capacity: 760,
      texture: this.smokeTexture,
      blending: THREE.NormalBlending,
      name: 'Smoke',
    });
    this.debris = new ParticleSystem(scene, {
      capacity: 420,
      texture: this.softTexture,
      blending: THREE.NormalBlending,
      name: 'Debris',
    });
    this.trails = new ParticleSystem(scene, {
      capacity: 800,
      texture: this.glowTexture,
      blending: THREE.AdditiveBlending,
      name: 'TracerTrails',
    });

    this.transients = [];
    this.decals = [];
    this.lights = [];
    this.setProjectionScale(height, fov, pixelRatio);

    for (let i = 0; i < 4; i += 1) {
      const light = new THREE.PointLight(0xff9a46, 0, 38, 1.8);
      light.position.set(0, 10, 0);
      this.group.add(light);
      this.lights.push({ light, age: 0, life: 0, peak: 0 });
    }
  }

  setProjectionScale(height, fov, pixelRatio) {
    this.height = height;
    this.fov = fov;
    this.pixelRatio = pixelRatio;
    const scale = height / (2 * Math.tan((fov * Math.PI) / 360));
    for (const system of [this.sparks, this.smokeSystem, this.debris, this.trails]) {
      system.setProjectionScale(scale, pixelRatio);
    }
  }

  addLight(position, color, intensity, distance = 38, duration = 0.35) {
    let slot = this.lights.find((entry) => entry.life <= 0) ?? this.lights[0];
    slot.light.position.copy(position);
    slot.light.color.set(color);
    slot.light.distance = distance;
    slot.light.intensity = intensity;
    slot.age = 0;
    slot.life = duration;
    slot.peak = intensity;
    return slot;
  }

  addTransient({
    object,
    life = 0.5,
    startScale = 1,
    endScale = 1.4,
    startOpacity = 1,
    endOpacity = 0,
    velocity = null,
    spin = 0,
    fadePower = 1,
    disposeObject = false,
  }) {
    const material = object.material;
    if (material) {
      material.transparent = true;
      material.opacity = startOpacity;
      material.depthWrite = false;
    }
    object.scale.setScalar(startScale);
    this.group.add(object);
    const transient = {
      object,
      life,
      age: 0,
      startScale,
      endScale,
      startOpacity,
      endOpacity,
      velocity: velocity ? velocity.clone() : null,
      spin,
      fadePower,
      disposeObject,
    };
    this.transients.push(transient);
    return transient;
  }

  makeFlashSprite(position, color, startScale, endScale, life, opacity = 1, additive = true) {
    const material = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      toneMapped: false,
    });
    const sprite = new THREE.Sprite(material);
    sprite.position.copy(position);
    return this.addTransient({
      object: sprite,
      life,
      startScale,
      endScale,
      startOpacity: opacity,
      endOpacity: 0,
      fadePower: 1.6,
      disposeObject: true,
    });
  }

  addSmokePuff({ position, velocity, size, endSize, life, opacity = 0.35, color = 0x4b453b, drag = 0.6, gravity = 0.3 }) {
    const system = this.smokeSystem;
    system.spawn({
      position,
      velocity,
      size,
      endSize,
      life,
      opacity,
      endOpacity: 0,
      color,
      gravity,
      drag,
      rotation: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.55,
    });
  }

  smoke({ position, velocity, size = 0.7, life = 3, opacity = 0.3, color = 0x4b453b }) {
    this.addSmokePuff({
      position,
      velocity,
      size,
      endSize: size * 3.4,
      life,
      opacity,
      color,
      drag: 0.62,
      gravity: 0.34,
    });
  }

  flame({ position, velocity, size = 0.45, life = 0.4 }) {
    this.sparks.spawn({
      position,
      velocity,
      size,
      endSize: size * 0.2,
      life,
      opacity: 0.9,
      color: Math.random() > 0.4 ? 0xff8b37 : 0xffd168,
      gravity: 1.2,
      drag: 1.1,
      rotation: Math.random() * Math.PI,
    });
  }

  muzzleFlash({ position, direction, scale = 1, color = 0xffc978 }) {
    const point = position.clone();
    const dir = direction.isVector3
      ? direction.clone().normalize()
      : new THREE.Vector3(direction.x, direction.y, direction.z).normalize();
    this.makeFlashSprite(point, color, 2.1 * scale, 5.4 * scale, 0.14, 1);
    this.makeFlashSprite(point.clone().addScaledVector(dir, 0.45), 0xfff0c5, 0.8 * scale, 2.8 * scale, 0.1, 1);

    const coneMaterial = new THREE.MeshBasicMaterial({
      color: 0xffb45b,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.45 * scale, 3.1 * scale, 9, 1, true), coneMaterial);
    cone.position.copy(point).addScaledVector(dir, 1.45 * scale);
    cone.quaternion.setFromUnitVectors(UP, dir);
    this.addTransient({
      object: cone,
      life: 0.12,
      startScale: 0.7,
      endScale: 1.4,
      startOpacity: 0.8,
      endOpacity: 0,
      disposeObject: true,
    });

    for (let i = 0; i < 24; i += 1) {
      const spread = new THREE.Vector3(
        (Math.random() - 0.5) * 2.4,
        (Math.random() - 0.5) * 2.2,
        (Math.random() - 0.5) * 2.4,
      );
      const speed = 8 + Math.random() * 26;
      this.sparks.spawn({
        position: point,
        velocity: dir.clone().multiplyScalar(speed).add(spread),
        size: 0.14 + Math.random() * 0.28,
        endSize: 0.02,
        life: 0.16 + Math.random() * 0.32,
        opacity: 0.95,
        color: Math.random() > 0.35 ? 0xffc15d : 0xfff1c6,
        gravity: -8,
        drag: 1.2,
        collide: true,
      });
    }

    for (let i = 0; i < 9; i += 1) {
      const puffOrigin = point.clone().addScaledVector(dir, Math.random() * 1.8);
      this.addSmokePuff({
        position: puffOrigin,
        velocity: new THREE.Vector3(
          dir.x * (1 + Math.random() * 2) + (Math.random() - 0.5),
          0.4 + Math.random() * 1.2,
          dir.z * (1 + Math.random() * 2) + (Math.random() - 0.5),
        ),
        size: 0.35 + Math.random() * 0.6,
        endSize: 2.4 + Math.random() * 2.4,
        life: 2.2 + Math.random() * 2.2,
        opacity: 0.22,
        color: 0x767568,
        drag: 0.75,
        gravity: 0.3,
      });
    }

    this.addLight(point, 0xffb258, 36 * scale, 24, 0.18);
  }

  trail(position, color, scale = 1, life = 0.46) {
    this.trails.spawn({
      position,
      velocity: new THREE.Vector3(
        (Math.random() - 0.5) * 0.2,
        (Math.random() - 0.5) * 0.2,
        (Math.random() - 0.5) * 0.2,
      ),
      size: (0.27 + Math.random() * 0.15) * scale,
      endSize: 0.02,
      life,
      opacity: 0.65,
      color,
      gravity: 0,
      drag: 1.3,
      rotation: Math.random() * Math.PI,
    });
  }

  trace({ positions, color, life = 0.5 }) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({ color, toneMapped: false });
    this.addTransient({ object: new THREE.Line(geometry, material), life, endScale: 1, disposeObject: true });
  }

  beam({ from, to, color, width, life }) {
    const start = new THREE.Vector3(from.x, from.y, from.z);
    const end = new THREE.Vector3(to.x, to.y, to.z);
    const axis = end.clone().sub(start);
    const length = axis.length();
    if (!length) return;

    axis.normalize();
    for (const layer of [{ radius: width * 0.35, color: 0xffffff, opacity: 0.95 }, { radius: width, color, opacity: 0.45 }]) {
      const geometry = new THREE.CylinderGeometry(layer.radius, layer.radius, length, 8, 1, true);
      const material = new THREE.MeshBasicMaterial({
        color: layer.color, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      });
      const beam = new THREE.Mesh(geometry, material);
      beam.position.copy(start).lerp(end, 0.5);
      beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
      this.addTransient({ object: beam, life, endScale: 1, startOpacity: layer.opacity, disposeObject: true });
    }
    this.makeFlashSprite(end, color, 0.4, 2.6, life * 0.55, 0.7);
  }

  airburst({ position, color = 0x9bf6e1 }) {
    this.makeFlashSprite(position, color, 0.8, 4.4, 0.24, 0.9);
    this.makeFlashSprite(position, 0xffffff, 0.25, 1.8, 0.18, 1);
    for (let i = 0; i < 18; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 3 + Math.random() * 7;
      this.addSmokePuff({
        position: position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.8)),
        velocity: new THREE.Vector3(Math.cos(angle) * speed, 0.2 + Math.random() * 1.2, Math.sin(angle) * speed * 0.35),
        size: 0.35,
        endSize: 1.8 + Math.random() * 1.2,
        life: 1.3 + Math.random(),
        opacity: 0.18,
        color: 0xa7b8a9,
        drag: 0.8,
      });
    }
    this.addLight(position, color, 18, 20, 0.25);
  }

  /** Cosmetic hail rides the pooled collision particles. */
  hailBurst({ position, spots = [], color = 0x9cdeff }) {
    const center = new THREE.Vector3(position.x, this.terrain.heightAt(position.x, position.z), position.z);
    this.makeFlashSprite(center, color, 1.2, 5.2, 0.28, 0.8);
    for (let i = 0; i < 180; i += 1) {
      const spot = spots.length ? spots[i % spots.length] : center;
      const angle = Math.random() * Math.PI * 2;
      const spread = Math.random() * (spots.length ? 0.7 : 3.4);
      const x = spot.x + Math.cos(angle) * spread;
      const z = spot.z + Math.sin(angle) * spread;
      const speed = 2 + Math.random() * 7;
      this.sparks.spawn({
        position: new THREE.Vector3(x, this.terrain.heightAt(x, z) + 0.2 + Math.random() * 1.2, z),
        velocity: new THREE.Vector3(Math.cos(angle) * speed, 1.6 + Math.random() * 5, Math.sin(angle) * speed),
        size: 0.17 + Math.random() * 0.14,
        endSize: 0.09,
        life: 0.65 + Math.random() * 0.7,
        opacity: 0.85,
        color: i % 4 === 0 ? 0xffffff : color,
        gravity: -22,
        drag: 0.25,
        collide: true,
        bounce: 0.72,
      });
    }
  }

  earthBurst({ position, radius, color }) {
    for (let i = 0; i < 20; i += 1) {
      const angle = i * Math.PI * 2 / 20;
      const distance = Math.random() * radius;
      const x = position.x + Math.cos(angle) * distance;
      const z = position.z + Math.sin(angle) * distance;
      const y = this.terrain.heightAt(x, z);
      this.addSmokePuff({
        position: new THREE.Vector3(x, y + 0.3, z),
        velocity: new THREE.Vector3(Math.cos(angle) * 2, 2 + Math.random() * 3, Math.sin(angle) * 2),
        size: 0.9,
        endSize: 2.6,
        life: 0.9 + Math.random() * 0.7,
        color,
        opacity: 0.42,
      });
    }
  }

  explosion({
    position,
    radius = 5,
    color = 0xffa54f,
    impactType = 'terrain',
    normal = null,
    intensity = 1,
  }) {
    const point = position.clone();
    const safeRadius = Math.max(1.8, radius);
    const power = clamp(intensity, 0.55, 1.9);
    const isGround = impactType === 'terrain';
    const groundPoint = isGround
      ? new THREE.Vector3(point.x, this.terrain.heightAt(point.x, point.z), point.z)
      : point.clone();

    // Central fireball and blinding core.
    this.makeFlashSprite(point.clone().add(new THREE.Vector3(0, 0.7, 0)), 0xfff2c2, safeRadius * 0.4, safeRadius * 2.1, 0.43, 1);
    this.makeFlashSprite(point.clone().add(new THREE.Vector3(0, 0.5, 0)), color, safeRadius * 0.65, safeRadius * 2.9, 0.66, 0.92);
    this.makeFlashSprite(point.clone().add(new THREE.Vector3(0, 0.2, 0)), 0xff5a24, safeRadius * 0.8, safeRadius * 2.4, 0.8, 0.55);

    for (let i = 0; i < 5; i += 1) {
      const offset = new THREE.Vector3(
        (Math.random() - 0.5) * safeRadius * 0.7,
        Math.random() * safeRadius * 0.6,
        (Math.random() - 0.5) * safeRadius * 0.45,
      );
      const material = new THREE.SpriteMaterial({
        map: this.smokeTexture,
        color: i % 2 ? 0xff7a2c : 0xffb14d,
        transparent: true,
        opacity: 0.6,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.position.copy(point).add(offset);
      this.addTransient({
        object: sprite,
        life: 0.55 + i * 0.1,
        startScale: safeRadius * (0.35 + Math.random() * 0.3),
        endScale: safeRadius * (1.5 + Math.random() * 0.8),
        startOpacity: 0.65,
        endOpacity: 0,
        velocity: new THREE.Vector3(offset.x * 0.35, 1 + Math.random() * 1.4, offset.z * 0.35),
        fadePower: 1.3,
        disposeObject: true,
      });
    }

    // Sparks and burning fragments.
    const sparkCount = Math.round((34 + safeRadius * 8) * power);
    for (let i = 0; i < sparkCount; i += 1) {
      const direction = new THREE.Vector3(
        Math.random() - 0.5,
        Math.random() * 0.8 + 0.1,
        Math.random() - 0.5,
      ).normalize();
      const speed = 8 + Math.random() * 34 * power;
      this.sparks.spawn({
        position: groundPoint.clone().add(new THREE.Vector3(0, 0.2, 0)),
        velocity: direction.multiplyScalar(speed),
        size: 0.12 + Math.random() * 0.38 * power,
        endSize: 0.01,
        life: 0.4 + Math.random() * 1.25,
        opacity: 0.95,
        color: Math.random() > 0.55 ? 0xffd675 : Math.random() > 0.35 ? 0xff8f3f : 0xfff4cf,
        gravity: -18,
        drag: 0.18,
        collide: true,
        bounce: 0.28,
      });
    }

    // Slow, volumetric-looking smoke column.
    const smokeCount = Math.round((18 + safeRadius * 4) * power);
    for (let i = 0; i < smokeCount; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const radial = Math.random() * safeRadius * 0.8;
      const start = groundPoint
        .clone()
        .add(new THREE.Vector3(Math.cos(angle) * radial, 0.3 + Math.random() * 1.2, Math.sin(angle) * radial * 0.5));
      const colorChoices = [0x3c3831, 0x514a3e, 0x2c2a25, 0x6a6152];
      this.addSmokePuff({
        position: start,
        velocity: new THREE.Vector3(
          Math.cos(angle) * (0.6 + Math.random() * 2.4),
          1.1 + Math.random() * 2.4,
          Math.sin(angle) * (0.4 + Math.random() * 1.4),
        ),
        size: 0.8 + Math.random() * 1.4,
        endSize: 4 + Math.random() * 5,
        life: 2.7 + Math.random() * 3.4,
        opacity: 0.3 + Math.random() * 0.15,
        color: colorChoices[Math.floor(Math.random() * colorChoices.length)],
        drag: 0.5,
        gravity: 0.46,
      });
    }

    // Warm fire tongues rising through the smoke.
    for (let i = 0; i < Math.round(10 + safeRadius * 2); i += 1) {
      this.sparks.spawn({
        position: point.clone().add(new THREE.Vector3((Math.random() - 0.5) * safeRadius, Math.random() * safeRadius * 0.4, (Math.random() - 0.5) * safeRadius)),
        velocity: new THREE.Vector3((Math.random() - 0.5) * 3.5, 2.5 + Math.random() * 3.5, (Math.random() - 0.5) * 2.5),
        size: 1.0 + Math.random() * 1.8,
        endSize: 0.2,
        life: 0.3 + Math.random() * 0.5,
        opacity: 0.75,
        color: Math.random() > 0.5 ? 0xffbc50 : 0xff6d29,
        gravity: 2.2,
        drag: 1.3,
      });
    }

    // Rocky debris with a little bounce.
    const debrisCount = Math.round((14 + safeRadius * 4) * power);
    for (let i = 0; i < debrisCount; i += 1) {
      const direction = new THREE.Vector3(
        Math.random() - 0.5,
        Math.random() * 1.1 + 0.2,
        Math.random() - 0.5,
      ).normalize();
      this.debris.spawn({
        position: point.clone().add(new THREE.Vector3(0, 0.2, 0)),
        velocity: direction.multiplyScalar(6 + Math.random() * 17),
        size: 0.18 + Math.random() * 0.45,
        endSize: 0.08,
        life: 1.1 + Math.random() * 1.4,
        opacity: 0.95,
        color: Math.random() > 0.5 ? 0x4a3f2f : 0x6b5c44,
        gravity: -26,
        drag: 0.06,
        collide: true,
        bounce: 0.22,
        spin: (Math.random() - 0.5) * 8,
      });
    }

    // Ground-hugging dust ring.
    if (isGround) {
      const dustCount = Math.round(14 + safeRadius * 3);
      for (let i = 0; i < dustCount; i += 1) {
        const angle = (i / dustCount) * Math.PI * 2 + Math.random() * 0.3;
        const speed = 3 + Math.random() * 5;
        this.addSmokePuff({
          position: groundPoint.clone().add(new THREE.Vector3(Math.cos(angle) * 0.6, 0.18, Math.sin(angle) * 0.6)),
          velocity: new THREE.Vector3(Math.cos(angle) * speed, 0.35 + Math.random() * 0.8, Math.sin(angle) * speed * 0.65),
          size: 0.4 + Math.random() * 0.8,
          endSize: 2.8 + Math.random() * 2.5,
          life: 1.5 + Math.random() * 2.1,
          opacity: 0.22,
          color: 0x9d8768,
          drag: 0.7,
          gravity: 0.05,
        });
      }

      const shockMaterial = new THREE.MeshBasicMaterial({
        color: 0xffc684,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: false,
      });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.82, 64, 1), shockMaterial);
      const groundNormal = normal ? normal.clone() : this.terrain.normalAt(point.x, point.z);
      ring.position.copy(groundPoint).addScaledVector(groundNormal, 0.08);
      ring.quaternion.setFromUnitVectors(FORWARD, groundNormal);
      this.addTransient({
        object: ring,
        life: 0.52,
        startScale: safeRadius * 0.35,
        endScale: safeRadius * 1.9,
        startOpacity: 0.48,
        endOpacity: 0,
        fadePower: 1.35,
        disposeObject: true,
      });

      this.addDecal(groundPoint, groundNormal, safeRadius * 2.6);
    }

    this.addLight(point, 0xff8d3d, Math.round(95 * power), safeRadius * 7, 0.46);
  }

  addDecal(position, normal, size) {
    const material = new THREE.MeshBasicMaterial({
      map: this.scorchTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
    mesh.position.copy(position).addScaledVector(normal, 0.07);
    mesh.quaternion.setFromUnitVectors(FORWARD, normal);
    mesh.rotateZ(Math.random() * Math.PI * 2);
    mesh.renderOrder = 2;
    this.group.add(mesh);
    this.decals.push(mesh);
    while (this.decals.length > 30) {
      const oldest = this.decals.shift();
      this.group.remove(oldest);
      oldest.geometry.dispose();
      oldest.material.dispose();
    }
  }

  update(dt) {
    this.sparks.update(dt, this.terrain);
    this.smokeSystem.update(dt, this.terrain);
    this.debris.update(dt, this.terrain);
    this.trails.update(dt, this.terrain);

    for (let i = this.transients.length - 1; i >= 0; i -= 1) {
      const transient = this.transients[i];
      transient.age += dt;
      const t = clamp(transient.age / transient.life, 0, 1);
      if (t >= 1) {
        this.group.remove(transient.object);
        if (transient.disposeObject) {
          transient.object.geometry?.dispose();
          transient.object.material?.dispose();
        }
        this.transients.splice(i, 1);
        continue;
      }
      const eased = 1 - Math.pow(1 - t, 1.8);
      const scale = transient.startScale + (transient.endScale - transient.startScale) * eased;
      transient.object.scale.setScalar(scale);
      if (transient.velocity) transient.object.position.addScaledVector(transient.velocity, dt);
      if (transient.spin) transient.object.rotation.z += transient.spin * dt;
      if (transient.object.material) {
        transient.object.material.opacity =
          transient.startOpacity +
          (transient.endOpacity - transient.startOpacity) * Math.pow(t, transient.fadePower);
      }
    }

    for (const slot of this.lights) {
      if (slot.life <= 0) {
        slot.light.intensity = 0;
        continue;
      }
      slot.age += dt;
      const t = clamp(slot.age / slot.life, 0, 1);
      slot.light.intensity = slot.peak * Math.pow(1 - t, 2.4);
      if (t >= 1) {
        slot.life = 0;
        slot.light.intensity = 0;
      }
    }
  }

  clear() {
    for (const transient of this.transients) {
      this.group.remove(transient.object);
      if (transient.disposeObject) {
        transient.object.geometry?.dispose();
        transient.object.material?.dispose();
      }
    }
    this.transients.length = 0;
    for (const decal of this.decals) {
      this.group.remove(decal);
      decal.geometry.dispose();
      decal.material.dispose();
    }
    this.decals.length = 0;
    for (const system of [this.sparks, this.smokeSystem, this.debris, this.trails]) system.clear();
    for (const slot of this.lights) {
      slot.life = 0;
      slot.light.intensity = 0;
    }
  }

  dispose() {
    this.clear();
    this.scene.remove(this.group);
    for (const system of [this.sparks, this.smokeSystem, this.debris, this.trails]) system.dispose();
    this.glowTexture.dispose();
    this.softTexture.dispose();
    this.smokeTexture.dispose();
    this.scorchTexture.dispose();
  }
}
