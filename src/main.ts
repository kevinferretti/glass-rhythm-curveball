import "./style.css";

import { arena } from "./config";
import { installCurveballDebug } from "./debug/installCurveballDebug";
import { getGameDom } from "./dom";
import { GameSimulation } from "./game/GameSimulation";
import { PointerController } from "./input/PointerController";
import { getMultiplayerUrl, getRoomCodeFromLocation, OnlineGameClient, shouldUseOnlineBot, shouldUseOnlineMode } from "./multiplayer/OnlineGameClient";
import { GameScene } from "./rendering/GameScene";
import { HudPresenter } from "./ui/HudPresenter";

const dom = getGameDom();
const view = new GameScene(dom.canvas);
const simulation = new GameSimulation();
const hud = new HudPresenter(dom.hud);

view.applySimulationEvents(simulation.resetBall());

const pointer = new PointerController(view.camera);
pointer.start();

const onlineClient = shouldUseOnlineMode(window.location)
  ? new OnlineGameClient(simulation, {
      url: getMultiplayerUrl(window.location),
      roomCode: getRoomCodeFromLocation(window.location),
      botOpponent: shouldUseOnlineBot(window.location),
      onRoomCode: (roomCode) => {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set("online", "1");
        nextUrl.searchParams.set("room", roomCode);
        if (shouldUseOnlineBot(window.location)) {
          nextUrl.searchParams.set("bot", "1");
        }
        window.history.replaceState(null, "", nextUrl);
      },
      onPlayerAssigned: (player) => {
        view.setLocalPlayer(player);
        pointer.setWallZ(player === 0 ? -arena.wallZ : arena.wallZ);
      },
    })
  : undefined;
onlineClient?.connect();

function resize() {
  view.resize(window.innerWidth, window.innerHeight);
}

window.addEventListener("resize", resize);
installCurveballDebug(simulation, view, onlineClient);

let accumulator = 0;
let previous = performance.now();
let tick = 0;
const fixedDt = 1 / 120;

function frame(now: number) {
  const frameDt = Math.min((now - previous) / 1000, 0.05);
  previous = now;
  accumulator += frameDt;

  if (onlineClient) {
    while (accumulator >= fixedDt) {
      const playerInput = pointer.consumeInput();
      const events = onlineClient.updateFixed(fixedDt, playerInput);
      view.applySimulationEvents(events);
      accumulator -= fixedDt;
      tick += 1;
    }
    view.applySimulationEvents(onlineClient.consumeEvents());
  } else {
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
  }

  onlineClient?.advancePresentation(frameDt);
  view.updateVisuals(frameDt, simulation, now, {
    ballOffset: onlineClient?.getBallVisualOffset(),
  });
  hud.update(
    simulation.state,
    simulation.ball,
    onlineClient
      ? {
          localPlayer: onlineClient.localPlayer,
          opponentLabel: onlineClient.opponentLabel,
          statusOverride: onlineClient.statusOverride,
          serveHintOverride: onlineClient.serveHintOverride,
        }
      : undefined,
  );
  view.render();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
