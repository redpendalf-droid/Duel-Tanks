/**
 * Cannon report profiles, selected by the shell's own `audioProfile` field so
 * that the mixer never has to know ammunition ids.
 */
const SHOT_PROFILES = Object.freeze({
  standard: Object.freeze({
    frequency: 112,
    duration: 0.52,
    gain: 0.3,
    noiseDuration: 0.55,
    noiseGain: 0.26,
    filterFrequency: 1600,
  }),
  heavy: Object.freeze({
    frequency: 74,
    duration: 0.72,
    gain: 0.42,
    noiseDuration: 0.85,
    noiseGain: 0.38,
    filterFrequency: 1100,
  }),
  barrage: Object.freeze({
    frequency: 180,
    duration: 0.09,
    gain: 0.13,
    noiseDuration: 0.08,
    noiseGain: 0.16,
    filterFrequency: 2600,
  }),
  cluster: Object.freeze({
    frequency: 148,
    duration: 0.52,
    gain: 0.3,
    noiseDuration: 0.55,
    noiseGain: 0.26,
    filterFrequency: 1600,
  }),
});

const DEFAULT_SHOT_PROFILE = SHOT_PROFILES.standard;

/**
 * Fully procedural WebAudio soundscape. No external audio assets are needed:
 * cannons, explosions, servo clicks, alarms and wind are synthesised on demand.
 */
export class AudioManager {
  constructor() {
    this.context = null;
    this.master = null;
    this.ambientGain = null;
    this.muted = false;
    this.unlocked = false;
    this.lastExplosion = 0;
    this.activeSources = new Set();
  }

