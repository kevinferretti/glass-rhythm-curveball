import * as THREE from "three";

export type { BallState as Ball, GameState, PaddleState as Paddle, ServerDirection } from "./game/state";

export type ScreenBounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};

export type Pulse = {
  mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  age: number;
  duration: number;
  maxScale: number;
  material: THREE.MeshBasicMaterial;
};
