import * as THREE from "three";

import { physics } from "../config";

export type WallPulseEmitter = (axis: "x" | "y", z: number) => void;

export function smoothRamp(value: number, min: number, max: number) {
  const t = THREE.MathUtils.clamp((value - min) / (max - min), 0, 1);
  return t * t * (3 - 2 * t);
}

export function cornerFactor(xRatio: number, yRatio: number, start: number) {
  return smoothRamp(Math.min(Math.abs(xRatio), Math.abs(yRatio)), start, 1);
}

export function clampTransverseVelocity(vel: THREE.Vector3) {
  const transverseSpeed = Math.hypot(vel.x, vel.y);
  if (transverseSpeed > physics.maxTransverseSpeed) {
    const scale = physics.maxTransverseSpeed / transverseSpeed;
    vel.x *= scale;
    vel.y *= scale;
  }
}

export function applyArenaBounds(
  pos: THREE.Vector3,
  vel: THREE.Vector3,
  spin: THREE.Vector2,
  limitX: number,
  limitY: number,
  emitWallPulse?: WallPulseEmitter,
) {
  let wallHit = false;
  if (pos.x > limitX) {
    pos.x = limitX;
    vel.x = -Math.abs(vel.x) * physics.wallBounce;
    spin.x *= physics.wallSpinBounce;
    wallHit = true;
    emitWallPulse?.("x", pos.z);
  } else if (pos.x < -limitX) {
    pos.x = -limitX;
    vel.x = Math.abs(vel.x) * physics.wallBounce;
    spin.x *= physics.wallSpinBounce;
    wallHit = true;
    emitWallPulse?.("x", pos.z);
  }

  if (pos.y > limitY) {
    pos.y = limitY;
    vel.y = -Math.abs(vel.y) * physics.wallBounce;
    spin.y *= physics.wallSpinBounce;
    wallHit = true;
    emitWallPulse?.("y", pos.z);
  } else if (pos.y < -limitY) {
    pos.y = -limitY;
    vel.y = Math.abs(vel.y) * physics.wallBounce;
    spin.y *= physics.wallSpinBounce;
    wallHit = true;
    emitWallPulse?.("y", pos.z);
  }

  if (!wallHit) return;

  const escape = cornerFactor(pos.x / limitX, pos.y / limitY, physics.cornerEscapeStart);
  if (escape <= 0) return;

  const towardCenter = new THREE.Vector2(-Math.sign(pos.x), -Math.sign(pos.y));
  if (towardCenter.lengthSq() > 0) {
    towardCenter.normalize().multiplyScalar(physics.cornerEscapeImpulse * escape);
    vel.x += towardCenter.x;
    vel.y += towardCenter.y;
  }

  const spinDamp = THREE.MathUtils.lerp(1, physics.cornerSpinDamping, escape);
  spin.multiplyScalar(spinDamp);
  clampTransverseVelocity(vel);
}
