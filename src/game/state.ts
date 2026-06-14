import { arena, paddles, physics } from "../config";
import { cloneVec2, cloneVec3, copyVec2, copyVec3, vec2, vec3, type Vec2, type Vec3 } from "./vector";

export type ServerDirection = 1 | -1;
export type PlayerIndex = 0 | 1;

export type GameState = {
  playerScore: number;
  botScore: number;
  rally: number;
  serving: boolean;
  server: ServerDirection;
  winner: string;
  lastScorer: string;
};

export type PaddleState = {
  pos: Vec2;
  prev: Vec2;
  vel: Vec2;
  recentSwipe: Vec2;
  target: Vec2;
  contactAimScale: number;
  size: number;
  z: number;
};

export type BallState = {
  radius: number;
  pos: Vec3;
  vel: Vec3;
  spin: Vec2;
  lateSpin: Vec2;
  spinAge: number;
  baseSpeed: number;
};

export type GameModel = {
  state: GameState;
  player: PaddleState;
  bot: PaddleState;
  ball: BallState;
};

export type PlayerInput = {
  targetX: number;
  targetY: number;
  pointerActive: boolean;
  actionPressed?: boolean;
  responseRate?: number;
  maxSpeed?: number;
  maxAcceleration?: number;
  contactAimScale?: number;
};

export type BallSnapshot = {
  pos: Vec3;
  vel: Vec3;
  spin: Vec2;
  lateSpin: Vec2;
  spinAge: number;
};

export type ScoreImpact = {
  x: number;
  y: number;
  z: number;
};

export type SimulationEvent =
  | { type: "trailCleared" }
  | { type: "ballReset"; server: ServerDirection; ball: BallSnapshot }
  | { type: "serve"; player: PlayerIndex; direction: ServerDirection; ball: BallSnapshot }
  | { type: "wallBounce"; axis: "x" | "y"; x: number; y: number; z: number }
  | { type: "paddleHit"; player: PlayerIndex; direction: ServerDirection; ball: BallSnapshot }
  | { type: "score"; scorer: PlayerIndex; playerScore: number; botScore: number; impact: ScoreImpact }
  | { type: "matchEnd"; winner: PlayerIndex; reason?: "score" | "forfeit" };

export function createPaddleState(z: number): PaddleState {
  return {
    pos: vec2(),
    prev: vec2(),
    vel: vec2(),
    recentSwipe: vec2(),
    target: vec2(),
    contactAimScale: 1,
    size: paddles.size,
    z,
  };
}

export function createBallState(): BallState {
  return {
    radius: 0.2,
    pos: vec3(0, 0, -arena.wallZ + paddles.wallInset + 0.36),
    vel: vec3(),
    spin: vec2(),
    lateSpin: vec2(),
    spinAge: 0,
    baseSpeed: physics.baseSpeed,
  };
}

export function createInitialGameModel(): GameModel {
  return {
    state: {
      playerScore: 0,
      botScore: 0,
      rally: 0,
      serving: true,
      server: 1,
      winner: "",
      lastScorer: "",
    },
    player: createPaddleState(-arena.wallZ + paddles.wallInset),
    bot: createPaddleState(arena.wallZ - paddles.wallInset),
    ball: createBallState(),
  };
}

export function cloneBallSnapshot(ball: BallState): BallSnapshot {
  return {
    pos: cloneVec3(ball.pos),
    vel: cloneVec3(ball.vel),
    spin: cloneVec2(ball.spin),
    lateSpin: cloneVec2(ball.lateSpin),
    spinAge: ball.spinAge,
  };
}

export function cloneGameModel(model: GameModel): GameModel {
  return {
    state: { ...model.state },
    player: clonePaddleState(model.player),
    bot: clonePaddleState(model.bot),
    ball: {
      radius: model.ball.radius,
      pos: cloneVec3(model.ball.pos),
      vel: cloneVec3(model.ball.vel),
      spin: cloneVec2(model.ball.spin),
      lateSpin: cloneVec2(model.ball.lateSpin),
      spinAge: model.ball.spinAge,
      baseSpeed: model.ball.baseSpeed,
    },
  };
}

export function copyGameModelInto(target: GameModel, source: GameModel) {
  target.state.playerScore = source.state.playerScore;
  target.state.botScore = source.state.botScore;
  target.state.rally = source.state.rally;
  target.state.serving = source.state.serving;
  target.state.server = source.state.server;
  target.state.winner = source.state.winner;
  target.state.lastScorer = source.state.lastScorer;

  copyPaddleStateInto(target.player, source.player);
  copyPaddleStateInto(target.bot, source.bot);

  target.ball.radius = source.ball.radius;
  copyVec3(target.ball.pos, source.ball.pos);
  copyVec3(target.ball.vel, source.ball.vel);
  copyVec2(target.ball.spin, source.ball.spin);
  copyVec2(target.ball.lateSpin, source.ball.lateSpin);
  target.ball.spinAge = source.ball.spinAge;
  target.ball.baseSpeed = source.ball.baseSpeed;
}

function clonePaddleState(paddle: PaddleState): PaddleState {
  return {
    pos: cloneVec2(paddle.pos),
    prev: cloneVec2(paddle.prev),
    vel: cloneVec2(paddle.vel),
    recentSwipe: cloneVec2(paddle.recentSwipe),
    target: cloneVec2(paddle.target),
    contactAimScale: paddle.contactAimScale,
    size: paddle.size,
    z: paddle.z,
  };
}

function copyPaddleStateInto(target: PaddleState, source: PaddleState) {
  copyVec2(target.pos, source.pos);
  copyVec2(target.prev, source.prev);
  copyVec2(target.vel, source.vel);
  copyVec2(target.recentSwipe, source.recentSwipe);
  copyVec2(target.target, source.target);
  target.contactAimScale = source.contactAimScale;
  target.size = source.size;
  target.z = source.z;
}
