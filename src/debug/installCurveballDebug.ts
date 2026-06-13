import type { RhythmAudio } from "../audio/RhythmAudio";
import type { GameSimulation } from "../game/GameSimulation";
import type { PointerController } from "../input/PointerController";
import type { OnlineGameClient } from "../multiplayer/OnlineGameClient";
import type { GameScene } from "../rendering/GameScene";
import type { ScreenBounds } from "../types";

type TimingDebugState = {
  overloadedFrames: number;
  droppedTime: number;
  lastFrameDt: number;
  lastSimulatedDt: number;
  lastFixedSteps: number;
  ballTravel: number;
};

declare global {
  interface Window {
    __curveballDebug?: {
      snapshot: () => {
        ball: [number, number, number];
        ballSpin: [number, number];
        player: [number, number];
        playerTarget: [number, number];
        bot: [number, number];
        botTarget: [number, number];
        localPaddle: [number, number];
        localPaddleTarget: [number, number];
        serving: boolean;
        serveBallZ: number;
        rally: number;
        paddleLimit: [number, number];
        audio?: ReturnType<RhythmAudio["getDebugState"]>;
        timing?: TimingDebugState;
        online?: ReturnType<OnlineGameClient["getNetworkDebug"]>;
        pointer?: ReturnType<PointerController["getDebugState"]>;
        view: ReturnType<GameScene["getDebugState"]>;
        screen: {
          viewport: [number, number];
          nearGoal: ScreenBounds;
          paddleAtLimits: {
            top: ScreenBounds;
            bottom: ScreenBounds;
            left: ScreenBounds;
            right: ScreenBounds;
          };
        };
      };
    };
    __curveballPeerConnectionFactory?: () => RTCPeerConnection;
  }
}

export function installCurveballDebug(
  simulation: GameSimulation,
  view: GameScene,
  onlineClient?: OnlineGameClient,
  audio?: RhythmAudio,
  getTimingDebug?: () => TimingDebugState,
  getPointerDebug?: () => ReturnType<PointerController["getDebugState"]>,
) {
  window.__curveballDebug = {
    snapshot: () => {
      const paddleLimit = simulation.getPaddleLimit(simulation.player);
      const localPaddle = onlineClient?.localPlayer === 1 ? simulation.bot : simulation.player;
      return {
        ball: [simulation.ball.pos.x, simulation.ball.pos.y, simulation.ball.pos.z],
        ballSpin: [simulation.ball.spin.x, simulation.ball.spin.y],
        player: [simulation.player.pos.x, simulation.player.pos.y],
        playerTarget: [simulation.player.target.x, simulation.player.target.y],
        bot: [simulation.bot.pos.x, simulation.bot.pos.y],
        botTarget: [simulation.bot.target.x, simulation.bot.target.y],
        localPaddle: [localPaddle.pos.x, localPaddle.pos.y],
        localPaddleTarget: [localPaddle.target.x, localPaddle.target.y],
        serving: simulation.state.serving,
        serveBallZ: simulation.getServeBallZ(),
        rally: simulation.state.rally,
        paddleLimit,
        audio: audio?.getDebugState(),
        timing: getTimingDebug?.(),
        online: onlineClient?.getNetworkDebug(),
        pointer: getPointerDebug?.(),
        view: view.getDebugState(),
        screen: {
          viewport: [window.innerWidth, window.innerHeight],
          nearGoal: view.nearGoalScreenBounds(simulation.player),
          paddleAtLimits: {
            top: view.paddleScreenBoundsAt(0, paddleLimit[1], simulation.player),
            bottom: view.paddleScreenBoundsAt(0, -paddleLimit[1], simulation.player),
            left: view.paddleScreenBoundsAt(-paddleLimit[0], 0, simulation.player),
            right: view.paddleScreenBoundsAt(paddleLimit[0], 0, simulation.player),
          },
        },
      };
    },
  };
}
