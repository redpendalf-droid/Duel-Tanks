import * as THREE from 'three';
import { PALETTE } from '../core/GameConfig.js';
import { createCloudTexture, createRadialGlowTexture, createSoftCircleTexture } from './TextureFactory.js';
import { fbm2D, makeValueNoise2D, mulberry32 } from '../core/MathUtils.js';

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vDirection = normalize(worldPosition.xyz);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDirection;
  uniform vec3 uSunColor;
  varying vec3 vDirection;

  void main() {
    vec3 direction = normalize(vDirection);
    float height = clamp(direction.y, -1.0, 1.0);
    float gradient = smoothstep(-0.08, 0.72, height);
    vec3 color = mix(uHorizonColor, uTopColor, pow(gradient, 0.68));

    // Warm atmospheric band close to the horizon.
    float horizonBand = exp(-pow(max(height, 0.0) * 9.0, 1.35));
    color = mix(color, uHorizonColor * 1.08, horizonBand * 0.3);

    float sunDot = max(dot(direction, normalize(uSunDirection)), 0.0);
    float glow = pow(sunDot, 18.0) * 0.38 + pow(sunDot, 180.0) * 2.2;
    color += uSunColor * glow;

    // Subtle colour variation gives the sky painterly depth.
    float band = sin(direction.x * 11.0 + direction.z * 5.0) * 0.5 + 0.5;
    color += vec3(0.012, 0.02, 0.03) * band * gradient;

    if (height < 0.0) {
      color = mix(color, uGroundColor, smoothstep(0.0, -0.22, height));
    }

    gl_FragColor = vec4(color, 1.0);
  }
