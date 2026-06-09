import * as THREE from "three";

export type ServerDirection = 1 | -1;

export type ScreenBounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};

export type GameState = {
  playerScore: number;
  botScore: number;
  rally: number;
  serving: boolean;
  server: ServerDirection;
  winner: string;
  lastScorer: string;
};

export type Paddle = {
  group: THREE.Group;
  fill: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshPhysicalMaterial>;
  rim: THREE.LineSegments;
  pos: THREE.Vector2;
  prev: THREE.Vector2;
  vel: THREE.Vector2;
  recentSwipe: THREE.Vector2;
  target: THREE.Vector2;
  size: number;
  z: number;
};

export type Ball = {
  mesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshPhysicalMaterial>;
  radius: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  spin: THREE.Vector2;
  spinAge: number;
  baseSpeed: number;
};

export type Pulse = {
  mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  age: number;
  duration: number;
  maxScale: number;
  material: THREE.MeshBasicMaterial;
};
