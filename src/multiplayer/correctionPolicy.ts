import { multiplayer } from "../config";
import type { Vec3 } from "../game/vector";

export const ballCorrectionPolicy = multiplayer.ballCorrection;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function smoothstep(value: number) {
  return value * value * (3 - 2 * value);
}

export function ballCorrectionOffset(before: Vec3, after: Vec3): Vec3 {
  return {
    x: before.x - after.x,
    y: before.y - after.y,
    z: before.z - after.z,
  };
}

export function blendSecondsForCorrectionDistance(distance: number) {
  const span = Math.max(ballCorrectionPolicy.largeDistance - ballCorrectionPolicy.smallDistance, 0.001);
  const t = smoothstep(clamp((distance - ballCorrectionPolicy.smallDistance) / span, 0, 1));
  return ballCorrectionPolicy.minBlendSeconds + (ballCorrectionPolicy.maxBlendSeconds - ballCorrectionPolicy.minBlendSeconds) * t;
}

export function shouldSampleBallCorrection(distance: number) {
  return distance >= ballCorrectionPolicy.sampleDistance;
}

export function shouldHardSnapBallCorrection(distance: number, blendCorrection: boolean) {
  return blendCorrection && distance > ballCorrectionPolicy.hardSnapDistance;
}