`;

function createMountainLayer({
  z,
  baseHeight,
  amplitude,
  colorLow,
  colorHigh,
  seed,
  columns = 120,
  width = 420,
  snow = 0,
}) {
  const noise = makeValueNoise2D(seed);
  const random = mulberry32(seed + 3);
  const positions = [];
  const colors = [];
  const indices = [];
  const low = new THREE.Color(colorLow);
  const high = new THREE.Color(colorHigh);
  const snowColor = new THREE.Color(0xe4d7c0);
  const hazeColor = new THREE.Color(PALETTE.fog);
  const haze = THREE.MathUtils.clamp((Math.abs(z) - 100) / 220, 0, 0.6);
  let previousOffset = random() * 100;

  for (let i = 0; i <= columns; i += 1) {
    const t = i / columns;
    const x = -width / 2 + t * width;
    const ridgeNoise =
      fbm2D(noise, t * 6.5 + previousOffset, 0.7 + seed * 0.001, 4) * 0.5 + 0.5;
    const sharp =
      Math.abs(fbm2D(noise, t * 17 + 8, 2.2, 3)) * 0.38 +
      Math.pow(Math.abs(Math.sin(t * 23 + seed)), 5) * 0.12;
    const top = baseHeight + ridgeNoise * amplitude + sharp * amplitude * 0.55;
    positions.push(x, top, z);
    positions.push(x, -26, z);

    const peakMix = THREE.MathUtils.clamp((top - baseHeight) / (amplitude * 1.2), 0, 1);
    const topColor = low.clone().lerp(high, peakMix);
    if (snow > 0 && peakMix > 0.72) topColor.lerp(snowColor, (peakMix - 0.72) * snow);
    topColor.lerp(hazeColor, haze);
    const lowerColor = new THREE.Color(low.r * 0.7, low.g * 0.7, low.b * 0.72).lerp(hazeColor, haze);
    colors.push(topColor.r, topColor.g, topColor.b);
    colors.push(lowerColor.r, lowerColor.g, lowerColor.b);

    if (i < columns) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, c, b, d);
    }
  }

  // Fog is mixed in by hand: constant per-layer depth, never per vertex.
  // A per-vertex fog factor would make the ridge take its colour from the fog
  // colour while its base takes it from its own low colour, painting a hard
  // horizontal seam straight through the mountains.
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

export class Sky {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'Atmosphere';
    this.scene.add(this.group);

    this.elapsed = 0;
    this.buildSkyDome();
    this.buildSun();
    this.buildMountains();
    this.buildClouds();
    this.buildDust();
  }

  buildSkyDome() {
    const geometry = new THREE.SphereGeometry(310, 32, 20);
    this.material = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(PALETTE.skyTop).convertSRGBToLinear() },
        uHorizonColor: { value: new THREE.Color(PALETTE.skyHorizon).convertSRGBToLinear() },
        uGroundColor: { value: new THREE.Color(0x65583f).convertSRGBToLinear() },
        uSunDirection: { value: new THREE.Vector3(-0.72, 0.28, -0.62).normalize() },
        uSunColor: { value: new THREE.Color(0xffdf9f).convertSRGBToLinear() },
      },
    });
    this.dome = new THREE.Mesh(geometry, this.material);
    this.dome.renderOrder = -100;
    this.dome.frustumCulled = false;
    this.group.add(this.dome);
  }

  buildSun() {
    const texture = createRadialGlowTexture(256);
    const material = new THREE.SpriteMaterial({
      map: texture,
      color: 0xffd490,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    this.sun = new THREE.Sprite(material);
    this.sun.scale.set(96, 96, 1);
    this.sun.position.set(-168, 57, -196);
    this.sun.renderOrder = -90;
    this.group.add(this.sun);

    const coreMaterial = new THREE.SpriteMaterial({
      map: createSoftCircleTexture(128),
      color: 0xffefc6,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    this.sunCore = new THREE.Sprite(coreMaterial);
    this.sunCore.scale.set(28, 28, 1);
    this.sunCore.position.copy(this.sun.position);
    this.sunCore.renderOrder = -89;
    this.group.add(this.sunCore);
  }

  buildMountains() {
    this.mountainBack = createMountainLayer({
      z: -245,
      baseHeight: 25,
      amplitude: 32,
      colorLow: PALETTE.mountainBack,
      colorHigh: 0x95a5a8,
      seed: 423,
      columns: 130,
      width: 480,
      snow: 0.6,
    });
    this.mountainMid = createMountainLayer({
      z: -185,
      baseHeight: 13,
      amplitude: 28,
      colorLow: PALETTE.mountainMid,
      colorHigh: 0x7f928c,
      seed: 818,
      columns: 120,
      width: 390,
      snow: 0.25,
    });
    this.mountainNear = createMountainLayer({
      z: -130,
      baseHeight: 2,
      amplitude: 21,
      colorLow: 0x405a57,
      colorHigh: 0x63736a,
      seed: 1201,
      columns: 110,
      width: 320,
      snow: 0,
    });
    this.group.add(this.mountainBack, this.mountainMid, this.mountainNear);
  }

  buildClouds() {
    const random = mulberry32(2049);
    this.clouds = [];
    const textures = [
      createCloudTexture(256, 3),
      createCloudTexture(256, 11),
      createCloudTexture(256, 29),
    ];

    for (let i = 0; i < 9; i += 1) {
      const material = new THREE.SpriteMaterial({
        map: textures[i % textures.length],
        color: i % 3 === 0 ? 0xf5d8b5 : 0xe7e3d7,
        transparent: true,
        opacity: 0.18 + random() * 0.19,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      });
      const sprite = new THREE.Sprite(material);
      const width = 42 + random() * 62;
      sprite.scale.set(width, width * (0.28 + random() * 0.14), 1);
      sprite.position.set(-185 + random() * 370, 44 + random() * 43, -160 + random() * 85);
      sprite.userData.speed = 0.22 + random() * 0.35;
      sprite.userData.baseX = sprite.position.x;
      sprite.userData.wrap = 210;
      this.group.add(sprite);
      this.clouds.push(sprite);
    }
  }

  buildDust() {
    const count = 170;
    const random = mulberry32(9821);
    const positions = new Float32Array(count * 3);
    const phases = new Float32Array(count);
    const sizes = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = -70 + random() * 140;
      positions[i * 3 + 1] = 3 + random() * 32;
      positions[i * 3 + 2] = -22 + random() * 48;
      phases[i] = random() * Math.PI * 2;
      sizes[i] = 0.5 + random() * 1.4;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: Math.min(2, window.devicePixelRatio || 1) },
        uTexture: { value: createSoftCircleTexture(64) },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uPixelRatio;
        attribute float aPhase;
        attribute float aSize;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          p.x += sin(uTime * 0.17 + aPhase) * 1.8;
          p.y += cos(uTime * 0.23 + aPhase * 1.7) * 0.65;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = aSize * uPixelRatio * (95.0 / max(1.0, -mv.z));
          vAlpha = 0.15 + 0.12 * (0.5 + 0.5 * sin(uTime * 0.8 + aPhase));
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTexture;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(uTexture, gl_PointCoord);
          gl_FragColor = vec4(1.0, 0.86, 0.58, tex.a * vAlpha);
        }
      `,
    });
    this.dust = new THREE.Points(geometry, material);
    this.dust.frustumCulled = false;
    this.group.add(this.dust);
  }

  update(dt, elapsed) {
    this.elapsed = elapsed;
    this.material.uniforms.uSunDirection.value.set(-0.72, 0.28 + Math.sin(elapsed * 0.01) * 0.004, -0.62).normalize();
    this.dust.material.uniforms.uTime.value = elapsed;
    for (const cloud of this.clouds) {
      cloud.position.x += cloud.userData.speed * dt;
      if (cloud.position.x > cloud.userData.baseX + cloud.userData.wrap) {
        cloud.position.x = cloud.userData.baseX - cloud.userData.wrap;
      }
    }
    this.sun.material.opacity = 0.72 + Math.sin(elapsed * 0.32) * 0.035;
  }

  setPixelRatio(ratio) {
    this.dust.material.uniforms.uPixelRatio.value = Math.min(2, ratio);
  }

  dispose() {
    this.scene.remove(this.group);
    this.group.traverse((child) => {
      child.geometry?.dispose();
      if (child.material) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    });
  }
}
