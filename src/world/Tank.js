import * as THREE from 'three';
import { BALLISTICS, COMBAT, MOVE, TERRAIN, WORLD } from '../core/GameConfig.js';
import { clamp, damp, lerp, smoothstep } from '../core/MathUtils.js';
import { AMMO_ORDER, createAmmoInventory } from '../gameplay/AmmoCatalog.js';
import { canStep, canStepTo, stepOptions, stepTarget } from '../gameplay/Movement.js';
import { terrainPose } from '../gameplay/BoardEvaluator.js';
import { buildTankModel } from './TankModel.js';

const DEG = Math.PI / 180;
const _muzzle = new THREE.Vector3();
const _direction = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();

/**
 * Gameplay entity for a tank: health, aim axes, ammunition, terrain support
 * and visual effects. Rendering details live in TankModel.
 */
export class Tank {
  constructor({
    scene,
    terrain,
    identity,
    side,
    id,
    x = 0,
    z = 0,
    facingSign = 1,
    initialHealth = COMBAT.maxHealth,
  }) {
    this.scene = scene;
    this.terrain = terrain;
    this.identity = identity;
    this.side = side;
    this.id = id;
    this.facingSign = facingSign;
    this.spawn = { x, z };
    this.maxHealth = initialHealth;
    this.health = initialHealth;
    this.alive = true;
    this.active = false;
    // Legacy default loadout: the battle replaces it with a dealt hand.
    this.hand = [...AMMO_ORDER];
    this.inventory = createAmmoInventory();
    this.aim = {
      elevation: BALLISTICS.initialElevation,
      azimuth: BALLISTICS.initialAzimuth,
      targetElevation: BALLISTICS.initialElevation,
      targetAzimuth: BALLISTICS.initialAzimuth,
      immediate: true,
    };
    this.recoil = 0;
    this.deathTime = 0;
    this.idleTime = 0;
    this.smokeTimer = 0;
    this.damageSmokeTimer = 0;
    this.engineSmokeTimer = 0;
    this.baseY = 0;
    /** Remaining manoeuvre steps of the current turn. */
    this.moveSteps = MOVE.stepsPerRound;
    /** Step animation state; while true the tank may not act. */
    this.isMoving = false;
    this.moveT = 1;
    this.moveFromX = x;
    this.moveFromZ = z;
    this.moveToX = x;
    this.moveToZ = z;
    /** Tanks this hull must keep its distance from. Filled in by Game. */
    this.opponents = [];
    this.trackDustTimer = 0;
    this.visual = buildTankModel(identity);
    this.model = this.visual.root;
    this.model.rotation.y = facingSign > 0 ? 0 : Math.PI;
    this.model.name = `Tank_${id}`;
    this.scene.add(this.model);

    this.selectionRing = this.createSelectionRing();
    this.model.add(this.selectionRing);

    this.baseY = terrain.heightAt(x, z) + 0.1;
    this.model.position.set(x, this.baseY, z);
    this.setAim(BALLISTICS.initialElevation, 0, true);
    this.settle(0, true);
  }

