import * as THREE from 'three';
import { clamp } from '../core/MathUtils.js';

const PARTICLE_VERTEX = /* glsl */ `
  uniform float uScale;
  uniform float uPixelRatio;
  attribute float aSize;
  attribute float aOpacity;
  attribute float aRotation;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vOpacity;
  varying float vRotation;

  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = clamp(aSize * uScale * uPixelRatio / max(0.5, -mvPosition.z), 1.0, 320.0);
    vColor = aColor;
    vOpacity = aOpacity;
    vRotation = aRotation;
  }
`;

const PARTICLE_FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  varying vec3 vColor;
  varying float vOpacity;
  varying float vRotation;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float s = sin(vRotation);
    float c = cos(vRotation);
    uv = vec2(c * uv.x - s * uv.y, s * uv.x + c * uv.y) + vec2(0.5);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
    vec4 texel = texture2D(uMap, uv);
    float alpha = texel.a * vOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(vColor, alpha);
  }
`;

/**
 * CPU-updated point particle pool. This is small enough by design (a few
 * thousand points) to keep gameplay deterministic and the visual layer easy to
 * reason about, while still producing dense smoke, sparks and debris.
 */
export class ParticleSystem {
  constructor(scene, {
    capacity = 500,
    texture,
    blending = THREE.NormalBlending,
    depthWrite = false,
    name = 'Particles',
  }) {
    this.scene = scene;
    this.capacity = capacity;
    this.particles = Array.from({ length: capacity }, () => ({
      active: false,
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      life: 1,
      age: 0,
      startSize: 1,
      endSize: 1,
      startOpacity: 1,
      endOpacity: 0,
      color: new THREE.Color(1, 1, 1),
      gravity: 0,
      drag: 0,
      rotation: 0,
      spin: 0,
      collide: false,
      bounce: 0,
    }));
    this.cursor = 0;

    const geometry = new THREE.BufferGeometry();
    this.positionAttribute = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
    this.colorAttribute = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
    this.sizeAttribute = new THREE.BufferAttribute(new Float32Array(capacity), 1);
    this.opacityAttribute = new THREE.BufferAttribute(new Float32Array(capacity), 1);
    this.rotationAttribute = new THREE.BufferAttribute(new Float32Array(capacity), 1);
    this.positionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.colorAttribute.setUsage(THREE.DynamicDrawUsage);
    this.sizeAttribute.setUsage(THREE.DynamicDrawUsage);
    this.opacityAttribute.setUsage(THREE.DynamicDrawUsage);
    this.rotationAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', this.positionAttribute);
    geometry.setAttribute('aColor', this.colorAttribute);
    geometry.setAttribute('aSize', this.sizeAttribute);
    geometry.setAttribute('aOpacity', this.opacityAttribute);
    geometry.setAttribute('aRotation', this.rotationAttribute);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 500);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: texture },
        uScale: { value: 1000 },
        uPixelRatio: { value: Math.min(2, window.devicePixelRatio || 1) },
      },
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      transparent: true,
      depthWrite,
      depthTest: true,
      blending,
      toneMapped: false,
    });

    this.points = new THREE.Points(geometry, this.material);
    this.points.name = name;
    this.points.frustumCulled = false;
    this.points.renderOrder = blending === THREE.AdditiveBlending ? 5 : 4;
    scene.add(this.points);
    this.terrain = null;
  }

  setProjectionScale(scale, pixelRatio) {
    this.material.uniforms.uScale.value = scale;
    this.material.uniforms.uPixelRatio.value = Math.min(2, pixelRatio);
  }

  spawn(options) {
    let particle = null;
    for (let i = 0; i < this.capacity; i += 1) {
      const index = (this.cursor + i) % this.capacity;
      if (!this.particles[index].active) {
        particle = this.particles[index];
        this.cursor = (index + 1) % this.capacity;
        break;
      }
    }
    if (!particle) {
      particle = this.particles[this.cursor];
      this.cursor = (this.cursor + 1) % this.capacity;
    }

    particle.active = true;
    particle.position.copy(options.position);
    particle.velocity.copy(options.velocity ?? new THREE.Vector3());
    particle.life = Math.max(0.01, options.life ?? 1);
    particle.age = 0;
    particle.startSize = options.size ?? 1;
    particle.endSize = options.endSize ?? particle.startSize * 0.2;
    particle.startOpacity = options.opacity ?? 1;
    particle.endOpacity = options.endOpacity ?? 0;
    particle.gravity = options.gravity ?? 0;
    particle.drag = options.drag ?? 0;
    particle.rotation = options.rotation ?? Math.random() * Math.PI * 2;
    particle.spin = options.spin ?? 0;
    particle.collide = options.collide ?? false;
    particle.bounce = options.bounce ?? 0;
    particle.color.set(options.color ?? 0xffffff);
    if (options.colorIsLinear) particle.color.copy(options.color);
    return particle;
  }

  update(dt, terrain) {
    const positions = this.positionAttribute.array;
    const colors = this.colorAttribute.array;
    const sizes = this.sizeAttribute.array;
    const opacities = this.opacityAttribute.array;
    const rotations = this.rotationAttribute.array;

    for (let i = 0; i < this.capacity; i += 1) {
      const particle = this.particles[i];
      if (!particle.active) {
        if (opacities[i] !== 0) {
          opacities[i] = 0;
          sizes[i] = 0;
        }
        continue;
      }

      particle.age += dt;
      if (particle.age >= particle.life) {
        particle.active = false;
        opacities[i] = 0;
        sizes[i] = 0;
        continue;
      }

      particle.velocity.y += particle.gravity * dt;
      if (particle.drag > 0) {
        const damping = Math.exp(-particle.drag * dt);
        particle.velocity.x *= damping;
        particle.velocity.y *= damping;
        particle.velocity.z *= damping;
      }
      particle.position.x += particle.velocity.x * dt;
      particle.position.y += particle.velocity.y * dt;
      particle.position.z += particle.velocity.z * dt;

      if (particle.collide && terrain) {
        const ground = terrain.heightAt(particle.position.x, particle.position.z);
        if (particle.position.y < ground + 0.03) {
          if (particle.bounce > 0) {
            particle.position.y = ground + 0.04;
            particle.velocity.y = Math.abs(particle.velocity.y) * particle.bounce;
            particle.velocity.x *= 0.52;
            particle.velocity.z *= 0.52;
            particle.bounce *= 0.35;
          } else {
            particle.active = false;
            opacities[i] = 0;
            sizes[i] = 0;
            continue;
          }
        }
      }

      const t = clamp(particle.age / particle.life, 0, 1);
      const eased = 1 - Math.pow(1 - t, 2.2);
      const size = particle.startSize + (particle.endSize - particle.startSize) * eased;
      const fadeIn = Math.min(1, t / 0.08);
      const opacity =
        (particle.startOpacity + (particle.endOpacity - particle.startOpacity) * t) * fadeIn;

      particle.rotation += particle.spin * dt;
      positions[i * 3] = particle.position.x;
      positions[i * 3 + 1] = particle.position.y;
      positions[i * 3 + 2] = particle.position.z;
      colors[i * 3] = particle.color.r;
      colors[i * 3 + 1] = particle.color.g;
      colors[i * 3 + 2] = particle.color.b;
      sizes[i] = size;
      opacities[i] = opacity;
      rotations[i] = particle.rotation;
    }

    this.positionAttribute.needsUpdate = true;
    this.colorAttribute.needsUpdate = true;
    this.sizeAttribute.needsUpdate = true;
    this.opacityAttribute.needsUpdate = true;
    this.rotationAttribute.needsUpdate = true;
  }

  clear() {
    for (let i = 0; i < this.capacity; i += 1) {
      this.particles[i].active = false;
    }
    this.opacityAttribute.array.fill(0);
    this.sizeAttribute.array.fill(0);
    this.opacityAttribute.needsUpdate = true;
    this.sizeAttribute.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.points);
    this.points.geometry.dispose();
    this.material.dispose();
  }
}
