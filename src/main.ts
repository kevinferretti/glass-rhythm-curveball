import "./style.css";

import { arena, gameplay, multiplayer } from "./config";
import { RhythmAudio } from "./audio/RhythmAudio";
import { installCurveballDebug } from "./debug/installCurveballDebug";
import { getGameDom } from "./dom";
import { GameSimulation } from "./game/GameSimulation";
import { nextPointCanWin } from "./game/matchRules";
import type { PlayerIndex, SimulationEvent } from "./game/state";
import { PointerController } from "./input/PointerController";
import {
  getMultiplayerUrl,
  getRoomCodeFromLocation,
  OnlineGameClient,
  shouldUseOnlineBot,
  shouldUseOnlineMode,
  shouldUseP2PDirectMode,
} from "./multiplayer/OnlineGameClient";
import { GameScene } from "./rendering/GameScene";
import { HudPresenter } from "./ui/HudPresenter";
import { NetworkDebugOverlay, shouldShowNetworkDebugOverlay } from "./ui/NetworkDebugOverlay";

const dom = getGameDom();
const view = new GameScene(dom.canvas);
const simulation = new GameSimulation();
const hud = new HudPresenter(dom.hud);
const audio = new RhythmAudio();
const verifyMode = new URLSearchParams(window.location.search).has("verify");

audio.bindToggle(dom.hud.audioToggle);

type MatchStats = {
  startedAtMs: number;
  endedAtMs?: number;
  currentRallyHits: number;
  totalHits: number;
  longestRally: number;
  copied: boolean;
};

const matchStats: MatchStats = createMatchStats();

function createMatchStats(): MatchStats {
  return {
    startedAtMs: performance.now(),
    currentRallyHits: 0,
    totalHits: 0,
    longestRally: 0,
    copied: false,
  };
}

function resetMatchStats() {
  Object.assign(matchStats, createMatchStats());
}

function trackMatchEvents(events: readonly SimulationEvent[]) {
  if (events.some((event) => event.type === "ballReset") && simulation.state.playerScore === 0 && simulation.state.botScore === 0 && !simulation.state.winner) {
    resetMatchStats();
  }

  for (const event of events) {
    if (event.type === "paddleHit") {
      matchStats.currentRallyHits += 1;
      matchStats.totalHits += 1;
    } else if (event.type === "score") {
      matchStats.longestRally = Math.max(matchStats.longestRally, matchStats.currentRallyHits);
      matchStats.currentRallyHits = 0;
    } else if (event.type === "matchEnd") {
      matchStats.endedAtMs = performance.now();
      matchStats.copied = false;
    }
  }
}

function dispatchSimulationEvents(events: readonly SimulationEvent[]) {
  trackMatchEvents(events);
  view.applySimulationEvents(events);
  audio.applySimulationEvents(events, simulation);
}

dispatchSimulationEvents(simulation.resetBall());

const pointer = new PointerController(view.camera);
pointer.start();

function resumeAudioFromGesture() {
  void audio.resume().catch(() => undefined);
}

if (!verifyMode) {
  window.addEventListener("pointerdown", resumeAudioFromGesture, { passive: true });
}
const onlineClient = shouldUseOnlineMode(window.location)
  ? new OnlineGameClient(simulation, {
      url: getMultiplayerUrl(window.location),
      roomCode: getRoomCodeFromLocation(window.location),
      botOpponent: shouldUseOnlineBot(window.location),
      p2pDirect: shouldUseP2PDirectMode(window.location),
      peerConnectionConfiguration: multiplayer.p2p.peerConnection,
      peerConnectionFactory: verifyMode ? window.__curveballPeerConnectionFactory : undefined,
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
dom.hud.retryDirectButton.addEventListener("click", () => {
  onlineClient?.retryP2PDirect();
});
dom.hud.serverRouteButton.addEventListener("click", () => {
  onlineClient?.useServerRoutedMode();
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.delete("p2p");
  window.history.replaceState(null, "", nextUrl);
});
dom.hud.copyResultButton.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  event.stopPropagation();
});
dom.hud.copyResultButton.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  void copyMatchResult();
});
onlineClient?.connect();
const networkDebugOverlay = shouldShowNetworkDebugOverlay(window.location) ? new NetworkDebugOverlay() : undefined;

