export type Vec2 = {
  x: number;
  y: number;
};

export type Vec3 = Vec2 & {
  z: number;
};

export function vec2(x = 0, y = 0): Vec2 {
  return { x, y };
}

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function setVec2(target: Vec2, x: number, y: number) {
  target.x = x;
  target.y = y;
  return target;
}

export function setVec3(target: Vec3, x: number, y: number, z: number) {
  target.x = x;
  target.y = y;
  target.z = z;
  return target;
}

export function copyVec2(target: Vec2, source: Vec2) {
  target.x = source.x;
  target.y = source.y;
  return target;
}

export function copyVec3(target: Vec3, source: Vec3) {
  target.x = source.x;
  target.y = source.y;
  target.z = source.z;
  return target;
}

export function cloneVec2(source: Vec2): Vec2 {
  return vec2(source.x, source.y);
}

export function cloneVec3(source: Vec3): Vec3 {
  return vec3(source.x, source.y, source.z);
}

export function addScaledVec3(target: Vec3, value: Vec3, scale: number) {
  target.x += value.x * scale;
  target.y += value.y * scale;
  target.z += value.z * scale;
  return target;
}

export function subVec2(target: Vec2, left: Vec2, right: Vec2) {
  target.x = left.x - right.x;
  target.y = left.y - right.y;
  return target;
}

export function multiplyVec2(target: Vec2, scalar: number) {
  target.x *= scalar;
  target.y *= scalar;
  return target;
}

export function lengthSqVec2(value: Vec2) {
  return value.x * value.x + value.y * value.y;
}

export function lengthVec2(value: Vec2) {
  return Math.hypot(value.x, value.y);
}

export function lengthVec3(value: Vec3) {
  return Math.hypot(value.x, value.y, value.z);
}

export function normalizeVec2(value: Vec2) {
  const length = lengthVec2(value);
  if (length <= 0.000001) {
    value.x = 0;
    value.y = 0;
    return value;
  }
  value.x /= length;
  value.y /= length;
  return value;
}

export function setLengthVec2(value: Vec2, length: number) {
  normalizeVec2(value);
  value.x *= length;
  value.y *= length;
  return value;
}

export function clampLengthVec2(value: Vec2, min: number, max: number) {
  const length = lengthVec2(value);
  if (length < 0.000001) return value;
  const clamped = clamp(length, min, max);
  value.x *= clamped / length;
  value.y *= clamped / length;
  return value;
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

export function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
