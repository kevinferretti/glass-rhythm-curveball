export const audioReactiveBandCount = 16;

export type AudioReactiveState = {
  active: boolean;
  muted: boolean;
  bass: number;
  lowMid: number;
  mid: number;
  high: number;
  kick: number;
  impact: number;
  shimmer: number;
  rally: number;
  beatPhase: number;
  bands: readonly number[];
};

export function createSilentAudioReactiveState(): AudioReactiveState {
  return {
    active: false,
    muted: true,
    bass: 0,
    lowMid: 0,
    mid: 0,
    high: 0,
    kick: 0,
    impact: 0,
    shimmer: 0,
    rally: 0,
    beatPhase: 0,
    bands: Array.from({ length: audioReactiveBandCount }, () => 0),
  };
}