function resize() {
  view.resize(window.innerWidth, window.innerHeight);
}

window.addEventListener("resize", resize);
installCurveballDebug(
  simulation,
  view,
  onlineClient,
  audio,
  () => ({ ...timingDebug }),
  () => pointer.getDebugState(),
);

let accumulator = 0;
let previous = performance.now();
let tick = 0;
const fixedDt = 1 / 120;
const autoBotServeDelayTicks = Math.max(1, Math.round(gameplay.autoBotServeDelaySeconds / fixedDt));
const maxCatchUpFrameDt = 1.5;
const maxFixedStepsPerFrame = 180;
const maxCarryOverSteps = 2;
const timingDebug = {
  overloadedFrames: 0,
  droppedTime: 0,
  lastFrameDt: 0,
  lastSimulatedDt: 0,
  lastFixedSteps: 0,
  ballTravel: 0,
};
const lastTravelBall = { x: simulation.ball.pos.x, y: simulation.ball.pos.y, z: simulation.ball.pos.z };
let localBotServeDueTick: number | undefined;
let hiddenPagePaused = document.hidden;

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenPagePaused = true;
    accumulator = 0;
    pointer.cancelActiveGesture();
    audio.suspendForHiddenPage();
  } else {
    previous = performance.now();
    accumulator = 0;
    hiddenPagePaused = false;
    audio.resumeAfterHiddenPage();
  }
});

function recordBallTravel(reset: boolean, events: readonly SimulationEvent[]) {
  if (reset || events.some((event) => event.type === "ballReset")) {
    lastTravelBall.x = simulation.ball.pos.x;
    lastTravelBall.y = simulation.ball.pos.y;
    lastTravelBall.z = simulation.ball.pos.z;
    return;
  }

  const dx = simulation.ball.pos.x - lastTravelBall.x;
  const dy = simulation.ball.pos.y - lastTravelBall.y;
  const dz = simulation.ball.pos.z - lastTravelBall.z;
  timingDebug.ballTravel += Math.hypot(dx, dy, dz);
  lastTravelBall.x = simulation.ball.pos.x;
  lastTravelBall.y = simulation.ball.pos.y;
  lastTravelBall.z = simulation.ball.pos.z;
}

function localScoresFor(player: PlayerIndex) {
  return player === 0
    ? { localScore: simulation.state.playerScore, remoteScore: simulation.state.botScore }
    : { localScore: simulation.state.botScore, remoteScore: simulation.state.playerScore };
}

function getMatchSummary() {
  if (!simulation.state.winner) return undefined;
  const endedAtMs = matchStats.endedAtMs ?? performance.now();
  return {
    totalHits: matchStats.totalHits,
    longestRally: matchStats.longestRally,
    durationSeconds: (endedAtMs - matchStats.startedAtMs) / 1000,
    copied: matchStats.copied,
  };
}

function isMatchPoint() {
  if (simulation.state.winner) return false;
  return nextPointCanWin(simulation.state.playerScore, simulation.state.botScore) || nextPointCanWin(simulation.state.botScore, simulation.state.playerScore);
}

function offlineServeHintOverride() {
  if (onlineClient || !simulation.state.serving || simulation.state.winner || simulation.getServingPlayerIndex() !== 1) return undefined;
  const remainingTicks = Math.max((localBotServeDueTick ?? tick) - tick, 0);
  const remainingSeconds = remainingTicks * fixedDt;
  return {
    kicker: "BOT SERVING",
    action: remainingSeconds > 0.05 ? `SERVE IN ${remainingSeconds.toFixed(1)}S` : "BOT SERVING",
  };
}

function buildMatchShareText() {
  const localPlayer = onlineClient?.localPlayer ?? 0;
  const { localScore, remoteScore } = localScoresFor(localPlayer);
  const summary = getMatchSummary();
  const outcome = localScore > remoteScore ? "won" : "lost";
  const duration = summary ? formatDuration(summary.durationSeconds) : "0:00";
  return `Glass Rhythm Curveball ${outcome} ${localScore}-${remoteScore} in ${duration}. ${matchStats.totalHits} hits, longest rally ${matchStats.longestRally}.`;
}

