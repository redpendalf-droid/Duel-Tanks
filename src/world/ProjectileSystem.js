import * as THREE from 'three';
import { BALLISTICS } from '../core/GameConfig.js';
import {
  PHASE,
  advanceProjectile,
  createShotLaunches,
} from '../gameplay/Ballistics.js';
import { payloadOf } from '../gameplay/WeaponSpec.js';
import { planTankJump } from '../gameplay/TankJump.js';
import { getStageAmmo } from '../gameplay/AmmoCatalog.js';
import { createRadialGlowTexture } from './TextureFactory.js';

const UP = new THREE.Vector3(0, 1, 0);
const _velocity = new THREE.Vector3();
const _position = new THREE.Vector3();
const _muzzle = new THREE.Vector3();

let projectileId = 0;

class Volley {
  constructor({ ownerTank, ammo, onComplete, onImpact, prediction, onEvent }) {
    this.id = ++projectileId;
    this.ownerTank = ownerTank;
    this.ammo = ammo;
    this.projectiles = new Set();
    this.impacts = [];
    this.onComplete = onComplete;
    this.onImpact = onImpact;
    this.onEvent = onEvent;
    this.prediction = prediction;
    this.done = false;
    this.pending = [];
    this.scheduled = [];
    this.resolutions = [];
    this.elapsedSteps = 0;
    this.startedAt = performance.now();
  }

  add(projectile) {
    projectile.volley = this;
    this.projectiles.add(projectile);
  }

  remove(projectile) {
    this.projectiles.delete(projectile);
    this.finishIfIdle();
  }

  finishIfIdle() {
    if (!this.projectiles.size && !this.pending.length && !this.scheduled.length) this.finish();
  }

  resolveDueImpacts() {
    while (this.scheduled.length && this.scheduled[0].step <= this.elapsedSteps) {
      this.scheduled.shift().resolve();
    }
    this.finishIfIdle();
  }

  recordImpact(impact) {
    this.impacts.push(impact);
    this.onImpact?.(impact, this);
  }

  finish() {
    if (this.done) return;
    this.done = true;
    for (const resolve of this.resolutions) resolve();
    this.resolutions.length = 0;
    this.onComplete?.({
      volley: this,
      impacts: this.impacts,
      prediction: this.prediction,
      owner: this.ownerTank,
      ammo: this.ammo,
    });
  }
}

