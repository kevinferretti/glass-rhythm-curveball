import "./style.css";

import { installCurveballDebug } from "./debug/installCurveballDebug";
import { getGameDom } from "./dom";
import { GameSimulation } from "./game/GameSimulation";
import { PointerController } from "./input/PointerController";
import { GameScene } from "./rendering/GameScene";
import { HudPresenter } from "./ui/HudPresenter";

const dom = getGameDom();
const view = new GameScene(dom.canvas);
const simulation = new GameSimulation();
const hud = new HudPresenter(dom.hud);

view.applySimulationEvents(simulation.resetBall());

const pointer = new PointerController(view.camera);
pointer.start();

function resize() {
  view.resize(window.innerWidth, window.innerHeight);
}

window.addEventListener("resize", resize);
installCurveballDebug(simulation, view);

let accumulator = 0;
let previous = performance.now();
let tick = 0;
const fixedDt = 1 / 120;

function frame(now: number) {
  const frameDt = Math.min((now - previous) / 1000, 0.05);
  previous = now;
  accumulator += frameDt;

  while (accumulator >= fixedDt) {
    const playerInput = pointer.consumeInput();
    const botInput = simulation.createBotInput(tick);
    if (simulation.state.serving && simulation.state.server === -1 && playerInput.actionPressed) {
      botInput.actionPressed = true;
    }
    const events = simulation.updateFixed(fixedDt, [playerInput, botInput], tick);
    view.applySimulationEvents(events);
    accumulator -= fixedDt;
    tick += 1;
  }

  view.updateVisuals(frameDt, simulation, now);
  hud.update(simulation.state, simulation.ball);
  view.render();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
