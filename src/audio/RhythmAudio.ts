import { arena, physics } from "../config";
import type { BallState, GameState, SimulationEvent } from "../game/state";
import { lengthVec2, lengthVec3 } from "../game/vector";
import { audioReactiveBandCount, type AudioReactiveState } from "./reactive";

type RhythmAudioSnapshot = {
  state: Pick<GameState, "rally" | "serving" | "winner">;
  ball: BallState;
};

type AudioBall = Pick<BallState, "pos" | "vel" | "spin">;

type AudioContextConstructor = typeof AudioContext;

type ReactiveBurst = {
  time: number;
  bass?: number;
  lowMid?: number;
  mid?: number;
  high?: number;
  kick?: number;
  impact?: number;
  shimmer?: number;
  band?: number;
  amount?: number;
  spread?: number;
};

const storageKey = "glass-rhythm-curveball.audioMuted";
const bpm = 124;
const beatSeconds = 60 / bpm;
const synthBassRoots = [130.81, 146.83, 174.61, 146.83];
const synthArpRatios = [2, 2.5, 3, 2.25, 3.75, 3, 2.5, 2.25];

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function readStoredMuted() {
  try {
    return window.localStorage.getItem(storageKey) === "1";
  } catch {
    return false;
  }
}

function writeStoredMuted(muted: boolean) {
  try {
    window.localStorage.setItem(storageKey, muted ? "1" : "0");
  } catch {
    // Storage can be unavailable in private or embedded browsing modes.
  }
}

function getAudioContextConstructor() {
  const maybeWindow = window as Window & { webkitAudioContext?: AudioContextConstructor };
  return window.AudioContext ?? maybeWindow.webkitAudioContext;
}

export class RhythmAudio {
  private context?: AudioContext;
  private masterGain?: GainNode;
  private musicGain?: GainNode;
  private sfxGain?: GainNode;
  private musicFilter?: BiquadFilterNode;
  private compressor?: DynamicsCompressorNode;
  private noiseBuffer?: AudioBuffer;
  private toggleButton?: HTMLButtonElement;
  private muted = readStoredMuted();
  private activated = false;
  private nextBeatTime = 0;
  private beatIndex = 0;
  private beatAnchorTime = 0;
  private hiddenSuspended = false;
  private reactiveLastTime = 0;
  private reactiveBass = 0;
  private reactiveLowMid = 0;
  private reactiveMid = 0;
  private reactiveHigh = 0;
  private reactiveKick = 0;
  private reactiveImpact = 0;
  private reactiveShimmer = 0;
  private reactiveRally = 0;
  private reactiveBursts: ReactiveBurst[] = [];
  private readonly reactiveBands = Array.from({ length: audioReactiveBandCount }, () => 0);