class Projectile {
  constructor({
    system,
    volley,
    ammo,
    state,
    ownerTank,
    isBomblet = false,
    prediction = null,
    targetPoint = null,
  }) {
    this.system = system;
    this.volley = volley;
    this.ammo = ammo;
    this.state = state;
    this.ownerTank = ownerTank;
    this.isBomblet = isBomblet;
    this.prediction = prediction;
    this.active = true;
    // Which generation of the split tree this projectile belongs to.
    this.stage = state.stage ?? 0;
    // Fragments hit with their own declared strength and colour.
    this.effectiveAmmo = getStageAmmo(ammo, this.stage);
    this.targetPoint = targetPoint;
    this.trace = payloadOf(ammo, 'tracer');
    this.tunnelPath = null;
    this.trailDistance = 0;
    this.lastTrailPosition = new THREE.Vector3(state.position.x, state.position.y, state.position.z);
    this.smokeTimer = 0;
    this.bounces = 0;
    this.dustTimer = 0;
    this.visual = this.createVisual();
    this.visual.position.set(state.position.x, state.position.y, state.position.z);
    system.scene.add(this.visual);
    this.pathTimer = 0;
    this.pathCount = 0;
    this.pathPositions = new Float32Array(512 * 3);
    this.pathGeometry = new THREE.BufferGeometry();
    this.pathAttribute = new THREE.BufferAttribute(this.pathPositions, 3);
    this.pathAttribute.setUsage(THREE.DynamicDrawUsage);
    this.pathGeometry.setAttribute('position', this.pathAttribute);
    this.pathGeometry.setDrawRange(0, 0);
    this.pathLine = new THREE.Line(
      this.pathGeometry,
      new THREE.LineBasicMaterial({
        color: this.effectiveAmmo.presentation.trailColor,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.pathLine.frustumCulled = false;
    this.pathLine.renderOrder = 6;
    this.visual.userData.trail = this.pathLine;
    system.scene.add(this.pathLine);
    this.pushPathPoint(this.state.position);
  }

  pushPathPoint(position) {
    if (this.pathCount >= 512) return;
    this.pathPositions[this.pathCount * 3] = position.x;
    this.pathPositions[this.pathCount * 3 + 1] = position.y;
    this.pathPositions[this.pathCount * 3 + 2] = position.z;
    this.pathCount += 1;
    this.pathGeometry.setDrawRange(0, this.pathCount);
    this.pathAttribute.needsUpdate = true;
  }

  createVisual() {
    const group = new THREE.Group();
    const scale = this.effectiveAmmo.presentation.projectileScale ?? 1;
    const isBomblet = this.isBomblet;
    const size = (isBomblet ? 0.24 : 0.32) * scale;

    const material = new THREE.MeshStandardMaterial({
      color: this.effectiveAmmo.presentation.shellColor,
      emissive: this.effectiveAmmo.presentation.shellColor,
      emissiveIntensity: isBomblet ? 2.2 : 3.2,
      roughness: 0.24,
      metalness: 0.58,
      toneMapped: true,
    });
    const geometry = this.effectiveAmmo.presentation.sphere
      ? new THREE.SphereGeometry(size * 0.72, 12, 8)
      : new THREE.CapsuleGeometry(size * 0.42, size * 2.3, 4, 8);
    const shell = new THREE.Mesh(geometry, material);
    shell.castShadow = false;
    group.add(shell);

    const glowMaterial = new THREE.SpriteMaterial({
      map: this.system.glowTexture,
      color: this.effectiveAmmo.presentation.trailColor,
      transparent: true,
      opacity: isBomblet ? 0.55 : 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const glow = new THREE.Sprite(glowMaterial);
    glow.scale.setScalar(isBomblet ? 1.25 : 2.6);
    group.add(glow);
    group.userData.shell = shell;
    return group;
  }

  orientVisual() {
    _velocity.set(this.state.velocity.x, this.state.velocity.y, this.state.velocity.z);
    if (_velocity.lengthSq() > 0.0001) {
      _velocity.normalize();
      this.visual.quaternion.setFromUnitVectors(UP, _velocity);
    }
    this.visual.position.set(this.state.position.x, this.state.position.y, this.state.position.z);
    // A digging shell is under the heightfield: only its tunnel stays visible.
    this.visual.visible = !this.state.underground;
  }

  /** A ricochet: the shell survived the contact and keeps flying. */
  onBounce(event) {
    this.bounces += 1;
    _position.set(event.collision.point.x, event.collision.point.y, event.collision.point.z);
    this.system.effects.trail(_position.clone(), this.effectiveAmmo.presentation.trailColor, 0.55, 0.32);
    this.system.effects.smoke({
      position: _position.clone(),
      velocity: new THREE.Vector3(0, 1.1, 0),
      size: 0.24,
      life: 0.7,
      opacity: 0.2,
      color: 0xd8d0bd,
    });
    this.volley?.onEvent?.(event, this);
  }

  /** The shell switched to a ground phase: rolling or digging. */
  onTransition(event) {
    _position.set(event.collision.point.x, event.collision.point.y, event.collision.point.z);
    const digging = event.phase === PHASE.DIGGING;
    const puffs = digging ? 5 : 2;
    for (let i = 0; i < puffs; i += 1) {
      this.system.effects.smoke({
        position: new THREE.Vector3(_position.x + (i - puffs / 2) * 0.35, _position.y + 0.2, _position.z),
        velocity: new THREE.Vector3(0, digging ? 2.2 : 1.1, 0),
        size: digging ? 0.5 : 0.3,
        life: digging ? 1.3 : 0.8,
        opacity: digging ? 0.32 : 0.22,
        color: digging ? 0x9c8f74 : 0xd8d0bd,
      });
    }
    this.volley?.onEvent?.(event, this);
  }

  step(dt) {
    if (this.state.time >= BALLISTICS.maxFlightTime) {
      this.expire();
      return;
    }
    const event = advanceProjectile(this.state, dt, {
      context: this.system.collisionContext,
      ammo: this.ammo,
      ignoreTankId: this.ownerTank.id,
      targetPoint: this.targetPoint,
    });

    if (this.tunnelPath) this.tunnelPath.push({ ...(event?.collision?.point ?? this.state.position) });
    if (event?.type === 'impact') {
      this.impact(event.collision, event.scheduled);
      return;
    }
    if (event?.type === 'split') {
      this.split(event.children, event.burstEffect);
      return;
    }
    if (event?.type === 'bounce') {
      if (event.collision.continues) {
        this.pushPathPoint(event.collision.point);
        this.queueImpact(event.collision, event.impactVelocity);
      }
      this.onBounce(event);
    }
    if (event?.type === 'transition') {
      if (event.phase === PHASE.DIGGING && this.effectiveAmmo.terrain?.mode === 'tunnel') {
        this.tunnelPath = [{ ...event.collision.point }];
      }
      this.onTransition(event);
    }
    if (event) {
      if (event.type === 'trigger') this.volley.onEvent?.(event, this);
      this.pushPathPoint(this.state.position);
      this.orientVisual();
      return;
    }

    // Tracer puffs are emitted by travelled distance, not framerate.
    _position.set(this.state.position.x, this.state.position.y, this.state.position.z);
    this.pathTimer += dt;
    if (this.pathTimer >= 0.07) {
      this.pathTimer = 0;
      this.pushPathPoint(_position);
    }
    const distance = _position.distanceTo(this.lastTrailPosition);
    this.trailDistance += distance;
    this.lastTrailPosition.copy(_position);
    if (this.trailDistance > (this.effectiveAmmo.presentation.trail?.sampleThreshold ?? 1.1)) {
      this.trailDistance = 0;
      if (this.state.underground && this.effectiveAmmo.presentation.trail?.surfaceDust) {
        const surface = this.system.terrain.heightAt(_position.x, _position.z);
        if (surface >= _position.y && surface - _position.y <= this.effectiveAmmo.terrain.boreRadius * 2) {
          this.system.effects.smoke({
            position: new THREE.Vector3(_position.x, surface + 0.15, _position.z),
            velocity: new THREE.Vector3(0, 1.4, 0), size: 0.42, life: 0.75, opacity: 0.24, color: 0xb29a78,
          });
        }
        this.orientVisual();
        return;
      }
      this.system.effects.trail(
        _position.clone(),
        this.effectiveAmmo.presentation.trailColor,
        this.isBomblet ? 0.58 : this.effectiveAmmo.presentation.projectileScale ?? 1,
        this.isBomblet ? 0.32 : 0.48,
      );
      const smokeEvery = this.effectiveAmmo.presentation.trail?.smokeEvery ?? 0;
      if (smokeEvery > 0 && !this.isBomblet) {
        this.smokeTimer += 1;
        if (this.smokeTimer % smokeEvery === 0) {
          this.system.effects.smoke({
            position: _position.clone(),
            velocity: new THREE.Vector3(0, 0.2, 0),
            size: 0.3,
            life: 1.3,
            opacity: 0.1,
            color: 0x8b8577,
          });
        }
      }
    }
    this.orientVisual();
  }

  split(states, burstEffect) {
    if (!this.active) return;
    this.active = false;
    _position.set(this.state.position.x, this.state.position.y, this.state.position.z);
    const color = getStageAmmo(this.ammo, this.stage + 1).presentation.trailColor;
    if (burstEffect === 'hail' && this.system.effects.hailBurst) {
      this.system.effects.hailBurst({ position: _position.clone(), color });
    } else {
      this.system.effects.airburst({ position: _position.clone(), color });
    }
    this.system.removeVisual(this.visual);

    for (const state of states) {
      const bomblet = new Projectile({
        system: this.system,
        volley: this.volley,
        ammo: this.ammo,
        state,
        ownerTank: this.ownerTank,
        isBomblet: true,
        prediction: this.prediction,
        targetPoint: this.targetPoint,
      });
      this.volley.add(bomblet);
      this.system.projectiles.push(bomblet);
    }
    this.volley.remove(this);
  }

  impact(collision, scheduled) {
    this.active = false;
    this.pushPathPoint(collision.point);
    const { effects } = this.system;
    const { presentation } = this.effectiveAmmo;
    if (collision.beam) {
      const { from } = collision.beam;
      const to = collision.point;
      if (presentation.beam && effects.beam) {
        effects.beam({ from, to, color: presentation.trailColor, ...presentation.beam });
      } else {
        effects.trace?.({ positions: new Float32Array([from.x, from.y, from.z, to.x, to.y, to.z]), color: presentation.trailColor });
      }
    } else if (this.trace) {
      effects.trace?.({
        positions: this.pathPositions.slice(0, this.pathCount * 3),
        color: this.trace.color,
        life: this.trace.life,
      });
    } else if (collision.type !== 'out' && payloadOf(this.effectiveAmmo, 'explosion')?.radius === 0) {
      effects.trail?.(new THREE.Vector3(collision.point.x, collision.point.y, collision.point.z), presentation.trailColor, 1.4, 0.35);
    }
    this.system.removeVisual(this.visual);
    if (scheduled?.length) {
      const { elapsedSteps } = this.volley;
      const velocity = { ...this.state.velocity };
      const bounces = this.bounces;
      this.volley.scheduled.push({ step: elapsedSteps, collision, resolve: () => this.resolveImpact(collision, velocity, bounces) });
      for (const { delaySteps, collision: contact } of scheduled) {
        this.volley.scheduled.push({
          step: elapsedSteps + delaySteps,
          collision: contact,
          resolve: () => this.resolveImpact(contact, velocity, bounces),
        });
      }
      this.volley.scheduled.sort((a, b) => a.step - b.step);
    } else {
      this.queueImpact(collision, this.state.velocity);
    }
    this.volley.remove(this);
  }

  queueImpact(collision, velocity) {
    const impactVelocity = { ...velocity };
    const bounces = this.bounces;
    this.volley.resolutions.push(() => this.resolveImpact(collision, impactVelocity, bounces));
  }

  resolveImpact(collision, impactVelocity, bounces) {
    if (collision.type === 'out') {
      if (this.tunnelPath && !this.trace) this.system.combat.carveShotTunnel(this.effectiveAmmo, this.tunnelPath.slice(0, -1));
      return;
    }
    const impact = {
      ...collision,
      tankId: collision.tankId ?? null,
      ammoId: this.ammo.id,
      stage: this.stage,
      isBomblet: this.isBomblet,
      bounces,
      rolled: collision.rolled === true,
      underground: collision.underground === true,
    };
    if (impact.dud) {
      this.system.effects.smoke({
        position: new THREE.Vector3(collision.point.x, collision.point.y, collision.point.z),
        velocity: new THREE.Vector3(0, 0.8, 0),
        size: 0.4,
        life: 1.4,
        opacity: 0.2,
        color: 0x847e6e,
      });
    }
    const explosion = !impact.dud && !impact.trace && payloadOf(this.effectiveAmmo, 'explosion');
    impact.summary = explosion ? this.system.combat.resolveExplosion({
      position: collision.point,
      ammo: this.effectiveAmmo,
      ownerTank: this.ownerTank,
      impactType: collision.type,
      directTankId: collision.tankId ?? null,
      underground: collision.underground === true,
      tunnelPath: this.tunnelPath,
      impactVelocity,
    }) : { totalDamage: 0, hits: [], destroyed: [], crater: false, dud: impact.dud };
    this.volley.recordImpact(impact);
  }

  expire() {
    if (!this.active) return;
    this.active = false;
    this.system.removeVisual(this.visual);
    this.volley.resolutions.push(() => this.volley.recordImpact({
      point: {
        x: this.state.position.x,
        y: this.state.position.y,
        z: this.state.position.z,
      },
      type: 'expired',
      time: this.state.time,
      ammoId: this.ammo.id,
      summary: { totalDamage: 0, hits: [], destroyed: [], crater: false, expired: true },
    }));
    this.volley.remove(this);
  }

  dispose() {
    this.system.removeVisual(this.visual);
  }
}

export class ProjectileSystem {
  constructor({ scene, terrain, tanks, effects, combat }) {
    this.scene = scene;
    this.terrain = terrain;
    this.tanks = tanks;
    this.effects = effects;
    this.combat = combat;
    this.projectiles = [];
    this.volleys = [];
    this.accumulator = 0;
    this.glowTexture = createRadialGlowTexture(128);
    this.collisionContext = {
      terrain: this.terrain,
      tanks: this.tanks,
    };
  }

  removeVisual(visual) {
    const trail = visual.userData?.trail;
    if (trail) {
      this.scene.remove(trail);
      trail.geometry.dispose();
      trail.material.dispose();
    }
    this.scene.remove(visual);
    visual.traverse((child) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach((material) => material.dispose());
        else child.material.dispose();
      }
    });
  }

  launch({
    shot,
    ammo,
    ownerTank,
    prediction = null,
    targetPoint = null,
    onImpact = null,
    onComplete = null,
    onEvent = null,
  }) {
    const volley = new Volley({
      ownerTank,
      ammo,
      onComplete,
      onImpact,
      onEvent,
      prediction,
    });
    this.volleys.push(volley);
    this.combat.activeVolleys.add(volley);

    if (ammo.delivery === 'self') {
      volley.jump = planTankJump({ shot, ...this.collisionContext, owner: ownerTank });
      ownerTank.applyJumpFrame(volley.jump.path[0], true);
    } else {
      volley.pending = createShotLaunches(shot, ammo);
      volley.targetPoint = targetPoint;
      this.spawnDueProjectiles(volley);
    }
    return volley;
  }

  spawnDueProjectiles(volley) {
    while (volley.pending.length && volley.pending[0].delaySteps <= volley.elapsedSteps) {
      const { state, delaySteps } = volley.pending.shift();
      const projectile = new Projectile({
        system: this,
        volley,
        ammo: volley.ammo,
        state,
        ownerTank: volley.ownerTank,
        prediction: volley.prediction,
        targetPoint: volley.targetPoint,
      });
      volley.add(projectile);
      this.projectiles.push(projectile);
      if (delaySteps > 0) volley.onEvent?.({ type: 'launch', state }, projectile);
    }
  }

  update(dt) {
    this.accumulator += dt;
    const fixed = BALLISTICS.fixedStep;
    let steps = 0;
    while (this.accumulator >= fixed && this.volleys.length && steps < BALLISTICS.maxStepsPerFrame) {
      this.accumulator -= fixed;
      steps += 1;
      for (const volley of this.volleys) {
        this.spawnDueProjectiles(volley);
        volley.elapsedSteps += 1;
        if (volley.jump) {
          const { path, landing } = volley.jump;
          const airborne = volley.elapsedSteps < path.length - 1;
          const point = path[Math.min(volley.elapsedSteps, path.length - 1)];
          volley.ownerTank.applyJumpFrame(point, airborne);
          if (!airborne) {
            volley.recordImpact({ ...landing, ammoId: volley.ammo.id });
            volley.finish();
          }
        }
      }
      // Newly split fragments begin on the following tick. Ordinary payloads
      // wait for the volley; scheduled bursts resolve on their own ticks.
      for (const projectile of [...this.projectiles]) projectile.step(fixed);
      for (const volley of this.volleys) {
        if (volley.scheduled.length) volley.resolveDueImpacts();
      }
      this.projectiles = this.projectiles.filter((projectile) => projectile.active);
      this.volleys = this.volleys.filter((volley) => {
        if (volley.done) this.combat.activeVolleys.delete(volley);
        return !volley.done;
      });
    }
    if (!this.volleys.length) this.accumulator = 0;
  }

  getFocusPoint() {
    const jumping = this.volleys.find((volley) => volley.jump && !volley.done);
    if (jumping) {
      const tank = jumping.ownerTank;
      return new THREE.Vector3(tank.x, tank.baseY, tank.z);
    }
    for (const projectile of this.projectiles) {
      if (projectile.active) {
        return new THREE.Vector3(
          projectile.state.position.x,
          projectile.state.position.y,
          projectile.state.position.z,
        );
      }
    }
    const scheduled = this.volleys.find((volley) => volley.scheduled.length)?.scheduled[0];
    if (scheduled) {
      const { x, y, z } = scheduled.collision.point;
      return new THREE.Vector3(x, y, z);
    }
    return null;
  }

  getActiveCount() {
    return this.projectiles.length + this.volleys.reduce((count, volley) => count + volley.scheduled.length, 0);
  }

  clear() {
    for (const projectile of this.projectiles) {
      projectile.active = false;
      this.removeVisual(projectile.visual);
    }
    this.projectiles.length = 0;
    for (const volley of this.volleys) {
      if (volley.jump && !volley.done) volley.ownerTank.applyJumpFrame(volley.jump.path[0], false);
    }
    this.volleys.length = 0;
    this.accumulator = 0;
    this.combat?.activeVolleys.clear();
  }

  dispose() {
    this.clear();
    this.glowTexture.dispose();
  }
}