async function copyMatchResult() {
  if (!simulation.state.winner) return;
  const text = buildMatchShareText();
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      copyTextWithFallback(text);
    }
    matchStats.copied = true;
  } catch {
    copyTextWithFallback(text);
    matchStats.copied = true;
  }
}

function copyTextWithFallback(text: string) {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  document.body.append(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

function formatDuration(seconds: number) {
  const safeSeconds = Math.max(Math.floor(seconds), 0);
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds % 60;
  return `${minutes}:${remainder.toString().padStart(2, "0")}`;
}

function frame(now: number) {
  if (document.hidden) {
    previous = now;
    timingDebug.lastFrameDt = 0;
    timingDebug.lastSimulatedDt = 0;
    timingDebug.lastFixedSteps = 0;
    requestAnimationFrame(frame);
    return;
  }

  if (hiddenPagePaused) {
    previous = now;
    accumulator = 0;
    hiddenPagePaused = false;
  }

  const rawFrameDt = Math.max((now - previous) / 1000, 0);
  const frameDt = Math.min(rawFrameDt, maxCatchUpFrameDt);
  previous = now;
  if (rawFrameDt > maxCatchUpFrameDt) {
    timingDebug.overloadedFrames += 1;
    timingDebug.droppedTime += rawFrameDt - maxCatchUpFrameDt;
  }
  accumulator += frameDt;
  let fixedSteps = 0;

  if (onlineClient) {
    while (accumulator >= fixedDt && fixedSteps < maxFixedStepsPerFrame) {
      const playerInput = pointer.consumeInput();
      const events = onlineClient.updateFixed(fixedDt, playerInput);
      dispatchSimulationEvents(events);
      recordBallTravel(false, events);
      accumulator -= fixedDt;
      tick += 1;
      fixedSteps += 1;
    }
    dispatchSimulationEvents(onlineClient.consumeEvents());
  } else {
    while (accumulator >= fixedDt && fixedSteps < maxFixedStepsPerFrame) {
      const playerInput = pointer.consumeInput();
      const botInput = simulation.createBotInput(tick);
      if (!simulation.state.winner && simulation.state.serving && simulation.getServingPlayerIndex() === 1) {
        localBotServeDueTick ??= tick + autoBotServeDelayTicks;
        botInput.actionPressed = tick >= localBotServeDueTick;
      } else {
        localBotServeDueTick = undefined;
      }
      const events = simulation.updateFixed(fixedDt, [playerInput, botInput], tick);
      dispatchSimulationEvents(events);
      recordBallTravel(false, events);
      accumulator -= fixedDt;
      tick += 1;
      fixedSteps += 1;
    }
  }

  if (accumulator >= fixedDt) {
    const retained = fixedDt * maxCarryOverSteps;
    const dropped = Math.max(accumulator - retained, 0);
    accumulator = Math.min(accumulator, retained);
    timingDebug.overloadedFrames += 1;
    timingDebug.droppedTime += dropped;
  }

  timingDebug.lastFrameDt = rawFrameDt;
  timingDebug.lastSimulatedDt = fixedSteps * fixedDt;
  timingDebug.lastFixedSteps = fixedSteps;

  const visualDt = Math.min(rawFrameDt, 0.1);
  onlineClient?.advancePresentation(visualDt);
  audio.update(simulation);
  view.updateVisuals(visualDt, simulation, now, {
    ballOffset: onlineClient?.getBallVisualOffset(),
  });
  const hudOptions = onlineClient
    ? {
        localPlayer: onlineClient.localPlayer,
        opponentLabel: onlineClient.opponentLabel,
        statusOverride: onlineClient.statusOverride,
        connectionRoute: onlineClient.getConnectionRoute(),
        serveHintOverride: onlineClient.serveHintOverride,
        matchPoint: isMatchPoint(),
        matchSummary: getMatchSummary(),
      }
    : {
        serveHintOverride: offlineServeHintOverride(),
        matchPoint: isMatchPoint(),
        matchSummary: getMatchSummary(),
      };
  hud.update(simulation.state, simulation.ball, hudOptions);
  networkDebugOverlay?.update(onlineClient?.getNetworkDebug());
  view.render();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
