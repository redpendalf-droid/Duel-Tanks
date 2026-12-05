import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createArmorTexture } from './TextureFactory.js';

const TRACK_MATERIAL = new THREE.MeshStandardMaterial({
  color: 0x171a17,
  roughness: 0.82,
  metalness: 0.45,
});
const TRACK_EDGE_MATERIAL = new THREE.MeshStandardMaterial({
  color: 0x242723,
  roughness: 0.72,
  metalness: 0.55,
});
const DARK_METAL = new THREE.MeshStandardMaterial({
  color: 0x262b28,
  roughness: 0.48,
  metalness: 0.75,
});
const RUBBER = new THREE.MeshStandardMaterial({
  color: 0x111311,
  roughness: 0.94,
  metalness: 0.08,
});
const STEEL = new THREE.MeshStandardMaterial({
  color: 0x555c55,
  roughness: 0.36,
  metalness: 0.88,
});
const GLASS_MATERIAL = new THREE.MeshStandardMaterial({
  color: 0x1b2527,
  roughness: 0.16,
  metalness: 0.5,
  emissive: 0x1b3438,
  emissiveIntensity: 0.6,
});

function roundedBox(width, height, depth, radius = 0.08) {
  return new RoundedBoxGeometry(width, height, depth, 2, radius);
}

function createHullGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(-3.3, 0.72);
  shape.lineTo(2.95, 0.72);
  shape.lineTo(3.6, 1.12);
  shape.lineTo(3.48, 1.72);
  shape.lineTo(2.38, 2.18);
  shape.lineTo(-2.62, 2.18);
  shape.lineTo(-3.24, 1.72);
  shape.closePath();

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 2.64,
    bevelEnabled: true,
    bevelThickness: 0.07,
    bevelSize: 0.07,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geometry.translate(0, 0, -1.32);
  geometry.computeVertexNormals();
  return geometry;
}

function createTurretGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(-1.45, 0.08);
  shape.lineTo(1.35, 0.08);
  shape.lineTo(1.67, 0.3);
  shape.lineTo(1.48, 0.94);
  shape.lineTo(0.84, 1.16);
  shape.lineTo(-0.92, 1.13);
  shape.lineTo(-1.48, 0.78);
  shape.closePath();

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 2.06,
    bevelEnabled: true,
    bevelThickness: 0.09,
    bevelSize: 0.09,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geometry.translate(0, 0, -1.03);
  geometry.computeVertexNormals();
  return geometry;
}

function addMesh(parent, geometry, material, position = [0, 0, 0], rotation = [0, 0, 0]) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.rotation.set(...rotation);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addTrack(parent, side, materials) {
  const z = side * 1.5;
  const track = new THREE.Group();
  track.position.z = z;

  addMesh(track, roundedBox(6.9, 1.02, 0.68, 0.28), TRACK_MATERIAL, [0, 0.68, 0]);
  addMesh(track, roundedBox(7.05, 0.16, 0.98, 0.06), materials.secondary, [0, 1.34, 0]);
  addMesh(track, roundedBox(7.05, 0.16, 0.98, 0.06), materials.secondary, [0, 0.13, 0]);

  const treadGeometry = roundedBox(0.46, 0.13, 0.78, 0.035);
  const treads = new THREE.InstancedMesh(treadGeometry, TRACK_EDGE_MATERIAL, 26);
  const matrix = new THREE.Matrix4();
  let instance = 0;
  for (let i = 0; i < 13; i += 1) {
    const x = -3.0 + i * 0.5;
    matrix.makeTranslation(x, 1.23, 0);
    treads.setMatrixAt(instance, matrix);
    instance += 1;
    matrix.makeTranslation(x, 0.13, 0);
    treads.setMatrixAt(instance, matrix);
    instance += 1;
  }
  treads.castShadow = true;
  treads.receiveShadow = true;
  track.add(treads);

  const wheelGeometry = new THREE.CylinderGeometry(0.47, 0.47, 0.2, 18);
  const hubGeometry = new THREE.CylinderGeometry(0.2, 0.2, 0.225, 12);
  for (let i = 0; i < 5; i += 1) {
    const x = -2.35 + i * 1.16;
    const wheel = addMesh(track, wheelGeometry, RUBBER, [x, 0.68, side * 0.33], [Math.PI / 2, 0, 0]);
    wheel.receiveShadow = true;
    addMesh(track, hubGeometry, DARK_METAL, [x, 0.68, side * 0.345], [Math.PI / 2, 0, 0]);
  }

  const sprocket = addMesh(
    track,
    new THREE.CylinderGeometry(0.5, 0.5, 0.17, 12),
    DARK_METAL,
    [3.2, 0.73, side * 0.3],
    [Math.PI / 2, 0, 0],
  );
  sprocket.receiveShadow = true;
  addMesh(
    track,
    new THREE.CylinderGeometry(0.33, 0.33, 0.18, 8),
    TRACK_EDGE_MATERIAL,
    [-3.15, 0.73, side * 0.3],
    [Math.PI / 2, 0, 0],
  );

  parent.add(track);
  return track;
}

