import { multiplayer } from "../config";
import { networkTickRate, paddleSampleRate } from "./protocol";

export type OpponentInterpolationMetrics = {
  rttMs: number;
  rttJitterMs: number;
  paddleJitterMs: number;
};

export const paddleSampleIntervalMs = 1000 / paddleSampleRate;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function finiteNonNegative(value: number) {
  return Number.isFinite(value) ? Math.max(value, 0) : 0;
}

export function opponentInterpolationDelayMs(metrics: OpponentInterpolationMetrics) {
  const tuning = multiplayer.opponentInterpolation;
  const delayMs =
    paddleSampleIntervalMs * tuning.sampleSafetyIntervals +
    finiteNonNegative(metrics.rttMs) * tuning.oneWayLatencyWeight +
    finiteNonNegative(metrics.rttJitterMs) * tuning.rttJitterWeight +
    finiteNonNegative(metrics.paddleJitterMs) * tuning.paddleJitterWeight;

  return clamp(delayMs, tuning.minDelayMs, tuning.maxDelayMs);
}

export function opponentInterpolationDelayTicks(metrics: OpponentInterpolationMetrics) {
  return Math.round((opponentInterpolationDelayMs(metrics) / 1000) * networkTickRate);
}
