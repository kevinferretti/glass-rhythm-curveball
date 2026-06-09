import "./style.css";

import { installCurveballDebug } from "./debug/installCurveballDebug";
import { getGameDom } from "./dom";
import { GameSimulation } from "./game/GameSimulation";
import { PointerController } from "./input/PointerController";
import { GameScene } from "./rendering/GameScene";
import { HudPresenter } from "./ui/HudPresenter";

const dom = getGameDom();
const view = new GameScene(dom.canvas);
const simulation = new GameSimulation(view.player, view.bot, view.ball, {
  makePulse: (z, color, maxScale, duration) => view.makePulse(z, color, maxScale, duration),
  clearTrail: () => view.clearTrail(),
});
const hud = new HudPresenter(dom.hud);

simulation.resetBall();

const pointer = new PointerController(view.camera, simulation.player, () => {
  if (simulation.state.winner) {
    simulation.restartMatch();
    return;
  }
  if (simulation.state.serving) {
    simulation.serve();
  }
});
pointer.start();

function resize() {
  view.resize(window.innerWidth, window.innerHeight);
}

window.addEventListener("resize", resize);
installCurveballDebug(simulation, view);

let accumulator = 0;
let previous = performance.now();
const fixedDt = 1 / 120;

function frame(now: number) {
  const frameDt = Math.min((now - previous) / 1000, 0.05);
  previous = now;
  accumulator += frameDt;

  while (accumulator >= fixedDt) {
    simulation.updateFixed(fixedDt, pointer.active, now);
    accumulator -= fixedDt;
  }

  view.updateVisuals(frameDt, simulation, now);
  hud.update(simulation.state, simulation.ball);
  view.render();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
