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
  shouldUseMatchmaking,
  shouldUseOnlineBot,
  shouldUseOnlineMode,
  shouldUseP2PDirectMode,
  shouldUseRankedLeaderboard,
  shouldUseRankedMatchmaking,
} from "./multiplayer/OnlineGameClient";
import { RankedLadder } from "./progression/RankedLadder";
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
const rankedLadder = new RankedLadder();
let inviteCopied = false;
let leaderboardOpen = shouldUseRankedLeaderboard(window.location);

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
      if (!onlineClient) {
        rankedLadder.recordMatchResult(event.winner === 0);
      }
    }
  }
}

function dispatchSimulationEvents(events: readonly SimulationEvent[]) {
  trackMatchEvents(events);
  view.applySimulationEvents(events);
  audio.applySimulationEvents(events, simulation);
}

dispatchSimulationEvents(simulation.resetBall());

const pointer = new PointerController(view.camera, () => view.getViewportRect());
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
      matchmaking: shouldUseMatchmaking(window.location),
      ranked: shouldUseRankedMatchmaking(window.location),
      leaderboard: shouldUseRankedLeaderboard(window.location),
      p2pDirect: shouldUseRankedMatchmaking(window.location) ? false : shouldUseP2PDirectMode(window.location),
      peerConnectionConfiguration: multiplayer.p2p.peerConnection,
      peerConnectionFactory: verifyMode ? window.__curveballPeerConnectionFactory : undefined,
      onRoomCode: (roomCode) => {
        inviteCopied = false;
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set("online", "1");
        nextUrl.searchParams.set("room", roomCode);
        nextUrl.searchParams.delete("match");
        nextUrl.searchParams.delete("ladder");
        if (shouldUseRankedMatchmaking(window.location)) {
          nextUrl.searchParams.set("ranked", "1");
        }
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

function stopHudPointerAction(element: HTMLElement) {
  element.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
  });
}

[
  dom.hud.audioToggle,
  dom.hud.createOnlineButton,
  dom.hud.matchmakingButton,
  dom.hud.leaderboardButton,
  dom.hud.rankedMatchButton,
  dom.hud.onlineBotButton,
  dom.hud.p2pRoomButton,
  dom.hud.joinRoomInput,
  dom.hud.joinRoomButton,
  dom.hud.roomLeaderboardButton,
  dom.hud.copyInviteButton,
  dom.hud.leaveRoomButton,
  dom.hud.leaderboardCloseButton,
  dom.hud.retryDirectButton,
  dom.hud.serverRouteButton,
  dom.hud.copyResultButton,
  dom.hud.rematchButton,
].forEach(stopHudPointerAction);

function navigateToOnline(options: { roomCode?: string; bot?: boolean; p2p?: boolean; matchmaking?: boolean; ranked?: boolean; leaderboard?: boolean } = {}) {
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set("online", "1");
  nextUrl.searchParams.delete("room");
  nextUrl.searchParams.delete("bot");
  nextUrl.searchParams.delete("p2p");
  nextUrl.searchParams.delete("match");
  nextUrl.searchParams.delete("ranked");
  nextUrl.searchParams.delete("ladder");
  if (options.roomCode) {
    nextUrl.searchParams.set("room", options.roomCode);
  }
  if (options.bot) {
    nextUrl.searchParams.set("bot", "1");
  }
  if (options.p2p) {
    nextUrl.searchParams.set("p2p", "1");
  }
  if (options.matchmaking) {
    nextUrl.searchParams.set("match", "1");
  }
  if (options.ranked) {
    nextUrl.searchParams.set("ranked", "1");
  }
  if (options.leaderboard) {
    nextUrl.searchParams.set("ladder", "1");
  }
  window.location.assign(nextUrl.toString());
}

function localPracticeUrl() {
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.delete("online");
  nextUrl.searchParams.delete("room");
  nextUrl.searchParams.delete("bot");
  nextUrl.searchParams.delete("p2p");
  nextUrl.searchParams.delete("match");
  nextUrl.searchParams.delete("ranked");
  nextUrl.searchParams.delete("ladder");
  nextUrl.searchParams.delete("ws");
  nextUrl.searchParams.delete("netdebug");
  return nextUrl.toString();
}

function normalizedJoinCode() {
  return dom.hud.joinRoomInput.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
}

