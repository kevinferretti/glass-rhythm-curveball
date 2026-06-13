import { cloneGameModel, type GameModel, type PaddleState, type PlayerIndex } from "../game/state";
import type { NetworkPaddleSample } from "./protocol";

export function serializeModel(model: GameModel) {
  return cloneGameModel(model);
}

export function serializePaddle(index: PlayerIndex, paddle: PaddleState): NetworkPaddleSample {
  return {
    index,
    pos: { x: paddle.pos.x, y: paddle.pos.y },
    vel: { x: paddle.vel.x, y: paddle.vel.y },
    target: { x: paddle.target.x, y: paddle.target.y },
  };
}
