import type { RhythmAudio } from "../audio/RhythmAudio";
import type { GameSimulation } from "../game/GameSimulation";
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
        player: [number, number];
        playerTarget: [number, number];
        bot: [number, number];
        serving: boolean;
        serveBallZ: number;
        rally: number;
        paddleLimit: [number, number];
        audio?: ReturnType<RhythmAudio["getDebugState"]>;
        timing?: TimingDebugState;
        online?: ReturnType<OnlineGameClient["getNetworkDebug"]>;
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
  }
}

export function installCurveballDebug(
  simulation: GameSimulation,
  view: GameScene,
  onlineClient?: OnlineGameClient,
  audio?: RhythmAudio,
  getTimingDebug?: () => TimingDebugState,
) {
  window.__curveballDebug = {
    snapshot: () => {
      const paddleLimit = simulation.getPaddleLimit(simulation.player);
      return {
        ball: [simulation.ball.pos.x, simulation.ball.pos.y, simulation.ball.pos.z],
        player: [simulation.player.pos.x, simulation.player.pos.y],
        playerTarget: [simulation.player.target.x, simulation.player.target.y],
        bot: [simulation.bot.pos.x, simulation.bot.pos.y],
        serving: simulation.state.serving,
        serveBallZ: simulation.getServeBallZ(),
        rally: simulation.state.rally,
        paddleLimit,
        audio: audio?.getDebugState(),
        timing: getTimingDebug?.(),
        online: onlineClient?.getNetworkDebug(),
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