  bindToggle(button: HTMLButtonElement) {
    this.toggleButton = button;
    button.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void this.toggle();
    });
    this.syncButton();
  }

  async resume() {
    if (this.muted) {
      this.syncButton();
      return;
    }

    const context = this.ensureContext();
    this.activated = true;
    if (context.state === "suspended") {
      await context.resume();
    }
    const now = context.currentTime;
    this.nextBeatTime = Math.max(this.nextBeatTime, now + 0.025);
    this.syncMasterGain(now);
    this.syncButton();
  }

  suspendForHiddenPage() {
    if (!this.context || this.context.state !== "running") return;
    this.hiddenSuspended = true;
    void this.context.suspend().finally(() => this.syncButton());
  }

  resumeAfterHiddenPage() {
    if (!this.hiddenSuspended) return;
    this.hiddenSuspended = false;
    void this.resume();
  }

  applySimulationEvents(events: readonly SimulationEvent[], snapshot: RhythmAudioSnapshot) {
    if (!this.isAudible()) return;

    for (const event of events) {
      if (event.type === "serve") {
        this.scheduleServe(event.ball, event.player);
      } else if (event.type === "paddleHit") {
        this.schedulePaddleHit(event.ball, event.player, snapshot.state.rally);
      } else if (event.type === "wallBounce") {
        this.scheduleWallBounce(event.x, event.y, event.axis, snapshot.ball);
      } else if (event.type === "score") {
        this.scheduleScore(event.scorer);
      } else if (event.type === "matchEnd") {
        this.scheduleMatchEnd(event.winner);
      }
    }
  }

  update(snapshot: RhythmAudioSnapshot) {
    if (!this.isAudible()) return;
    const context = this.context;
    if (!context || !this.musicGain || !this.musicFilter) return;

    const now = context.currentTime;
    const rallyIntensity = clamp(snapshot.state.rally / 10, 0, 1);
    const paceAmount = clamp((lengthVec3(snapshot.ball.vel) - 8.6) / 8.2, 0, 1);
    const spinAmount = clamp(lengthVec2(snapshot.ball.spin) / physics.maxSpin, 0, 1);
    const depthAmount = clamp((snapshot.ball.pos.z + arena.wallZ) / arena.depth, 0, 1);
    const mutedByState = snapshot.state.serving || Boolean(snapshot.state.winner);
    this.decayReactiveState(now);
    this.reactiveRally = rallyIntensity;

    this.musicGain.gain.setTargetAtTime(mutedByState ? 0.038 : 0.07 + rallyIntensity * 0.055, now, 0.16);
    this.musicFilter.frequency.setTargetAtTime(520 + depthAmount * 1480 + spinAmount * 960 + paceAmount * 620, now, 0.08);
    this.musicFilter.Q.setTargetAtTime(0.55 + rallyIntensity * 0.9, now, 0.12);

    const horizon = now + 0.16;
    while (this.nextBeatTime < horizon) {
      this.scheduleBeat(this.nextBeatTime, this.beatIndex, rallyIntensity);
      this.nextBeatTime += beatSeconds;
      this.beatIndex += 1;
    }
  }

  getDebugState() {
    return {
      muted: this.muted,
      activated: this.activated,
      running: this.context?.state === "running" && !this.muted,
      reactive: this.getReactiveState(),
    };
  }

  getReactiveState(): AudioReactiveState {
    const context = this.context;
    if (context) {
      this.decayReactiveState(context.currentTime);
    }

    const active = this.isAudible();
    const bands = this.reactiveBands.map((value) => (active ? clamp(value, 0, 1) : 0));
    return {
      active,
      muted: this.muted,
      bass: active ? clamp(this.reactiveBass, 0, 1) : 0,
      lowMid: active ? clamp(this.reactiveLowMid, 0, 1) : 0,
      mid: active ? clamp(this.reactiveMid, 0, 1) : 0,
      high: active ? clamp(this.reactiveHigh, 0, 1) : 0,
      kick: active ? clamp(this.reactiveKick, 0, 1) : 0,
      impact: active ? clamp(this.reactiveImpact, 0, 1) : 0,
      shimmer: active ? clamp(this.reactiveShimmer, 0, 1) : 0,
      rally: active ? clamp(this.reactiveRally, 0, 1) : 0,
      beatPhase: context && active ? this.getBeatPhase(context.currentTime) : 0,
      bands,
    };
  }

  private async toggle() {
    if (this.muted) {
      this.setMuted(false);
      await this.resume();
      this.scheduleUnlockCue();
    } else {
      this.setMuted(true);
    }
  }

  private setMuted(muted: boolean) {
    this.muted = muted;
    writeStoredMuted(muted);
    if (muted) {
      this.clearReactiveState();
    }
    if (this.context) {
      this.syncMasterGain(this.context.currentTime);
    }
    this.syncButton();
  }

  private ensureContext() {
    if (this.context) return this.context;

    const AudioContextCtor = getAudioContextConstructor();
    if (!AudioContextCtor) {
      throw new Error("Web Audio is not available in this browser.");
    }

    const context = new AudioContextCtor();
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.18;

    const masterGain = context.createGain();
    masterGain.gain.value = this.muted ? 0 : 0.78;
    const musicGain = context.createGain();
    musicGain.gain.value = 0.04;
    const sfxGain = context.createGain();
    sfxGain.gain.value = 0.72;
    const musicFilter = context.createBiquadFilter();
    musicFilter.type = "lowpass";
    musicFilter.frequency.value = 840;
    musicFilter.Q.value = 0.65;

    musicGain.connect(musicFilter);
    musicFilter.connect(masterGain);
    sfxGain.connect(masterGain);
    masterGain.connect(compressor);
    compressor.connect(context.destination);

    this.context = context;
    this.masterGain = masterGain;
    this.musicGain = musicGain;
    this.sfxGain = sfxGain;
    this.musicFilter = musicFilter;
    this.compressor = compressor;
    this.noiseBuffer = this.makeNoiseBuffer(context);
    this.beatAnchorTime = context.currentTime + 0.035;
    this.nextBeatTime = this.beatAnchorTime;
    this.reactiveLastTime = context.currentTime;
    return context;
  }

  private isAudible() {
    return Boolean(this.context && this.context.state === "running" && !this.muted);
  }

  private syncMasterGain(now: number) {
    if (!this.masterGain) return;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.78, now, 0.035);
  }

  private syncButton() {
    if (!this.toggleButton) return;
    const running = this.context?.state === "running" && !this.muted;
    this.toggleButton.textContent = this.muted ? "AUDIO OFF" : running ? "AUDIO ON" : "AUDIO START";
    this.toggleButton.setAttribute("aria-pressed", running ? "true" : "false");
    this.toggleButton.classList.toggle("is-on", running);
  }

  private quantizedTime(subdivision: number) {
    const context = this.context;
    if (!context) return 0;
    const step = beatSeconds * subdivision;
    const earliest = context.currentTime + 0.018;
    return this.beatAnchorTime + Math.ceil((earliest - this.beatAnchorTime) / step) * step;
  }

  private scheduleBeat(time: number, beatIndex: number, rallyIntensity: number) {
    const barBeat = beatIndex % 4;
    const root = synthBassRoots[Math.floor(beatIndex / 4) % synthBassRoots.length];
    const arpRatio = synthArpRatios[beatIndex % synthArpRatios.length];
    this.scheduleKick(time, barBeat === 0 ? 0.72 : 0.46);
    this.scheduleSynthPulse(time + beatSeconds * 0.02, root, 0.34, 0.012 + rallyIntensity * 0.015, 520, 0);
    this.scheduleSynthPulse(
      time + beatSeconds * (barBeat % 2 === 0 ? 0.5 : 0.25),
      root * arpRatio,
      0.16,
      0.009 + rallyIntensity * 0.018,
      1900 + rallyIntensity * 900,
      barBeat === 1 ? -0.16 : 0.16,
    );

    if (barBeat === 1 || barBeat === 3) {
      this.scheduleNoise(time + beatSeconds * 0.5, 0.035 + rallyIntensity * 0.028, 0.022, 4200, 0.15);
    }

    if (rallyIntensity > 0.18 && barBeat === 2) {
      this.scheduleGlassTone(time + beatSeconds * 0.25, 659, 0.22, 0.05 + rallyIntensity * 0.04, -0.24);
    }

    if (rallyIntensity > 0.46) {
      this.scheduleGlassTone(time + beatSeconds * 0.5, beatIndex % 8 === 0 ? 988 : 880, 0.18, 0.035 + rallyIntensity * 0.032, 0.26);
    }

    if (rallyIntensity > 0.72 && barBeat !== 0) {
      this.scheduleNoise(time + beatSeconds * 0.25, 0.026, 0.012, 6100, 0.24);
    }

    if (rallyIntensity > 0.55) {
      const liftRatio = synthArpRatios[(beatIndex + 3) % synthArpRatios.length];
      this.scheduleSynthPulse(
        time + beatSeconds * 0.75,
        root * liftRatio,
        0.12,
        0.008 + rallyIntensity * 0.012,
        2400 + rallyIntensity * 1100,
        0.22,
      );
    }
  }

  private scheduleServe(ball: AudioBall, player: number) {
    const time = this.quantizedTime(0.5);
    const pan = clamp(ball.pos.x / (arena.width / 2), -0.8, 0.8);
    const root = player === 0 ? 523.25 : 392;
    this.scheduleGlassTone(time, root, 0.18, 0.09, pan);
    this.scheduleGlassTone(time + beatSeconds * 0.125, root * 1.5, 0.24, 0.052, pan * 0.5);
  }

  private schedulePaddleHit(ball: AudioBall, player: number, rally: number) {
    const time = this.quantizedTime(0.25);
    const pace = clamp((lengthVec3(ball.vel) - 8.6) / 9.4, 0, 1);
    const spin = clamp(lengthVec2(ball.spin) / physics.maxSpin, 0, 1);
    const pan = clamp(ball.pos.x / (arena.width / 2), -0.86, 0.86);
    const base = player === 0 ? 740 : 554;
    const accent = 1 + Math.min(rally, 12) * 0.018;

    this.scheduleNoise(time, 0.042 + pace * 0.04, 0.018, 1900 + pace * 1800, pan);
    this.scheduleGlassTone(time, base * accent, 0.17, 0.075 + pace * 0.05, pan);
    if (spin > 0.34) {
      this.scheduleGlassTone(time + beatSeconds * 0.0625, base * (spin > 0.65 ? 1.75 : 1.5), 0.16, 0.036 + spin * 0.032, -pan * 0.55);
    }
  }

  private scheduleWallBounce(x: number, y: number, axis: "x" | "y", ball: AudioBall) {
    const time = this.quantizedTime(0.25);
    const pan = axis === "x" ? clamp(x / (arena.width / 2), -0.92, 0.92) : clamp(y / (arena.height / 2), -0.55, 0.55);
    const spin = clamp(lengthVec2(ball.spin) / physics.maxSpin, 0, 1);
    this.scheduleGlassTone(time, axis === "x" ? 1174.66 : 1046.5, 0.13, 0.036 + spin * 0.025, pan);
  }

  private scheduleScore(scorer: number) {
    const time = this.quantizedTime(1);
    const pan = scorer === 0 ? -0.18 : 0.18;
    this.scheduleKick(time, 1);
    this.scheduleGlassTone(time, scorer === 0 ? 523.25 : 392, 0.42, 0.13, pan);
    this.scheduleGlassTone(time + beatSeconds * 0.25, scorer === 0 ? 783.99 : 587.33, 0.48, 0.09, -pan);
    this.scheduleNoise(time + beatSeconds * 0.125, 0.15, 0.08, 2600, 0);
  }

  private scheduleMatchEnd(winner: number) {
    const time = this.quantizedTime(1);
    const root = winner === 0 ? 523.25 : 392;
    [1, 1.25, 1.5, 2].forEach((ratio, index) => {
      this.scheduleGlassTone(time + beatSeconds * 0.18 * index, root * ratio, 0.56, 0.08, index % 2 === 0 ? -0.28 : 0.28);
    });
  }

  private scheduleUnlockCue() {
    if (!this.context || this.context.state !== "running") return;
    const time = this.context.currentTime + 0.025;
    this.scheduleGlassTone(time, 659.25, 0.18, 0.045, -0.12);
    this.scheduleGlassTone(time + 0.055, 987.77, 0.2, 0.038, 0.12);
  }

  private scheduleSynthPulse(
    time: number,
    frequency: number,
    duration: number,
    gainValue: number,
    filterFrequency: number,
    panValue: number,
  ) {
    const context = this.context;
    if (!context || !this.musicGain) return;
    const lowVoice = frequency < 240;
    this.queueReactiveBurst(time, {
      bass: lowVoice ? clamp(gainValue * 18, 0.04, 0.42) : 0,
      lowMid: lowVoice ? clamp(gainValue * 14, 0.04, 0.34) : clamp(gainValue * 5, 0.03, 0.18),
      mid: lowVoice ? 0 : clamp(gainValue * 7, 0.04, 0.32),
      high: frequency > 900 ? clamp(gainValue * 4.5, 0.02, 0.16) : 0,
      shimmer: frequency > 500 ? clamp(gainValue * 7, 0.04, 0.3) : 0,
      band: this.frequencyToBand(frequency),
      amount: clamp(gainValue * 18, 0.08, lowVoice ? 0.44 : 0.36),
      spread: lowVoice ? 2.8 : 1.9,
    });

    const oscillator = context.createOscillator();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    const pan = context.createStereoPanner();

    oscillator.type = "sawtooth";
    oscillator.frequency.setValueAtTime(frequency, time);
    oscillator.detune.setValueAtTime(lowVoice ? -7 : 5, time);
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(filterFrequency, time);
    filter.frequency.exponentialRampToValueAtTime(Math.max(filterFrequency * 0.62, 80), time + duration);
    filter.Q.value = lowVoice ? 0.85 : 1.25;
    pan.pan.value = panValue;

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(gainValue, time + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

    oscillator.connect(filter);
    filter.connect(gain);
    gain.connect(pan);
    pan.connect(this.musicGain);
    oscillator.start(time);
    oscillator.stop(time + duration + 0.025);
  }

  private scheduleKick(time: number, velocity: number) {
    const context = this.context;
    if (!context || !this.musicGain) return;
    this.queueReactiveBurst(time, {
      bass: 0.66 * velocity,
      lowMid: 0.18 * velocity,
      kick: 0.94 * velocity,
      band: 1,
      amount: 0.72 * velocity,
      spread: 2.4,
    });

    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(88, time);
    oscillator.frequency.exponentialRampToValueAtTime(42, time + 0.18);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.12 * velocity, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.22);
    oscillator.connect(gain);
    gain.connect(this.musicGain);
    oscillator.start(time);
    oscillator.stop(time + 0.24);
  }

  private scheduleGlassTone(time: number, frequency: number, duration: number, gainValue: number, panValue: number) {
    const context = this.context;
    const destination = this.sfxGain ?? this.musicGain;
    if (!context || !destination) return;
    const band = this.frequencyToBand(frequency);
    this.queueReactiveBurst(time, {
      mid: clamp(gainValue * 5.4, 0.08, 0.72),
      high: frequency > 860 ? clamp(gainValue * 4.4, 0.06, 0.58) : 0,
      shimmer: frequency > 820 ? clamp(gainValue * 6.2, 0.08, 0.86) : clamp(gainValue * 2.6, 0.04, 0.32),
      impact: clamp(gainValue * 3.2, 0.04, 0.58),
      band,
      amount: clamp(gainValue * 7.4, 0.16, 0.92),
      spread: frequency > 900 ? 1.8 : 2.3,
    });

    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const pan = context.createStereoPanner();
    const filter = context.createBiquadFilter();

    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(frequency, time);
    oscillator.detune.setValueAtTime(4, time);
    oscillator.detune.exponentialRampToValueAtTime(1, time + duration);

    filter.type = "bandpass";
    filter.frequency.value = frequency * 1.8;
    filter.Q.value = 6.5;
    pan.pan.value = panValue;

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(gainValue, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

    oscillator.connect(filter);
    filter.connect(gain);
    gain.connect(pan);
    pan.connect(destination);
    oscillator.start(time);
    oscillator.stop(time + duration + 0.025);
  }

  private scheduleNoise(time: number, duration: number, gainValue: number, frequency: number, panValue: number) {
    const context = this.context;
    const destination = this.sfxGain ?? this.musicGain;
    if (!context || !destination || !this.noiseBuffer) return;
    this.queueReactiveBurst(time, {
      high: clamp(gainValue * 8.2, 0.08, 0.82),
      shimmer: clamp(gainValue * 9.5, 0.1, 0.92),
      impact: clamp(gainValue * 5.2, 0.04, 0.64),
      band: this.frequencyToBand(frequency * 0.85),
      amount: clamp(gainValue * 10, 0.12, 0.88),
      spread: 3.1,
    });

    const source = context.createBufferSource();
    const gain = context.createGain();
    const filter = context.createBiquadFilter();
    const pan = context.createStereoPanner();
    source.buffer = this.noiseBuffer;
    filter.type = "highpass";
    filter.frequency.value = frequency;
    pan.pan.value = panValue;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(gainValue, time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(pan);
    pan.connect(destination);
    source.start(time);
    source.stop(time + duration + 0.02);
  }

  private makeNoiseBuffer(context: AudioContext) {
    const length = Math.floor(context.sampleRate * 0.7);
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    }
    return buffer;
  }

  private getBeatPhase(now: number) {
    if (!this.beatAnchorTime) return 0;
    const phase = ((now - this.beatAnchorTime) / beatSeconds) % 1;
    return phase < 0 ? phase + 1 : phase;
  }

  private clearReactiveState() {
    this.reactiveBass = 0;
    this.reactiveLowMid = 0;
    this.reactiveMid = 0;
    this.reactiveHigh = 0;
    this.reactiveKick = 0;
    this.reactiveImpact = 0;
    this.reactiveShimmer = 0;
    this.reactiveRally = 0;
    this.reactiveBursts = [];
    this.reactiveBands.fill(0);
  }

  private decayReactiveState(now: number) {
    const dt = Math.min(Math.max(now - this.reactiveLastTime, 0), 0.25);
    this.reactiveLastTime = now;
    const decay = (rate: number) => Math.exp(-rate * dt);

    this.reactiveBass *= decay(4.4);
    this.reactiveLowMid *= decay(4.9);
    this.reactiveMid *= decay(5.8);
    this.reactiveHigh *= decay(7.2);
    this.reactiveKick *= decay(11.5);
    this.reactiveImpact *= decay(8.4);
    this.reactiveShimmer *= decay(6.2);
    this.reactiveRally *= decay(1.4);

    for (let i = 0; i < this.reactiveBands.length; i += 1) {
      this.reactiveBands[i] *= decay(5.8 + i * 0.13);
    }

    if (this.reactiveBursts.length === 0) return;
    const pending: ReactiveBurst[] = [];
    for (const burst of this.reactiveBursts) {
      if (burst.time <= now + 0.012) {
        this.applyReactiveBurst(burst);
      } else {
        pending.push(burst);
      }
    }
    this.reactiveBursts = pending;
  }

  private queueReactiveBurst(time: number, burst: Omit<ReactiveBurst, "time">) {
    this.reactiveBursts.push({ time, ...burst });
    if (this.reactiveBursts.length > 96) {
      this.reactiveBursts.splice(0, this.reactiveBursts.length - 96);
    }
  }

  private applyReactiveBurst(burst: ReactiveBurst) {
    this.reactiveBass = Math.max(this.reactiveBass, clamp(burst.bass ?? 0, 0, 1));
    this.reactiveLowMid = Math.max(this.reactiveLowMid, clamp(burst.lowMid ?? 0, 0, 1));
    this.reactiveMid = Math.max(this.reactiveMid, clamp(burst.mid ?? 0, 0, 1));
    this.reactiveHigh = Math.max(this.reactiveHigh, clamp(burst.high ?? 0, 0, 1));
    this.reactiveKick = Math.max(this.reactiveKick, clamp(burst.kick ?? 0, 0, 1));
    this.reactiveImpact = Math.max(this.reactiveImpact, clamp(burst.impact ?? 0, 0, 1));
    this.reactiveShimmer = Math.max(this.reactiveShimmer, clamp(burst.shimmer ?? 0, 0, 1));
    if (burst.band !== undefined && burst.amount !== undefined) {
      this.addBandEnergy(burst.band, burst.amount, burst.spread ?? 1.8);
    }
  }

  private addBandEnergy(centerBand: number, amount: number, spread: number) {
    const safeCenter = clamp(centerBand, 0, this.reactiveBands.length - 1);
    const safeSpread = Math.max(spread, 0.001);
    for (let i = 0; i < this.reactiveBands.length; i += 1) {
      const distance = Math.abs(i - safeCenter);
      const falloff = Math.max(0, 1 - distance / safeSpread);
      if (falloff <= 0) continue;
      this.reactiveBands[i] = Math.max(this.reactiveBands[i], clamp(amount * falloff, 0, 1));
    }
  }

  private frequencyToBand(frequency: number) {
    const minFrequency = 110;
    const maxFrequency = 4400;
    const normalized = clamp(Math.log2(frequency / minFrequency) / Math.log2(maxFrequency / minFrequency), 0, 1);
    return Math.round(normalized * (audioReactiveBandCount - 1));
  }
}
