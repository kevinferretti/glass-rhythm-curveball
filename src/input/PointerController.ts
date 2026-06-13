import * as THREE from "three";

import { arena, paddles } from "../config";
import type { PlayerInput } from "../game/state";
import { type Vec2, vec2 } from "../game/vector";

export class PointerController {
  private readonly ndc = new THREE.Vector2(0, 0);
  private readonly raycaster = new THREE.Raycaster();
  private readonly goalPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), arena.wallZ);
  private readonly intersection = new THREE.Vector3();
  private readonly target: Vec2 = vec2();
  private activeState = false;
  private actionQueued = false;
  private activeTouchPointerId?: number;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly targetWindow: Window = window,
  ) {}

  get active() {
    return this.activeState;
  }

  getDebugState() {
    return {
      active: this.activeState,
      target: [this.target.x, this.target.y] as [number, number],
      wallZ: -this.goalPlane.constant,
    };
  }

  consumeInput(): PlayerInput {
    const input = {
      targetX: this.target.x,
      targetY: this.target.y,
      pointerActive: this.activeState,
      actionPressed: this.actionQueued,
    };
    this.actionQueued = false;
    return input;
  }

  setWallZ(wallZ: number) {
    this.goalPlane.constant = -wallZ;
  }

  cancelActiveGesture() {
    this.activeState = false;
    this.actionQueued = false;
    this.activeTouchPointerId = undefined;
  }

  start() {
    this.targetWindow.addEventListener("pointermove", this.handlePointerMove);
    this.targetWindow.addEventListener("pointerdown", this.handlePointerDown);
    this.targetWindow.addEventListener("pointerup", this.handlePointerUp);
    this.targetWindow.addEventListener("pointercancel", this.handlePointerCancel);
  }

  dispose() {
    this.targetWindow.removeEventListener("pointermove", this.handlePointerMove);
    this.targetWindow.removeEventListener("pointerdown", this.handlePointerDown);
    this.targetWindow.removeEventListener("pointerup", this.handlePointerUp);
    this.targetWindow.removeEventListener("pointercancel", this.handlePointerCancel);
  }

  private readonly handlePointerMove = (event: PointerEvent) => {
    if (this.activeTouchPointerId !== undefined && event.pointerId !== this.activeTouchPointerId) return;
    this.activeState = true;
    this.pointerToGoalWall(event.clientX, event.clientY);
  };

  private readonly handlePointerDown = (event: PointerEvent) => {
    this.activeState = true;
    this.pointerToGoalWall(event.clientX, event.clientY);
    if (event.pointerType === "touch") {
      this.activeTouchPointerId = event.pointerId;
      return;
    }

    this.actionQueued = true;
  };

  private readonly handlePointerUp = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (this.activeTouchPointerId !== undefined && event.pointerId !== this.activeTouchPointerId) return;
    this.activeState = true;
    this.pointerToGoalWall(event.clientX, event.clientY);
    this.actionQueued = true;
    this.activeTouchPointerId = undefined;
  };

  private readonly handlePointerCancel = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (this.activeTouchPointerId !== undefined && event.pointerId !== this.activeTouchPointerId) return;
    this.cancelActiveGesture();
  };

  private pointerToGoalWall(clientX: number, clientY: number) {
    this.ndc.x = (clientX / this.targetWindow.innerWidth) * 2 - 1;
    this.ndc.y = -(clientY / this.targetWindow.innerHeight) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    if (this.raycaster.ray.intersectPlane(this.goalPlane, this.intersection)) {
      const limitX = arena.width / 2 - paddles.size / 2 - 0.08;
      const limitY = arena.height / 2 - paddles.size / 2 - 0.08;
      this.target.x = THREE.MathUtils.clamp(this.intersection.x, -limitX, limitX);
      this.target.y = THREE.MathUtils.clamp(this.intersection.y, -limitY, limitY);
    }
  }
}
