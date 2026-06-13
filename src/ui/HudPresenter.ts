import { physics } from "../config";
import { lengthVec2, lengthVec3 } from "../game/vector";
import type { HudElements } from "../dom";
import type { Ball, GameState } from "../types";

export class HudPresenter {
  constructor(private readonly elements: HudElements) {}

  update(state: GameState, ball: Ball) {
    this.elements.playerScore.textContent = `${state.playerScore}`;
    this.elements.botScore.textContent = `${state.botScore}`;
    this.elements.rallyText.textContent = state.winner || `RALLY ${state.rally}`;
    this.elements.statusText.textContent = state.lastScorer || "FIRST TO 7";
    this.elements.spinMeter.value = Math.min(Math.max(lengthVec2(ball.spin) / physics.maxSpin, 0), 1);
    this.elements.paceMeter.value = Math.min(Math.max((lengthVec3(ball.vel) - 8.6) / 7.4, 0), 1);
    this.elements.serveHint.classList.toggle("is-hidden", !state.serving && !state.winner);

    if (state.winner) {
      this.elements.serveHintKicker.textContent = state.winner;
      this.elements.serveHintAction.textContent = "CLICK TO RESTART";
    } else if (state.serving) {
      this.elements.serveHintKicker.textContent = state.lastScorer || "MOVE THE SQUARE PADDLE";
      this.elements.serveHintAction.textContent = "CLICK TO SERVE";
    }
  }
}