dom.hud.createOnlineButton.addEventListener("click", () => {
  navigateToOnline();
});
dom.hud.matchmakingButton.addEventListener("click", () => {
  navigateToOnline({ matchmaking: true });
});
dom.hud.leaderboardButton.addEventListener("click", () => {
  openRankedLeaderboard();
});
dom.hud.rankedMatchButton.addEventListener("click", () => {
  navigateToOnline({ ranked: true });
});
dom.hud.onlineBotButton.addEventListener("click", () => {
  navigateToOnline({ bot: true });
});
dom.hud.p2pRoomButton.addEventListener("click", () => {
  navigateToOnline({ p2p: true });
});
dom.hud.joinRoomInput.addEventListener("input", () => {
  const code = normalizedJoinCode();
  dom.hud.joinRoomInput.value = code;
});
dom.hud.joinRoomInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  const roomCode = normalizedJoinCode();
  if (roomCode) {
    navigateToOnline({ roomCode });
  }
});
dom.hud.joinRoomButton.addEventListener("click", () => {
  const roomCode = normalizedJoinCode();
  if (roomCode) {
    navigateToOnline({ roomCode });
  }
});
dom.hud.roomLeaderboardButton.addEventListener("click", () => {
  openRankedLeaderboard();
});
dom.hud.leaderboardCloseButton.addEventListener("click", () => {
  leaderboardOpen = false;
});
dom.hud.retryDirectButton.addEventListener("click", () => {
  onlineClient?.retryP2PDirect();
});
dom.hud.serverRouteButton.addEventListener("click", () => {
  onlineClient?.useServerRoutedMode();
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.delete("p2p");
  window.history.replaceState(null, "", nextUrl);
});
dom.hud.copyInviteButton.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  void copyInviteLink();
});
dom.hud.leaveRoomButton.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  onlineClient?.leaveRoom();
  window.setTimeout(() => {
    window.location.assign(localPracticeUrl());
  }, 80);
});

function openRankedLeaderboard() {
  leaderboardOpen = true;
  if (!onlineClient) {
    navigateToOnline({ leaderboard: true });
    return;
  }
  onlineClient.requestRankedLeaderboard();
}

dom.hud.copyResultButton.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  event.stopPropagation();
});
dom.hud.copyResultButton.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  void copyMatchResult();
});
dom.hud.rematchButton.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  if (onlineClient) {
    onlineClient.requestRematch();
    return;
  }
  dispatchSimulationEvents(simulation.restartMatch());
});
onlineClient?.connect();
const networkDebugOverlay = shouldShowNetworkDebugOverlay(window.location) ? new NetworkDebugOverlay() : undefined;

function resize() {
  view.resize();
}

window.addEventListener("resize", resize);
const canvasResizeObserver = new ResizeObserver(resize);
canvasResizeObserver.observe(dom.canvas);
resize();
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

async function copyInviteLink() {
  const roomCode = onlineClient?.getOnlineMenu().roomCode;
  if (!roomCode) return;
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set("online", "1");
  nextUrl.searchParams.set("room", roomCode);
  nextUrl.searchParams.delete("bot");
  nextUrl.searchParams.delete("match");
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(nextUrl.toString());
    } else {
      copyTextWithFallback(nextUrl.toString());
    }
    inviteCopied = true;
  } catch {
    copyTextWithFallback(nextUrl.toString());
    inviteCopied = true;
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
      const botInput = simulation.createBotInput(tick, 1, rankedLadder.getBotProfile());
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
  const audioReactive = audio.getReactiveState();
  view.updateVisuals(visualDt, simulation, now, {
    ballOffset: onlineClient?.getBallVisualOffset(),
    audioReactive,
  });
  const hudOptions = onlineClient
    ? {
        localPlayer: onlineClient.localPlayer,
        opponentLabel: onlineClient.opponentLabel,
        statusOverride: onlineClient.statusOverride,
        connectionRoute: onlineClient.getConnectionRoute(),
        serveHintOverride: onlineClient.serveHintOverride,
        onlineMenu: {
          ...onlineClient.getOnlineMenu(),
          inviteCopied,
          canRematch: Boolean(simulation.state.winner),
        },
        matchPoint: isMatchPoint(),
        matchSummary: getMatchSummary(),
        ladder: onlineClient.getServerRankedHudState() ?? rankedLadder.getHudState(true),
        rankedLeaderboard: leaderboardOpen ? { isOpen: true, ...onlineClient.getRankedLeaderboardState() } : undefined,
      }
    : {
        serveHintOverride: offlineServeHintOverride(),
        matchPoint: isMatchPoint(),
        matchSummary: getMatchSummary(),
        ladder: rankedLadder.getHudState(false),
      };
  hud.update(simulation.state, simulation.ball, hudOptions);
  networkDebugOverlay?.update(onlineClient?.getNetworkDebug());
  view.render();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
