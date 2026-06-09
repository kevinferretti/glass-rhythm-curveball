import * as THREE from "three";

import { arena } from "../config";
import type { Paddle } from "../types";

export class PointerController {
  private readonly ndc = new THREE.Vector2(0, 0);
  private readonly raycaster = new THREE.Raycaster();
  private readonly goalPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), arena.wallZ);
  private readonly intersection = new THREE.Vector3();
  private activeState = false;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly player: Paddle,
    private readonly onAction: () => void,
    private readonly targetWindow: Window = window,
  ) {}

  get active() {
    return this.activeState;
  }

  start() {
    this.targetWindow.addEventListener("pointermove", this.handlePointerMove);
    this.targetWindow.addEventListener("pointerdown", this.handlePointerDown);
  }

  dispose() {
    this.targetWindow.removeEventListener("pointermove", this.handlePointerMove);
    this.targetWindow.removeEventListener("pointerdown", this.handlePointerDown);
  }

  private readonly handlePointerMove = (event: PointerEvent) => {
    this.activeState = true;
    this.pointerToGoalWall(event.clientX, event.clientY);
  };

  private readonly handlePointerDown = (event: PointerEvent) => {
    this.activeState = true;
    this.pointerToGoalWall(event.clientX, event.clientY);
    this.onAction();
  };

  private pointerToGoalWall(clientX: number, clientY: number) {
    this.ndc.x = (clientX / this.targetWindow.innerWidth) * 2 - 1;
    this.ndc.y = -(clientY / this.targetWindow.innerHeight) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    if (this.raycaster.ray.intersectPlane(this.goalPlane, this.intersection)) {
      const limitX = arena.width / 2 - this.player.size / 2 - 0.08;
      const limitY = arena.height / 2 - this.player.size / 2 - 0.08;
      this.player.target.set(
        THREE.MathUtils.clamp(this.intersection.x, -limitX, limitX),
        THREE.MathUtils.clamp(this.intersection.y, -limitY, limitY),
      );
    }
  }
}
