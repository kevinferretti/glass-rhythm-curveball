import { arena, multiplayer } from "../config";
import type { PaddleState, PlayerInput } from "../game/state";

export type QueuedPlayerInput = {
  targetX: number;
  targetY: number;
  pointerActive: boolean;
  actionQueued: boolean;
};

export function createQueuedPlayerInput(): QueuedPlayerInput {
  return {
    targetX: 0,
    targetY: 0,
    pointerActive: false,
    actionQueued: false,
  };
}

export function clonePlayerInput(input: PlayerInput): PlayerInput {
  return {
    targetX: input.targetX,
    targetY: input.targetY,
    pointerActive: input.pointerActive,
    actionPressed: Boolean(input.actionPressed),
    maxSpeed: input.maxSpeed,
    maxAcceleration: input.maxAcceleration,
  };
}

export function withOnlinePaddleLimit(input: PlayerInput): PlayerInput {
  return {
    ...clonePlayerInput(input),
    maxSpeed: multiplayer.onlinePracticePaddle.maxSpeed,
    maxAcceleration: multiplayer.onlinePracticePaddle.maxAcceleration,
  };
}

export function queuePlayerInput(input: PlayerInput | undefined, previous: QueuedPlayerInput, paddle: PaddleState): QueuedPlayerInput {
  const limitX = arena.width / 2 - paddle.size / 2 - 0.08;
  const limitY = arena.height / 2 - paddle.size / 2 - 0.08;
  return {
    targetX: clampNumber(sanitizeNumber(input?.targetX, previous.targetX), -limitX, limitX),
    targetY: clampNumber(sanitizeNumber(input?.targetY, previous.targetY), -limitY, limitY),
    pointerActive: Boolean(input?.pointerActive),
    actionQueued: previous.actionQueued || Boolean(input?.actionPressed),
  };
}

export function consumeQueuedPlayerInput(input: QueuedPlayerInput): PlayerInput {
  const tickInput: PlayerInput = {
    targetX: input.targetX,
    targetY: input.targetY,
    pointerActive: input.pointerActive,
    actionPressed: input.actionQueued,
    maxSpeed: multiplayer.onlinePracticePaddle.maxSpeed,
    maxAcceleration: multiplayer.onlinePracticePaddle.maxAcceleration,
  };
  input.actionQueued = false;
  return tickInput;
}

function sanitizeNumber(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}