function addFenderDetails(parent, side, materials) {
  const z = side * 1.83;
  addMesh(parent, roundedBox(1.15, 0.12, 0.24, 0.03), DARK_METAL, [2.55, 1.22, z]);
  addMesh(parent, roundedBox(0.85, 0.26, 0.32, 0.04), materials.secondary, [-2.7, 1.3, z]);

  const mud = new THREE.MeshStandardMaterial({
    color: 0x4a3d2b,
    roughness: 1,
    metalness: 0,
    transparent: true,
  });
  addMesh(parent, roundedBox(1.4, 0.06, 0.48, 0.02), mud, [2.1, 1.42, z * 0.98], [0, 0, -0.06]);
}

export function buildTankModel(identity) {
  const root = new THREE.Group();
  root.name = `TankModel_${identity.callsign}`;
  const tilt = new THREE.Group();
  tilt.name = 'TerrainTilt';
  root.add(tilt);

  const armorMap = createArmorTexture(256, identity.callsign.length * 97 + 19);
  const materials = {
    primary: new THREE.MeshStandardMaterial({
      color: identity.baseColor,
      map: armorMap,
      roughness: 0.58,
      metalness: 0.16,
    }),
    secondary: new THREE.MeshStandardMaterial({
      color: identity.secondaryColor,
      map: armorMap,
      roughness: 0.66,
      metalness: 0.14,
    }),
    accent: new THREE.MeshStandardMaterial({
      color: identity.accent,
      emissive: identity.accent,
      emissiveIntensity: 0.65,
      roughness: 0.35,
      metalness: 0.34,
    }),
    accentDim: new THREE.MeshStandardMaterial({
      color: identity.accent,
      emissive: identity.accent,
      emissiveIntensity: 0.14,
      roughness: 0.6,
      metalness: 0.3,
    }),
    dirt: new THREE.MeshStandardMaterial({
      color: identity.damagedColor,
      roughness: 0.96,
      metalness: 0.04,
    }),
    glass: GLASS_MATERIAL,
  };

  // Tracks and lower hull.
  const tracks = [addTrack(tilt, -1, materials), addTrack(tilt, 1, materials)];
  addFenderDetails(tilt, -1, materials);
  addFenderDetails(tilt, 1, materials);

  // Side skirts and bolted add-on armor.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i += 1) {
      const x = -1.75 + i * 1.75;
      addMesh(
        tilt,
        roundedBox(1.62, 0.52, 0.1, 0.035),
        materials.secondary,
        [x, 1.63, side * 1.88],
        [0, 0, 0.015 * side],
      );
      addMesh(tilt, roundedBox(1.72, 0.07, 0.14, 0.02), DARK_METAL, [x, 1.9, side * 1.9]);
      for (const boltX of [-0.58, 0, 0.58]) {
        addMesh(
          tilt,
          new THREE.CylinderGeometry(0.045, 0.045, 0.05, 6),
          STEEL,
          [x + boltX, 1.63, side * 1.94],
          [Math.PI / 2, 0, 0],
        );
      }
    }
  }

  addMesh(tilt, createHullGeometry(), materials.primary);
  addMesh(tilt, roundedBox(5.0, 0.14, 2.35, 0.06), materials.primary, [-0.1, 2.21, 0]);

  // Glacis applique and towing eyes.
  addMesh(tilt, roundedBox(0.5, 0.46, 2.3, 0.06), materials.secondary, [3.02, 1.67, 0], [0, 0, -0.34]);
  addMesh(tilt, roundedBox(0.16, 0.18, 0.6, 0.03), STEEL, [3.58, 1.02, -0.72]);
  addMesh(tilt, roundedBox(0.16, 0.18, 0.6, 0.03), STEEL, [3.58, 1.02, 0.72]);

  // Engine deck, grilles, stowage and exhausts.
  addMesh(tilt, roundedBox(1.9, 0.07, 2.1, 0.02), DARK_METAL, [-1.55, 2.3, 0]);
  for (let i = 0; i < 7; i += 1) {
    addMesh(tilt, roundedBox(0.06, 0.09, 1.95, 0.015), TRACK_EDGE_MATERIAL, [-2.25 + i * 0.22, 2.35, 0]);
  }
  addMesh(tilt, roundedBox(0.95, 0.3, 0.7, 0.06), materials.secondary, [-2.25, 2.38, -0.82]);
  addMesh(tilt, roundedBox(1.0, 0.32, 0.72, 0.06), materials.secondary, [-2.25, 2.38, 0.82]);
  addMesh(tilt, new THREE.CylinderGeometry(0.11, 0.13, 1.5, 10), DARK_METAL, [-3.0, 2.72, -0.72], [0, 0, -0.28]);
  addMesh(tilt, new THREE.CylinderGeometry(0.11, 0.13, 1.5, 10), DARK_METAL, [-3.0, 2.72, 0.72], [0, 0, -0.28]);

  const stowage = addMesh(tilt, roundedBox(1.15, 0.45, 0.62, 0.07), materials.dirt, [-1.4, 2.42, -1.02], [0, 0.08, 0]);
  stowage.rotation.y = 0.04;
  addMesh(tilt, new THREE.CylinderGeometry(0.19, 0.19, 1.5, 10), materials.dirt, [-2.5, 2.53, 0.85], [0, 0, Math.PI / 2]);

  // Headlights and front sensors.
  for (const z of [-0.9, 0.9]) {
    addMesh(
      tilt,
      new THREE.CylinderGeometry(0.17, 0.2, 0.16, 12),
      DARK_METAL,
      [3.47, 1.77, z],
      [0, 0, Math.PI / 2],
    );
    addMesh(
      tilt,
      new THREE.CircleGeometry(0.125, 12),
      new THREE.MeshStandardMaterial({
        color: 0xffdda2,
        emissive: 0xffc66b,
        emissiveIntensity: 2.2,
        roughness: 0.2,
      }),
      [3.57, 1.77, z],
      [0, Math.PI / 2, 0],
    );
  }
  addMesh(tilt, roundedBox(0.2, 0.2, 0.5, 0.03), materials.accent, [3.23, 2.04, 0]);

  // Side accent stripes and forged numbers: emissive slashes read as unit ID.
  for (const z of [-1.84, 1.84]) {
    addMesh(tilt, roundedBox(0.85, 0.08, 0.035, 0.015), materials.accent, [-0.65, 1.55, z]);
    addMesh(tilt, roundedBox(0.36, 0.07, 0.035, 0.012), materials.accent, [0.45, 1.55, z]);
  }

  // Tow cable along the left flank.
  const cableCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(2.45, 1.44, -1.86),
    new THREE.Vector3(0.8, 1.35, -1.9),
    new THREE.Vector3(-1.6, 1.42, -1.87),
    new THREE.Vector3(-2.75, 1.55, -1.78),
  ]);
  addMesh(tilt, new THREE.TubeGeometry(cableCurve, 24, 0.025, 6, false), DARK_METAL);

  // Turret assembly.
  const turret = new THREE.Group();
  turret.name = 'Turret';
  turret.position.set(-0.05, 2.23, 0);
  tilt.add(turret);

  addMesh(turret, new THREE.CylinderGeometry(1.56, 1.68, 0.18, 16), materials.secondary, [0, 0.02, 0]);
  addMesh(turret, createTurretGeometry(), materials.primary, [0, 0.09, 0]);
  addMesh(turret, roundedBox(1.15, 0.18, 2.2, 0.04), materials.secondary, [0.25, 1.24, 0], [0, 0, -0.08]);

  // Sloped cheek applique plates.
  addMesh(turret, roundedBox(0.42, 0.66, 0.9, 0.06), materials.secondary, [1.27, 0.48, -0.62], [0, 0.3, 0.2]);
  addMesh(turret, roundedBox(0.42, 0.66, 0.9, 0.06), materials.secondary, [1.27, 0.48, 0.62], [0, -0.3, 0.2]);

  // Rear stowage basket.
  addMesh(turret, roundedBox(0.72, 0.54, 1.65, 0.05), DARK_METAL, [-1.55, 0.46, 0]);
  for (let i = 0; i < 5; i += 1) {
    addMesh(turret, roundedBox(0.04, 0.56, 0.035, 0.01), TRACK_EDGE_MATERIAL, [-1.9, 0.46, -0.7 + i * 0.35]);
  }
  addMesh(turret, roundedBox(0.88, 0.18, 1.6, 0.02), materials.accentDim, [-1.55, 0.77, 0]);

  // Commander cupola, optics and hatch.
  addMesh(turret, new THREE.CylinderGeometry(0.48, 0.52, 0.28, 12), materials.secondary, [-0.55, 1.34, -0.35]);
  addMesh(turret, new THREE.CylinderGeometry(0.4, 0.4, 0.08, 12), materials.primary, [-0.55, 1.51, -0.35]);
  addMesh(turret, roundedBox(0.26, 0.13, 0.36, 0.03), materials.accentDim, [-0.55, 1.56, -0.06]);
  addMesh(turret, roundedBox(0.18, 0.16, 0.26, 0.02), DARK_METAL, [-0.18, 1.41, -0.56]);
  addMesh(turret, roundedBox(0.16, 0.18, 0.3, 0.02), GLASS_MATERIAL, [-0.17, 1.43, -0.64]);

  // Machine gun on the cupola.
  addMesh(turret, new THREE.CylinderGeometry(0.035, 0.045, 0.75, 8), DARK_METAL, [0.02, 1.62, -0.35], [0, 0, -Math.PI / 2]);
  addMesh(turret, new THREE.CylinderGeometry(0.09, 0.09, 0.18, 8), DARK_METAL, [-0.2, 1.54, -0.35], [0, 0, Math.PI / 2]);

  // Antenna.
  const antennaMaterial = new THREE.MeshStandardMaterial({ color: 0x161a17, roughness: 0.75 });
  const antenna = addMesh(
    turret,
    new THREE.CylinderGeometry(0.018, 0.03, 2.5, 6),
    antennaMaterial,
    [-1.16, 1.95, 0.66],
    [0, 0, -0.05],
  );
  antenna.castShadow = false;

  // Smoke launchers.
  for (let i = 0; i < 3; i += 1) {
    addMesh(
      turret,
      new THREE.CylinderGeometry(0.075, 0.075, 0.36, 8),
      DARK_METAL,
      [0.3 + i * 0.17, 0.8, 0.98],
      [0.45, 0, Math.PI / 2.7],
    );
  }

  // Team beacon.
  const beacon = addMesh(
    turret,
    new THREE.SphereGeometry(0.08, 10, 8),
    materials.accent,
    [-0.14, 1.35, 0.78],
  );
  beacon.castShadow = false;

  // Gun: independently elevated group, barrel geometry along local +X.
  const gunPitch = new THREE.Group();
  gunPitch.name = 'GunPitch';
  gunPitch.position.set(1.18, 0.67, 0);
  turret.add(gunPitch);

  addMesh(gunPitch, new THREE.CylinderGeometry(0.42, 0.5, 0.3, 12), materials.secondary, [0.05, 0, 0], [0, 0, Math.PI / 2]);
  addMesh(gunPitch, roundedBox(0.6, 0.42, 0.78, 0.1), materials.primary, [0.32, 0, 0]);
  addMesh(gunPitch, new THREE.CylinderGeometry(0.115, 0.135, 3.55, 12), DARK_METAL, [2.05, 0, 0], [0, 0, Math.PI / 2]);
  addMesh(gunPitch, new THREE.CylinderGeometry(0.155, 0.155, 0.85, 12), materials.secondary, [1.7, 0, 0], [0, 0, Math.PI / 2]);
  addMesh(gunPitch, new THREE.CylinderGeometry(0.19, 0.19, 0.62, 10), DARK_METAL, [3.8, 0, 0], [0, 0, Math.PI / 2]);
  addMesh(gunPitch, roundedBox(0.34, 0.36, 0.24, 0.025), materials.accentDim, [3.58, 0, 0]);

  // Muzzle reference marker (not rendered).
  const muzzle = new THREE.Object3D();
  muzzle.name = 'Muzzle';
  muzzle.position.set(4.2, 0, 0);
  gunPitch.add(muzzle);

  const muzzleFlashAnchor = new THREE.Object3D();
  muzzleFlashAnchor.position.set(4.3, 0, 0);
  gunPitch.add(muzzleFlashAnchor);

  const exhaustAnchors = [
    new THREE.Object3D(),
    new THREE.Object3D(),
  ];
  exhaustAnchors[0].position.set(-3.0, 3.15, -0.72);
  exhaustAnchors[1].position.set(-3.0, 3.15, 0.72);
  tilt.add(exhaustAnchors[0]);
  tilt.add(exhaustAnchors[1]);

  const turretSmokeAnchor = new THREE.Object3D();
  turretSmokeAnchor.position.set(-0.5, 1.35, 0);
  turret.add(turretSmokeAnchor);

  return {
    root,
    tilt,
    tracks,
    turret,
    gunPitch,
    muzzle,
    muzzleFlashAnchor,
    exhaustAnchors,
    turretSmokeAnchor,
    barrel: gunPitch.children[2],
    antenna,
    materials,
    beacon,
  };
}
