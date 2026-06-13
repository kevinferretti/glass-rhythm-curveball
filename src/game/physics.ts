import { physics } from "../config";
import { clamp, type Vec2, type Vec3 } from "./vector";

export type WallPulseEmitter = (axis: "x" | "y", x: number, y: number, z: number) => void;

export function smoothRamp(value: number, min: number, max: number) {
  const t = clamp((value - min) / (max - min), 0, 1);
  return t * t * (3 - 2 * t);
}

export function cornerFactor(xRatio: number, yRatio: number, start: number) {
  return smoothRamp(Math.min(Math.abs(xRatio), Math.abs(yRatio)), start, 1);
}

export function lateCurveEnvelope(spinAge: number) {
  const attackEnd = physics.lateCurveDelay + physics.lateCurveWindow * 0.35;
  const releaseEnd = physics.lateCurveDelay + physics.lateCurveWindow;
  const attack = smoothRamp(spinAge, physics.lateCurveDelay, attackEnd);
  const release = 1 - smoothRamp(spinAge, attackEnd, releaseEnd);
  return attack * release;
}

export function clampTransverseVelocity(vel: Vec3) {
  const transverseSpeed = Math.hypot(vel.x, vel.y);
  if (transverseSpeed > physics.maxTransverseSpeed) {
    const scale = physics.maxTransverseSpeed / transverseSpeed;
    vel.x *= scale;
    vel.y *= scale;
  }
}

export function applyArenaBounds(
  pos: Vec3,
  vel: Vec3,
  spin: Vec2,
  limitX: number,
  limitY: number,
  emitWallPulse?: WallPulseEmitter,
  lateSpin?: Vec2,
) {
  let wallHit = false;
  if (pos.x > limitX) {
    pos.x = limitX;
    vel.x = -Math.abs(vel.x) * physics.wallBounce;
    spin.x *= physics.wallSpinBounce;
    if (lateSpin) lateSpin.x *= physics.wallSpinBounce;
    wallHit = true;
    emitWallPulse?.("x", pos.x, pos.y, pos.z);
  } else if (pos.x < -limitX) {
    pos.x = -limitX;
    vel.x = Math.abs(vel.x) * physics.wallBounce;
    spin.x *= physics.wallSpinBounce;
    if (lateSpin) lateSpin.x *= physics.wallSpinBounce;
    wallHit = true;
    emitWallPulse?.("x", pos.x, pos.y, pos.z);
  }

  if (pos.y > limitY) {
    pos.y = limitY;
    vel.y = -Math.abs(vel.y) * physics.wallBounce;
    spin.y *= physics.wallSpinBounce;
    if (lateSpin) lateSpin.y *= physics.wallSpinBounce;
    wallHit = true;
    emitWallPulse?.("y", pos.x, pos.y, pos.z);
  } else if (pos.y < -limitY) {
    pos.y = -limitY;
    vel.y = Math.abs(vel.y) * physics.wallBounce;
    spin.y *= physics.wallSpinBounce;
    if (lateSpin) lateSpin.y *= physics.wallSpinBounce;
    wallHit = true;
    emitWallPulse?.("y", pos.x, pos.y, pos.z);
  }

  if (!wallHit) return;

  const escape = cornerFactor(pos.x / limitX, pos.y / limitY, physics.cornerEscapeStart);
  if (escape <= 0) return;

  const towardCenter = { x: -Math.sign(pos.x), y: -Math.sign(pos.y) };
  const towardCenterLength = Math.hypot(towardCenter.x, towardCenter.y);
  if (towardCenterLength > 0) {
    const scale = (physics.cornerEscapeImpulse * escape) / towardCenterLength;
    vel.x += towardCenter.x * scale;
    vel.y += towardCenter.y * scale;
  }

  const spinDamp = 1 + (physics.cornerSpinDamping - 1) * escape;
  spin.x *= spinDamp;
  spin.y *= spinDamp;
  if (lateSpin) {
    lateSpin.x *= spinDamp;
    lateSpin.y *= spinDamp;
  }
  clampTransverseVelocity(vel);
}
