import * as THREE from 'three';
import { makeValueNoise2D, mulberry32 } from '../core/MathUtils.js';

function createCanvas(size = 128) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

export function createRadialGlowTexture(size = 128) {
  const canvas = createCanvas(size);
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.16, 'rgba(255,246,214,0.95)');
  gradient.addColorStop(0.42, 'rgba(255,190,100,0.45)');
  gradient.addColorStop(0.75, 'rgba(255,140,60,0.09)');
  gradient.addColorStop(1, 'rgba(255,120,40,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createSoftCircleTexture(size = 64) {
  const canvas = createCanvas(size);
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.5, 'rgba(255,255,255,0.75)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createSmokeTexture(size = 128, seed = 18) {
  const canvas = createCanvas(size);
  const context = canvas.getContext('2d');
  const random = mulberry32(seed);
  context.clearRect(0, 0, size, size);

  for (let i = 0; i < 16; i += 1) {
    const radius = size * (0.09 + random() * 0.16);
    const x = size * (0.25 + random() * 0.5);
    const y = size * (0.25 + random() * 0.5);
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, 'rgba(255,255,255,0.23)');
    gradient.addColorStop(0.55, 'rgba(255,255,255,0.12)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }

  // Soft circular mask so the sprite never shows a square edge.
  const mask = context.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size / 2);
  mask.addColorStop(0, 'rgba(255,255,255,0)');
  mask.addColorStop(0.7, 'rgba(255,255,255,0.05)');
  mask.addColorStop(1, 'rgba(0,0,0,0.8)');
  context.globalCompositeOperation = 'destination-out';
  context.fillStyle = mask;
  context.fillRect(0, 0, size, size);
  context.globalCompositeOperation = 'source-over';

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createCloudTexture(size = 256, seed = 5) {
  const canvas = createCanvas(size);
  const context = canvas.getContext('2d');
  const random = mulberry32(seed);
  context.clearRect(0, 0, size, size);

  for (let i = 0; i < 28; i += 1) {
    const x = size * (0.12 + random() * 0.76);
    const y = size * (0.38 + random() * 0.28);
    const radius = size * (0.08 + random() * 0.14);
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, 'rgba(255,255,255,0.24)');
    gradient.addColorStop(0.6, 'rgba(255,255,255,0.1)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createArmorTexture(size = 256, seed = 33) {
  const canvas = createCanvas(size);
  const context = canvas.getContext('2d');
  const random = mulberry32(seed);
  const noise = makeValueNoise2D(seed + 17);
  const image = context.createImageData(size, size);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const coarse = noise(x * 0.028, y * 0.028) * 0.5 + 0.5;
      const fine = noise(x * 0.19, y * 0.11) * 0.5 + 0.5;
      const blotch = noise(x * 0.07 + 31, y * 0.07 - 12) * 0.5 + 0.5;
      let value = 0.92 - coarse * 0.09 - fine * 0.055;
      // Soft camouflage masses tint the armor without changing its base hue.
      if (blotch > 0.58) value -= 0.13 * Math.min(1, (blotch - 0.58) * 8);
      const index = (y * size + x) * 4;
      image.data[index] = 255 * value;
      image.data[index + 1] = 255 * value;
      image.data[index + 2] = 255 * value;
      image.data[index + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);

  // Chipped paint, rain streaks and a few bright scratches.
  context.globalAlpha = 0.26;
  for (let i = 0; i < 54; i += 1) {
    const x = random() * size;
    const y = random() * size;
    context.strokeStyle = random() > 0.55 ? '#ffffff' : '#6b6f68';
    context.lineWidth = 0.5 + random() * 1.5;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + (random() - 0.5) * 12, y + 4 + random() * 22);
    context.stroke();
  }
  context.globalAlpha = 0.18;
  for (let i = 0; i < 18; i += 1) {
    context.fillStyle = '#4b4d45';
    context.fillRect(random() * size, random() * size, 1 + random() * 3, 18 + random() * 42);
  }
  context.globalAlpha = 1;

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1.2, 1.2);
  texture.anisotropy = 4;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createScorchTexture(size = 128) {
  const canvas = createCanvas(size);
  const context = canvas.getContext('2d');
  const image = context.createImageData(size, size);
  const noise = makeValueNoise2D(711);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x / size - 0.5) * 2;
      const dy = (y / size - 0.5) * 2;
      const radius = Math.hypot(dx, dy);
      const grain = noise(x * 0.18, y * 0.18) * 0.3 + 0.7;
      const alpha = Math.max(0, 1 - radius) ** 1.45 * grain;
      const index = (y * size + x) * 4;
      image.data[index] = 22;
      image.data[index + 1] = 18;
      image.data[index + 2] = 13;
      image.data[index + 3] = alpha * 255;
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