  unlock() {
    if (!this.context) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      this.context = new AudioContextClass();
      this.master = this.context.createGain();
      this.master.gain.value = this.muted ? 0 : 0.62;
      this.compressor = this.context.createDynamicsCompressor();
      this.compressor.threshold.value = -18;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 8;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.24;
      this.master.connect(this.compressor);
      this.compressor.connect(this.context.destination);
      this.buildAmbience();
    }
    if (this.context.state === 'suspended') this.context.resume();
    this.unlocked = true;
  }

  ensure() {
    if (!this.context) this.unlock();
    if (!this.context) return false;
    if (this.context.state === 'suspended') this.context.resume();
    return true;
  }

  setMuted(muted) {
    this.muted = muted;
    if (!this.context) return;
    const now = this.context.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(muted ? 0 : 0.62, now, 0.04);
  }

  createNoiseBuffer(duration = 2, color = 'white') {
    const context = this.context;
    const length = Math.floor(context.sampleRate * duration);
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      if (color === 'pink') {
        last = last * 0.94 + white * 0.06;
        data[i] = last * 3.2;
      } else {
        data[i] = white;
      }
    }
    return buffer;
  }

  buildAmbience() {
    if (!this.context) return;
    const noise = this.context.createBufferSource();
    noise.buffer = this.createNoiseBuffer(4, 'pink');
    noise.loop = true;
    const filter = this.context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 460;
    filter.Q.value = 0.6;
    const gain = this.context.createGain();
    gain.gain.value = 0.024;
    const lfo = this.context.createOscillator();
    lfo.frequency.value = 0.075;
    const lfoGain = this.context.createGain();
    lfoGain.gain.value = 170;
    lfo.connect(lfoGain).connect(filter.frequency);
    noise.connect(filter).connect(gain).connect(this.master);
    noise.start();
    lfo.start();
    this.ambientGain = gain;
    this.ambientSource = noise;
  }

  tone({ frequency = 120, endFrequency = 40, duration = 0.4, type = 'sine', gain = 0.2, pan = 0, when = 0 }) {
    if (!this.ensure()) return;
    const context = this.context;
    const now = context.currentTime + when;
    const oscillator = context.createOscillator();
    const amplitude = context.createGain();
    const panner = context.createStereoPanner();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, now);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, endFrequency), now + duration);
    amplitude.gain.setValueAtTime(0.0001, now);
    amplitude.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), now + 0.012);
    amplitude.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    oscillator.connect(amplitude).connect(panner).connect(this.master);
    oscillator.start(now);
    oscillator.stop(now + duration + 0.03);
    this.activeSources.add(oscillator);
    oscillator.addEventListener('ended', () => this.activeSources.delete(oscillator));
  }

  noiseBurst({ duration = 0.5, gain = 0.2, filterFrequency = 800, filterType = 'lowpass', pan = 0, when = 0, q = 0.7 }) {
    if (!this.ensure()) return;
    const context = this.context;
    const now = context.currentTime + when;
    const source = context.createBufferSource();
    source.buffer = this.createNoiseBuffer(Math.max(0.2, duration), 'white');
    const filter = context.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(filterFrequency, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, filterFrequency * 0.28), now + duration);
    filter.Q.value = q;
    const amplitude = context.createGain();
    amplitude.gain.setValueAtTime(0.0001, now);
    amplitude.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), now + 0.01);
    amplitude.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    const panner = context.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    source.connect(filter).connect(amplitude).connect(panner).connect(this.master);
    source.start(now);
    source.stop(now + duration + 0.02);
    this.activeSources.add(source);
    source.addEventListener('ended', () => this.activeSources.delete(source));
  }

  playShot(ammo, pan = 0) {
    if (!this.ensure()) return;
    const profile = SHOT_PROFILES[ammo?.presentation?.audioProfile] ?? DEFAULT_SHOT_PROFILE;
    this.tone({
      frequency: profile.frequency,
      endFrequency: 28,
      duration: profile.duration,
      type: 'triangle',
      gain: profile.gain,
      pan,
    });
    this.noiseBurst({
      duration: profile.noiseDuration,
      gain: profile.noiseGain,
      filterFrequency: profile.filterFrequency,
      pan,
    });
    this.tone({
      frequency: 1900,
      endFrequency: 240,
      duration: 0.09,
      type: 'square',
      gain: 0.045,
      pan,
    });
    this.noiseBurst({ duration: 0.1, gain: 0.06, filterFrequency: 3800, filterType: 'bandpass', pan, when: 0.12 });
  }

  playExplosion({ intensity = 1, pan = 0 } = {}) {
    if (!this.ensure()) return;
    const now = performance.now();
    if (now - this.lastExplosion < 38) return;
    this.lastExplosion = now;
    const power = Math.max(0.45, Math.min(1.6, intensity));
    this.tone({
      frequency: 62 / Math.sqrt(power),
      endFrequency: 22,
      duration: 0.9 * power,
      type: 'sine',
      gain: 0.36 * power,
      pan,
    });
    this.noiseBurst({
      duration: 1.2 * power,
      gain: 0.28 * power,
      filterFrequency: 1500 / power,
      pan,
    });
    if (power > 0.9) {
      this.noiseBurst({
        duration: 0.32,
        gain: 0.16,
        filterFrequency: 4800,
        filterType: 'highpass',
        pan,
        when: 0.025,
      });
    }
  }

  playImpact(pan = 0) {
    this.noiseBurst({ duration: 0.18, gain: 0.08, filterFrequency: 900, pan });
    this.tone({ frequency: 260, endFrequency: 90, duration: 0.16, type: 'triangle', gain: 0.06, pan });
  }

  playUi() {
    this.tone({ frequency: 620, endFrequency: 760, duration: 0.055, type: 'sine', gain: 0.028 });
  }

  playTurn(side = 'player') {
    const base = side === 'player' ? 520 : 330;
    this.tone({ frequency: base, endFrequency: base * 1.02, duration: 0.12, type: 'sine', gain: 0.045 });
    this.tone({ frequency: base * 1.5, endFrequency: base * 1.5, duration: 0.16, type: 'sine', gain: 0.032, when: 0.13 });
  }

  playAlarm() {
    for (let i = 0; i < 3; i += 1) {
      this.tone({ frequency: 880, endFrequency: 860, duration: 0.09, type: 'square', gain: 0.022, when: i * 0.17 });
      this.tone({ frequency: 660, endFrequency: 650, duration: 0.09, type: 'square', gain: 0.018, when: i * 0.17 + 0.085 });
    }
  }

  playVictory() {
    const notes = [392, 523.25, 659.25, 783.99];
    notes.forEach((frequency, index) => {
      this.tone({
        frequency,
        endFrequency: frequency,
        duration: 0.55,
        type: 'triangle',
        gain: 0.075,
        when: index * 0.13,
      });
    });
  }

  playDefeat() {
    const notes = [220, 174.61, 146.83];
    notes.forEach((frequency, index) => {
      this.tone({
        frequency,
        endFrequency: frequency * 0.98,
        duration: 0.85,
        type: 'sine',
        gain: 0.07,
        when: index * 0.2,
      });
    });
    this.noiseBurst({ duration: 1.8, gain: 0.05, filterFrequency: 260 });
  }

  dispose() {
    this.activeSources.forEach((source) => {
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
    });
    this.activeSources.clear();
    this.context?.close();
    this.context = null;
  }
}
