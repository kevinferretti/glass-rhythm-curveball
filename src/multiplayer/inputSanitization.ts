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
    responseRate: input.responseRate,
    maxSpeed: input.maxSpeed,
    maxAcceleration: input.maxAcceleration,
    contactAimScale: input.contactAimScale,
  };
}

export function withOnlinePaddleResponse(input: PlayerInput): PlayerInput {
  return {
    ...clonePlayerInput(input),
    responseRate: multiplayer.onlinePracticePaddle.responseRate,
    maxSpeed: undefined,
    maxAcceleration: undefined,
    contactAimScale: 1,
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
    responseRate: multiplayer.onlinePracticePaddle.responseRate,
    contactAimScale: 1,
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
