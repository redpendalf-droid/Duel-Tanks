import * as THREE from 'three';
import { CAMERA } from '../core/GameConfig.js';
import { clamp, damp, dampVector } from '../core/MathUtils.js';

const _targetBase = new THREE.Vector3();
const _cameraBase = new THREE.Vector3();
const _shakeOffset = new THREE.Vector3();
const _focus = new THREE.Vector3();

/**
 * Side-on 2.5D camera with subtle mouse parallax, recoil/impact shake and
 * cinematic framing during flight and the final blow.
 */
export class CameraRig {
  constructor(camera, domElement) {
    this.camera = camera;
    this.domElement = domElement;
    this.mode = 'menu';
    this.elapsed = 0;
    this.pointer = new THREE.Vector2();
    this.pointerTarget = new THREE.Vector2();
    this.trauma = 0;
    this.roll = 0;
    this.flightFocus = new THREE.Vector3();
    this.hasFlightFocus = false;
    // Midpoint of the two hulls; the camera eases toward it so a tank that
    // drives off its platform never leaves the frame.
    this.followTargetX = 0;
    this.tunnelFocus = null;
    this.defeatFocus = new THREE.Vector3(0, 8, 0);
    this.distanceScale = 1;
    this.lookAt = new THREE.Vector3(0, CAMERA.targetHeight, 0);
    this.camera.fov = CAMERA.fov;
    this.camera.position.set(0, CAMERA.height, CAMERA.distance);
    this.camera.lookAt(this.lookAt);
    this.camera.updateProjectionMatrix();

    this.onPointerMove = (event) => {
      const width = window.innerWidth || 1;
      const height = window.innerHeight || 1;
      this.pointerTarget.x = (event.clientX / width) * 2 - 1;
      this.pointerTarget.y = (event.clientY / height) * 2 - 1;
    };
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });
  }

  setMode(mode) {
    this.mode = mode;
    if (mode === 'menu') {
      this.hasFlightFocus = false;
    }
  }

  setFlightFocus(point) {
    if (point) {
      this.flightFocus.copy(point);
      this.hasFlightFocus = true;
    } else {
      this.hasFlightFocus = false;
    }
  }

  setDefeatFocus(point) {
    this.defeatFocus.copy(point);
    this.mode = 'defeat';
  }

  /** Asks the rig to keep this world x-coordinate comfortably in frame. */
  setFollowTarget(x) {
    this.followTargetX = Number.isFinite(x) ? x : 0;
  }

  setTunnelFocus(tank) {
    this.tunnelFocus = tank;
  }

  addShake(amount) {
    this.trauma = clamp(this.trauma + amount, 0, 1.15);
  }

  update(dt) {
    this.elapsed += dt;
    this.pointer.x = damp(this.pointer.x, this.pointerTarget.x, 3.2, dt);
    this.pointer.y = damp(this.pointer.y, this.pointerTarget.y, 3.2, dt);

    const aspect = this.camera.aspect || 16 / 9;
    // Narrow canvases shrink the horizontal field of view, so pull the rig back
    // until both hulls stay inside the frame with a margin instead of clipping
    // at the screen edges.
    const tanHalfV = Math.tan((CAMERA.fov * Math.PI) / 360);
    const fitDistance = CAMERA.fitHalfWidth / (CAMERA.fitFill * tanHalfV * aspect);
    const targetScale = Math.max(1, fitDistance / CAMERA.distance);
    this.distanceScale = damp(this.distanceScale, targetScale, 2.4, dt);

    const distance = CAMERA.distance * this.distanceScale;
    _cameraBase.set(0, CAMERA.height, distance);
    _targetBase.set(0, CAMERA.targetHeight, 0);

    let fovTarget = CAMERA.fov;
    if (this.mode === 'menu') {
      const drift = Math.sin(this.elapsed * 0.14) * 4.2;
      const lift = Math.cos(this.elapsed * 0.1) * 1.1;
      _cameraBase.x += drift;
      _cameraBase.y += lift;
      _cameraBase.z += Math.sin(this.elapsed * 0.09) * 1.8;
      _targetBase.x += drift * 0.24;
      _targetBase.y += Math.cos(this.elapsed * 0.17) * 0.6;
      fovTarget = CAMERA.fov - 0.6;
    } else if (this.mode === 'defeat') {
      _targetBase.copy(this.defeatFocus);
      _targetBase.y += 0.6;
      _cameraBase.x = this.defeatFocus.x * 0.34;
      _cameraBase.z = distance * 0.8;
      _cameraBase.y = CAMERA.height - 1.4;
      fovTarget = CAMERA.fov - 5.5;
    } else {
      // Soft horizontal follow, clamped so the framing stays recognisable.
      const followX = clamp(this.followTargetX, -CAMERA.followLimit, CAMERA.followLimit);
      _cameraBase.x += this.pointer.x * 1.5 + followX;
      _cameraBase.y -= this.pointer.y * 0.9;
      _targetBase.x += this.pointer.x * 0.7 + followX;

      if (this.tunnelFocus && !this.hasFlightFocus) {
        _targetBase.x = this.tunnelFocus.x;
        _targetBase.y = this.tunnelFocus.baseY + 2;
        _cameraBase.x = this.tunnelFocus.x * 0.65;
        _cameraBase.z *= 0.84;
      }

      if (this.hasFlightFocus) {
        const focusedX = clamp(this.flightFocus.x * 0.18, -15, 15);
        _cameraBase.x += focusedX;
        _targetBase.x += this.flightFocus.x * 0.32;
        _targetBase.y = clamp(
          CAMERA.targetHeight + (this.flightFocus.y - CAMERA.targetHeight) * 0.22,
          CAMERA.targetHeight,
          26,
        );
        // Pull back slightly so high artillery arcs stay inside the frame.
        fovTarget = CAMERA.fov + 6;
      }
    }

    _cameraBase.x = clamp(_cameraBase.x, -(22 + CAMERA.followLimit), 22 + CAMERA.followLimit);
    this.camera.position.x = damp(this.camera.position.x, _cameraBase.x, 2.8, dt);
    this.camera.position.y = damp(this.camera.position.y, _cameraBase.y, 2.6, dt);
    this.camera.position.z = damp(this.camera.position.z, _cameraBase.z, 2.4, dt);

    dampVector(this.lookAt, _targetBase, 3.2, dt);

    // Trauma-driven shake with a bit of rotational kick.
    this.trauma = Math.max(0, this.trauma - dt * 0.72);
    const strength = this.trauma * this.trauma;
    if (strength > 0.0001) {
      _shakeOffset.set(
        (Math.sin(this.elapsed * 83.7) + Math.sin(this.elapsed * 41.3) * 0.5) * strength * 0.9,
        (Math.sin(this.elapsed * 67.1) + Math.cos(this.elapsed * 29.7) * 0.4) * strength * 0.7,
        Math.sin(this.elapsed * 51.3) * strength * 0.3,
      );
      this.camera.position.add(_shakeOffset);
      this.roll = Math.sin(this.elapsed * 72.1) * strength * 0.0045;
    } else {
      this.roll *= 0.9;
    }

    this.camera.fov = damp(this.camera.fov, fovTarget, 3.2, dt);
    this.camera.lookAt(this.lookAt);
    this.camera.rotation.z += this.roll;
    this.camera.updateProjectionMatrix();
  }

  reset() {
    this.followTargetX = 0;
    this.tunnelFocus = null;
    this.mode = 'gameplay';
    this.trauma = 0;
    this.roll = 0;
    this.hasFlightFocus = false;
    this.lookAt.set(0, CAMERA.targetHeight, 0);
    this.camera.position.set(0, CAMERA.height, CAMERA.distance);
    this.camera.fov = CAMERA.fov;
    this.camera.lookAt(this.lookAt);
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    window.removeEventListener('pointermove', this.onPointerMove);
  }
}
