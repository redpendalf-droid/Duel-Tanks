import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CAMERA, PALETTE, PERF, WORLD } from '../core/GameConfig.js';
import { CameraRig } from './CameraRig.js';
import { Effects } from './Effects.js';
import { Scenery } from './Scenery.js';
import { Sky } from './Sky.js';
import { Terrain } from './Terrain.js';
import { TrajectoryPreview } from './TrajectoryPreview.js';

/**
 * Rendering composition root: WebGL renderer, scene, atmosphere, terrain,
 * lighting, post-processing and presentation-only systems.
 */
export class World {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.name = 'TacticalArena';
    this.elapsed = 0;
    this.pixelRatio = Math.min(1.75, window.devicePixelRatio || 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
    });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // The sun never moves and the arena is almost static, so a 2048² shadow
    // pass every frame would double the draw calls for nothing. `update()`
    // re-renders it on a timer and whenever the terrain changes.
    this.renderer.shadowMap.autoUpdate = false;
    this.shadowTimer = 0;
    this.shadowRevision = -1;
    this.renderer.setClearColor(0x9db0ad, 1);
    this.renderer.domElement.classList.add('game-canvas');
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(
      CAMERA.fov,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.5,
      620,
    );
    this.camera.position.set(0, CAMERA.height, CAMERA.distance);

    this.scene.fog = new THREE.Fog(PALETTE.fog, 105, 390);
    this.buildLights();
    this.buildComposer();

    this.cameraRig = new CameraRig(this.camera, this.renderer.domElement);
    this.sky = new Sky(this.scene);
    this.terrain = new Terrain(this.scene);
    this.scenery = new Scenery(this.scene, this.terrain);
    this.effects = new Effects(this.scene, this.terrain, {
      pixelRatio: this.pixelRatio,
      height: container.clientHeight,
      fov: this.camera.fov,
    });
    this.preview = new TrajectoryPreview(this.scene, this.terrain);

    this.updateShadowFrustum();
    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize);
    this.resizeObserver = new ResizeObserver(this.onResize);
    this.resizeObserver.observe(container);

    this.resize();
  }

  buildLights() {
    this.hemi = new THREE.HemisphereLight(0xb9d7e6, 0x6d5b3d, 1.05);
    this.scene.add(this.hemi);

    this.ambient = new THREE.AmbientLight(0x4b5a60, 0.42);
    this.scene.add(this.ambient);

    this.sun = new THREE.DirectionalLight(0xffd9a8, 3.25);
    this.sun.position.set(-62, 74, 48);
    this.sun.target.position.set(0, 6, 0);
    this.scene.add(this.sun, this.sun.target);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 230;
    this.sun.shadow.camera.left = -84;
    this.sun.shadow.camera.right = 84;
    this.sun.shadow.camera.top = 62;
    this.sun.shadow.camera.bottom = -48;
    this.sun.shadow.bias = -0.00022;
    this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.radius = 3.2;
    this.sun.shadow.blurSamples = 12;

    this.rim = new THREE.DirectionalLight(0x8fbdd5, 0.65);
    this.rim.position.set(52, 35, -38);
    this.rim.target.position.set(0, 8, 0);
    this.scene.add(this.rim, this.rim.target);

    this.fill = new THREE.DirectionalLight(0xffc690, 0.62);
    this.fill.position.set(-10, 18, 65);
    this.fill.target.position.set(0, 8, 0);
    this.scene.add(this.fill, this.fill.target);
  }

  buildComposer() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const renderTarget = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: Math.min(PERF.msaaSamples, this.renderer.capabilities.maxSamples || 0),
      colorSpace: THREE.LinearSRGBColorSpace,
    });
    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.composer.setPixelRatio(this.pixelRatio);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(this.container.clientWidth, this.container.clientHeight),
      0.36,
      0.72,
      0.82,
    );
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  updateShadowFrustum() {
    this.sun.shadow.camera.updateProjectionMatrix();
  }

  /** Force one shadow-map render on the next frame (craters, holes, resize). */
  invalidateShadows() {
    this.shadowTimer = 0;
  }

  getFlatContext() {
    return { terrain: this.terrain, tanks: [] };
  }

  update(dt, busy = true) {
    this.elapsed += dt;
    this.sky.update(dt, this.elapsed);
    this.effects.update(dt);
    this.cameraRig.update(dt);
    this.preview.update(dt, this.elapsed);

    // Terrain edits bump `revision`; hulls creep on every settle. A timer of
    // 10 Hz (0.5 s in menus) is far below perception for this sun, and it costs
    // a twelfth of the shadow passes the old per-frame update did.
    this.shadowTimer -= dt;
    const revision = this.terrain.revision;
    if (revision !== this.shadowRevision || this.shadowTimer <= 0) {
      this.shadowRevision = revision;
      this.shadowTimer = busy ? PERF.shadowRefreshInterval : PERF.shadowRefreshIdle;
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  render() {
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.pixelRatio = Math.min(1.75, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.cameraRig.update(1 / 60);
    this.effects.setProjectionScale(height, this.camera.fov, this.pixelRatio);
    this.sky.setPixelRatio(this.pixelRatio);
    this.bloom?.setSize(width, height);
    this.invalidateShadows();
  }

  reset() {
    this.terrain.reset();
    this.scenery.reset();
    this.effects.clear();
    this.preview.hide();
    this.cameraRig.reset();
    this.invalidateShadows();
  }

  dispose() {
    window.removeEventListener('resize', this.onResize);
    this.resizeObserver.disconnect();
    this.cameraRig.dispose();
    this.preview.dispose();
    this.effects.dispose();
    this.scenery.dispose();
    this.terrain.dispose();
    this.sky.dispose();
    this.composer?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