  createSelectionRing() {
    const group = new THREE.Group();
    group.name = 'ActiveTankMarker';
    const geometry = new THREE.RingGeometry(3.25, 3.42, 64, 1);
    const material = new THREE.MeshBasicMaterial({
      color: this.identity.accent,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(geometry, material);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.12;
    group.add(ring);

    const inner = new THREE.RingGeometry(2.95, 3.02, 64, 1);
    const innerMaterial = material.clone();
    innerMaterial.opacity = 0;
    const innerRing = new THREE.Mesh(inner, innerMaterial);
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = 0.13;
    group.add(innerRing);

    group.visible = false;
    group.userData.ring = ring;
    group.userData.innerRing = innerRing;
    return group;
  }

  /** Live world position, always in sync with the animated model. */
  get x() {
    return this.model.position.x;
  }

  get z() {
    return this.model.position.z;
  }

  /** @deprecated kept for older call sites; use `x`. */
  get xPosition() {
    return this.model.position.x;
  }

  /** Fresh manoeuvre budget at the start of a turn. */
  beginTurnMove(steps = MOVE.stepsPerRound) {
    this.moveSteps = steps;
    this.isMoving = false;
    this.moveT = 1;
  }

  get canFire() {
    return this.alive && !this.buried && !this.isAirborne;
  }

  canStepTo(x, z) {
    if (this.buried || this.isAirborne) return false;
    return canStepTo({
      terrain: this.terrain,
      from: { x: this.x, y: this.baseY, z: this.z },
      to: { x, z },
      facingSign: this.facingSign,
      opponents: this.opponents,
    });
  }

  /** Can this hull take a step right now, in the given direction? */
  canStep(direction) {
    if (this.moveSteps <= 0) return false;
    return canStep(this, direction);
  }

  stepOptions() {
    if (this.moveSteps <= 0) return { backward: false, forward: false };
    return stepOptions(this);
  }

  /**
   * Starts one animated step. Returns the performed step (`{ from, to }`) or
   * null when the tank cannot move that way. The caller keeps the turn locked
   * until `isMoving` clears.
   */
  beginStep(direction) {
    if (this.isMoving || !this.alive || this.moveSteps <= 0) return null;
    const to = stepTarget({ x: this.x, z: this.z, direction, facingSign: this.facingSign });
    if (!this.canStepTo(to.x, to.z)) return null;

    this.moveSteps -= 1;
    this.isMoving = true;
    this.moveT = 0;
    this.moveFromX = this.x;
    this.moveFromZ = this.z;
    this.moveToX = to.x;
    this.moveToZ = to.z;
    return { from: { x: this.moveFromX, z: this.moveFromZ }, to: { x: to.x, z: to.z } };
  }

  /**
   * Advances the step animation. Returns true on the frame the step finishes so
   * the caller can refresh the trajectory preview.
   */
  updateMove(dt) {
    if (!this.isMoving) return false;
    this.moveT = Math.min(1, this.moveT + dt / Math.max(1e-4, MOVE.duration));
    const eased = smoothstep(0, 1, this.moveT);
    this.model.position.x = lerp(this.moveFromX, this.moveToX, eased);
    this.model.position.z = lerp(this.moveFromZ, this.moveToZ, eased);
    if (this.moveT >= 1) {
      this.model.position.x = this.moveToX;
      this.model.position.z = this.moveToZ;
      this.isMoving = false;
      this.settle(0, true);
      return true;
    }
    return false;
  }

  /** Dust kicked up by the tracks while the tank is driving. */
  emitTrackDust(effects, dt) {
    this.trackDustTimer += dt;
    if (this.trackDustTimer < 0.07) return;
    this.trackDustTimer = 0;
    const side = this.moveToX >= this.moveFromX ? -1 : 1;
    effects?.smoke({
      position: new THREE.Vector3(
        this.model.position.x + side * 2.1 * this.facingSign,
        this.baseY + 0.35,
        this.model.position.z + (Math.random() - 0.5) * 2.4,
      ),
      velocity: new THREE.Vector3(side * 0.8 * this.facingSign, 0.5, (Math.random() - 0.5) * 0.4),
      size: 0.65 + Math.random() * 0.5,
      life: 1.1,
      opacity: 0.2,
      color: 0x8b8264,
    });
  }

  setActive(active) {
    this.active = active;
    this.selectionRing.visible = active;
  }

  setAim(elevation, azimuth, immediate = false, minElevation = BALLISTICS.minElevation) {
    this.aim.targetElevation = clamp(elevation, minElevation, BALLISTICS.maxElevation);
    this.aim.targetAzimuth = clamp(azimuth, BALLISTICS.minAzimuth, BALLISTICS.maxAzimuth);
    this.aim.immediate = immediate;
    if (immediate) {
      this.aim.elevation = this.aim.targetElevation;
      this.aim.azimuth = this.aim.targetAzimuth;
      this.applyAim();
    }
  }

  applyAim() {
    this.visual.turret.rotation.y = -this.facingSign * this.aim.azimuth * DEG;
    this.visual.gunPitch.rotation.z = this.aim.elevation * DEG;
    this.visual.gunPitch.position.x = 1.18 - this.recoil * 0.52;
  }

  snapAim() {
    this.aim.elevation = this.aim.targetElevation;
    this.aim.azimuth = this.aim.targetAzimuth;
    this.applyAim();
    this.model.updateMatrixWorld(true);
  }

  /** World-space muzzle transform used by both preview and live projectile. */
  getMuzzleState() {
    this.model.updateMatrixWorld(true);
    this.visual.muzzle.getWorldPosition(_muzzle);
    this.visual.gunPitch.getWorldQuaternion(_quaternion);
    _direction.set(1, 0, 0).applyQuaternion(_quaternion).normalize();
    return {
      origin: { x: _muzzle.x, y: _muzzle.y, z: _muzzle.z },
      direction: { x: _direction.x, y: _direction.y, z: _direction.z },
    };
  }

  /** Predict the muzzle at an aim and terrain pose without moving the hull or turret. */
  muzzleForAim(elevation, azimuth, pose = null) {
    const { tilt, turret, gunPitch, muzzle } = this.visual;
    const base = pose ?? { x: this.x, y: this.baseY, z: this.z, pitch: tilt.rotation.z, bank: tilt.rotation.x };
    const gun = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), elevation * DEG);
    const yaw = new THREE.Quaternion().setFromEuler(new THREE.Euler(turret.rotation.x, -this.facingSign * azimuth * DEG, turret.rotation.z));
    const hull = this.model.quaternion.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(base.bank, 0, base.pitch)));
    const origin = muzzle.position.clone().applyQuaternion(gun).add(gunPitch.position).applyQuaternion(yaw)
      .add(turret.position).applyQuaternion(hull).add(new THREE.Vector3(base.x, base.y, base.z));
    const direction = new THREE.Vector3(1, 0, 0).applyQuaternion(gun).applyQuaternion(yaw).applyQuaternion(hull);
    return { origin, direction };
  }

  getHitBox() {
    const x = this.model.position.x;
    const y = this.baseY;
    const z = this.model.position.z;
    return {
      min: { x: x - 3.22, y: y + 0.32, z: z - 1.95 },
      max: { x: x + 3.22, y: y + TERRAIN.volume.hullHeight, z: z + 1.95 },
    };
  }

  getDamageCenter() {
    return new THREE.Vector3(this.model.position.x, this.baseY + TERRAIN.volume.hullCenter, this.model.position.z);
  }

  getTurretPosition() {
    return new THREE.Vector3(this.model.position.x, this.baseY + 3.1, this.model.position.z);
  }

  getHealthRatio() {
    return clamp(this.health / this.maxHealth, 0, 1);
  }

  /** Installs a dealt hand: ordered slots plus the per-slot round count. */
  setHand(ids, inventory = null) {
    this.hand = [...ids];
    this.inventory = inventory ? { ...inventory } : createAmmoInventory(ids);
  }

  /** Replaces the loadout without touching the slot order. */
  setInventory(inventory) {
    this.inventory = { ...inventory };
  }

  canUseAmmo(id) {
    return (this.inventory[id] ?? 0) > 0;
  }

  consumeAmmo(id) {
    if (this.inventory[id] !== Infinity) {
      this.inventory[id] = Math.max(0, (this.inventory[id] ?? 0) - 1);
    }
  }

  damage(amount) {
    if (!this.alive) return 0;
    const applied = Math.min(this.health, Math.max(0, Math.round(amount)));
    this.health = Math.max(0, this.health - applied);
    if (this.health <= 0) this.destroy();
    return applied;
  }

  /**
   * Shoves the hull: a launch shell picks the tank up and throws it. The
   * manoeuvre itself is animated in `updateFlight`, which owns the position
   * while `isAirborne` is set, so `settle` is skipped until touchdown.
   */
  applyImpulse({ horizontal = 0, vertical = 0, directionX = 1, directionZ = 0 } = {}) {
    if (!this.alive || this.isMoving) return false;
    if (Math.abs(vertical) < 0.01 && Math.abs(horizontal) < 0.01) return false;
    this.isAirborne = true;
    this.airTime = 0;
    this.flightVelocity = {
      x: directionX * horizontal,
      y: Math.max(0, vertical),
      z: directionZ * horizontal,
    };
    return true;
  }

  /** Jump Jets supplies the same fixed-step positions as the aiming preview. */
  applyJumpFrame(point, airborne) {
    this.isAirborne = airborne;
    this.baseY = point.y;
    this.model.position.set(point.x, point.y, point.z);
    if (!airborne) this.settle(0, true);
  }

  /** Integrates one airborne step; returns true on the landing frame. */
  updateFlight(dt) {
    if (!this.isAirborne) return false;
    this.airTime += dt;
    this.flightVelocity.y -= WORLD.gravity * dt;
    const x = clamp(this.model.position.x + this.flightVelocity.x * dt, WORLD.minX + 4, WORLD.maxX - 4);
    const z = clamp(this.model.position.z + this.flightVelocity.z * dt, WORLD.minZ + 3, WORLD.maxZ - 3);
    this.model.position.x = x;
    this.model.position.z = z;
    this.baseY += this.flightVelocity.y * dt;
    this.model.position.y = this.baseY;
    // A spin keeps the hop readable on a hull that normally only tilts.
    this.visual.tilt.rotation.x += dt * 0.9;

    const ground = this.terrain.heightAt(x, z);
    if (this.baseY <= ground + 0.12 && this.flightVelocity.y <= 0) {
      this.isAirborne = false;
      this.flightVelocity = null;
      this.visual.tilt.rotation.x = 0;
      this.settle(0, true);
      return true;
    }
    return false;
  }

  destroy() {
    if (!this.alive) return;
    this.alive = false;
    this.health = 0;
    this.deathTime = 0;
    this.setActive(false);
  }

  reset() {
    this.health = this.maxHealth;
    this.alive = true;
    this.deathTime = 0;
    this.recoil = 0;
    this.isAirborne = false;
    this.flightVelocity = null;
    this.airTime = 0;
    this.hand = [...AMMO_ORDER];
    this.inventory = createAmmoInventory();
    this.beginTurnMove();
    this.model.position.x = this.spawn.x;
    this.model.position.z = this.spawn.z;
    this.model.rotation.set(0, this.facingSign > 0 ? 0 : Math.PI, 0);
    this.visual.tilt.rotation.set(0, 0, 0);
    this.visual.tilt.position.set(0, 0, 0);
    this.buried = false;
    this.inTunnel = false;
    this.baseY = this.terrain.heightAt(this.spawn.x, this.spawn.z) + 0.1;
    this.model.position.y = this.baseY;
    this.setAim(BALLISTICS.initialElevation, 0, true);
    this.settle(0, true);
    this.visual.turret.rotation.x = 0;
    this.visual.turret.rotation.z = 0;
  }

  settle(dt, immediate = false) {
    if (immediate) {
      this.idleTime = 0;
    }
    const { y: groundTarget, pitch: targetTilt, bank: targetBank, belowSurface: onTunnelFloor, buried, inTunnel } = terrainPose(
      this.terrain, { x: this.x, y: this.baseY, z: this.z }, this.facingSign,
      this.isMoving ? MOVE.maxRise / 3 : Infinity,
    );
    this.buried = buried;
    this.inTunnel = inTunnel;
    if (buried) return;

    if (immediate || onTunnelFloor || this.isMoving && this.terrain.volume?.columns.size > 0) {
      this.baseY = groundTarget;
      this.visual.tilt.rotation.z = targetTilt;
      this.visual.tilt.rotation.x = targetBank;
    } else {
      this.baseY = damp(this.baseY, groundTarget, 4.2, dt);
      this.visual.tilt.rotation.z = damp(this.visual.tilt.rotation.z, targetTilt, 3.2, dt);
      this.visual.tilt.rotation.x = damp(this.visual.tilt.rotation.x, targetBank, 3.2, dt);
    }
    this.model.position.y = this.baseY;
  }

  update(dt, effects, elapsed) {
    this.idleTime += dt;
    this.updateMove(dt);
    if (this.isAirborne) {
      if (this.flightVelocity) this.updateFlight(dt);
    } else this.settle(dt);
    this.model.position.y = this.baseY;

    if (!this.alive) {
      this.deathTime += dt;
      this.visual.turret.rotation.z = damp(this.visual.turret.rotation.z, 0.1, 1.2, dt);
      this.visual.turret.rotation.x = damp(this.visual.turret.rotation.x, -0.04, 1.2, dt);
      this.emitWreckEffects(effects, dt);
    } else {
      this.emitDamageEffects(effects, dt);
    }

    // Smooth AI turret traverse; player aim is immediate.
    if (!this.aim.immediate) {
      const elevationDiff = this.aim.targetElevation - this.aim.elevation;
      const azimuthDiff = this.aim.targetAzimuth - this.aim.azimuth;
      if (Math.abs(elevationDiff) > 0.01 || Math.abs(azimuthDiff) > 0.01) {
        this.aim.elevation = damp(this.aim.elevation, this.aim.targetElevation, 3.4, dt);
        this.aim.azimuth = damp(this.aim.azimuth, this.aim.targetAzimuth, 3.4, dt);
        this.applyAim();
      }
    }

    this.recoil = Math.max(0, this.recoil - dt * 2.8);
    if (this.recoil > 0) {
      this.visual.gunPitch.position.x = 1.18 - this.recoil * 0.52;
    } else {
      this.visual.gunPitch.position.x = 1.18;
    }

    if (this.visual.antenna) {
      const sway = Math.sin(elapsed * 1.7 + this.facingSign) * 0.035 + Math.sin(elapsed * 3.2) * 0.012;
      this.visual.antenna.rotation.z = -0.05 + sway;
      this.visual.antenna.rotation.x = Math.cos(elapsed * 1.3) * 0.025;
    }

    if (effects) {
      this.emitEngineSmoke(effects, dt);
      if (this.isMoving) this.emitTrackDust(effects, dt);
    }

    if (this.active) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3.4);
      this.selectionRing.visible = true;
      this.selectionRing.userData.ring.material.opacity = 0.22 + pulse * 0.24;
      this.selectionRing.userData.innerRing.material.opacity = 0.12 + pulse * 0.16;
      this.selectionRing.rotation.y += dt * 0.12;
    }
  }

  emitEngineSmoke(effects, dt) {
    if (this.alive) {
      this.engineSmokeTimer += dt;
      if (this.engineSmokeTimer > 0.48) {
        this.engineSmokeTimer = 0;
        for (const anchor of this.visual.exhaustAnchors) {
          anchor.getWorldPosition(_muzzle);
          effects?.smoke({
            position: _muzzle,
            velocity: new THREE.Vector3(0.15 * this.facingSign, 0.45, 0.05),
            size: 0.45,
            life: 2.2,
            opacity: 0.16,
            color: 0x6d7568,
          });
        }
      }
    }
  }

  emitDamageEffects(effects, dt) {
    if (!effects) return;
    const ratio = this.getHealthRatio();
    if (ratio < 0.52) {
      this.damageSmokeTimer += dt;
      const interval = ratio < 0.25 ? 0.12 : 0.28;
      if (this.damageSmokeTimer > interval) {
        this.damageSmokeTimer = 0;
        const world = new THREE.Vector3();
        this.visual.turretSmokeAnchor.getWorldPosition(world);
        world.x += (Math.random() - 0.5) * 0.8;
        effects.smoke({
          position: world,
          velocity: new THREE.Vector3((Math.random() - 0.3) * 0.6, 1.1 + Math.random() * 0.8, (Math.random() - 0.5) * 0.5),
          size: 0.7 + Math.random() * 0.8,
          life: 2.5 + Math.random() * 1.5,
          opacity: 0.34,
          color: 0x3e413d,
        });
      }
    }
    if (ratio < 0.28) {
      this.fireTimer = (this.fireTimer ?? 0) + dt;
      if (this.fireTimer > 0.18) {
        this.fireTimer = 0;
        const world = new THREE.Vector3();
        this.visual.turretSmokeAnchor.getWorldPosition(world);
        effects.flame({
          position: world,
          velocity: new THREE.Vector3((Math.random() - 0.5) * 0.4, 1.4, (Math.random() - 0.5) * 0.4),
          size: 0.55,
          life: 0.45,
        });
      }
    }
  }

  emitWreckEffects(effects, dt) {
    if (!effects) return;
    this.smokeTimer += dt;
    if (this.smokeTimer > 0.09) {
      this.smokeTimer = 0;
      const world = new THREE.Vector3();
      this.visual.turretSmokeAnchor.getWorldPosition(world);
      effects.smoke({
        position: world,
        velocity: new THREE.Vector3((Math.random() - 0.4) * 0.8, 1.6 + Math.random() * 1.4, (Math.random() - 0.5) * 0.7),
        size: 1.0 + Math.random() * 1.5,
        life: 3.5 + Math.random() * 2.5,
        opacity: 0.45,
        color: 0x24241f,
      });
      if (Math.random() > 0.55) {
        effects.flame({
          position: world,
          velocity: new THREE.Vector3((Math.random() - 0.5) * 0.7, 1.7, (Math.random() - 0.5) * 0.7),
          size: 0.7,
          life: 0.55,
        });
      }
    }
  }

  dispose() {
    this.scene.remove(this.model);
    this.model.traverse((child) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach((material) => material.dispose());
        else child.material.dispose();
      }
    });
  }
}
