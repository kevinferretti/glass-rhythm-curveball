import { physics } from "../config";
import type { PlayerIndex, ServerDirection } from "../game/state";
import { lengthVec2, lengthVec3 } from "../game/vector";
import type { HudElements } from "../dom";
import type { Ball, GameState } from "../types";

type HudUpdateOptions = {
  localPlayer?: PlayerIndex;
  opponentLabel?: string;
  statusOverride?: string;
  serveHintOverride?: {
    kicker: string;
    action: string;
  };
};

export class HudPresenter {
  constructor(private readonly elements: HudElements) {}

  update(state: GameState, ball: Ball, options: HudUpdateOptions = {}) {
    const localPlayer = options.localPlayer ?? 0;
    const localScore = localPlayer === 0 ? state.playerScore : state.botScore;
    const remoteScore = localPlayer === 0 ? state.botScore : state.playerScore;

    this.elements.playerLabel.textContent = "YOU";
    this.elements.botLabel.textContent = options.opponentLabel ?? "BOT";
    this.elements.playerScore.textContent = `${localScore}`;
    this.elements.botScore.textContent = `${remoteScore}`;
    this.elements.rallyText.textContent = localizeWinner(state.winner, localPlayer) || `RALLY ${state.rally}`;
    this.elements.statusText.textContent = options.statusOverride ?? localizeLastScorer(state.lastScorer, localPlayer) ?? "FIRST TO 7";
    this.elements.spinMeter.value = Math.min(Math.max(lengthVec2(ball.spin) / physics.maxSpin, 0), 1);
    this.elements.paceMeter.value = Math.min(Math.max((lengthVec3(ball.vel) - 8.6) / 7.4, 0), 1);
    this.elements.serveHint.classList.toggle("is-hidden", !options.serveHintOverride && !state.serving && !state.winner);

    if (options.serveHintOverride) {
      this.elements.serveHintKicker.textContent = options.serveHintOverride.kicker;
      this.elements.serveHintAction.textContent = options.serveHintOverride.action;
    } else if (state.winner) {
      this.elements.serveHintKicker.textContent = localizeWinner(state.winner, localPlayer);
      this.elements.serveHintAction.textContent = "CLICK TO RESTART";
    } else if (state.serving) {
      this.elements.serveHintKicker.textContent = localizeLastScorer(state.lastScorer, localPlayer) ?? "MOVE THE SQUARE PADDLE";
      this.elements.serveHintAction.textContent = localPlayerServes(state.server, localPlayer) ? "CLICK TO SERVE" : "OPPONENT SERVING";
    }
  }
}

function localPlayerServes(server: ServerDirection, localPlayer: PlayerIndex) {
  return (server === 1 ? 0 : 1) === localPlayer;
}

function localizeWinner(winner: string, localPlayer: PlayerIndex) {
  if (!winner) return "";
  if (localPlayer === 0) return winner;
  if (winner === "MATCH WON") return "MATCH LOST";
  if (winner === "MATCH LOST") return "MATCH WON";
  return winner;
}

function localizeLastScorer(lastScorer: string, localPlayer: PlayerIndex) {
  if (!lastScorer) return undefined;
  if (localPlayer === 0) return lastScorer;
  if (lastScorer === "YOU SCORED") return "OPP SCORED";
  if (lastScorer === "BOT SCORED") return "YOU SCORED";
  return lastScorer;
}
