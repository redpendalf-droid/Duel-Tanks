export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const lerp = (a, b, t) => a + (b - a) * t;

export const inverseLerp = (a, b, value) => {
  if (a === b) return 0;
  return clamp((value - a) / (b - a), 0, 1);
};

export const smoothstep = (edge0, edge1, value) => {
  const t = inverseLerp(edge0, edge1, value);
  return t * t * (3 - 2 * t);
};

export const smootherstep = (edge0, edge1, value) => {
  const t = inverseLerp(edge0, edge1, value);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

export const damp = (current, target, lambda, dt) =>
  lerp(current, target, 1 - Math.exp(-lambda * dt));

export const dampVector = (current, target, lambda, dt) => {
  const t = 1 - Math.exp(-lambda * dt);
  current.x = lerp(current.x, target.x, t);
  current.y = lerp(current.y, target.y, t);
  current.z = lerp(current.z, target.z, t);
  return current;
};

export const randRange = (min, max, random = Math.random) => min + (max - min) * random();

export const choose = (array, random = Math.random) =>
  array[Math.min(array.length - 1, Math.floor(random() * array.length))];

/** Small deterministic PRNG used by terrain and scenery generation. */
export function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 2D value noise. Deterministic and dependency free. */
export function makeValueNoise2D(seed = 1337) {
  const random = mulberry32(seed);
  const size = 256;
  const values = new Float32Array(size * size);
  for (let i = 0; i < values.length; i += 1) values[i] = random() * 2 - 1;

  const hash = (x, y) => values[((y & (size - 1)) * size + (x & (size - 1))) | 0];
  const fade = (t) => t * t * (3 - 2 * t);

  return function noise2D(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = fade(xf);
    const v = fade(yf);
    const a = hash(xi, yi);
    const b = hash(xi + 1, yi);
    const c = hash(xi, yi + 1);
    const d = hash(xi + 1, yi + 1);
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  };
}

export function fbm2D(noise, x, y, octaves = 4, lacunarity = 2.0, gain = 0.5) {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let normalization = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += noise(x * frequency, y * frequency) * amplitude;
    normalization += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }
  return sum / normalization;
}

export function formatNumber(value, digits = 0) {
  return Number(value).toLocaleString('ru-RU', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function gaussianRandom(random = Math.random) {
  let u = 0;
  let v = 0;
  while (u === 0) u = random();
  while (v === 0) v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function angleDiff(a, b) {
  let difference = (a - b + Math.PI) % (Math.PI * 2);
  if (difference < 0) difference += Math.PI * 2;
  return difference - Math.PI;
}
