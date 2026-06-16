import { GameSimulation } from "../game/GameSimulation";
import type { GameModel, PaddleState, PlayerIndex, PlayerInput, SimulationEvent } from "../game/state";
import { cloneVec3, lengthVec3, type Vec2, type Vec3 } from "../game/vector";
import { multiplayer } from "../config";
import {
  ballCorrectionOffset,
  ballCorrectionPolicy,
  blendSecondsForCorrectionDistance,
  shouldHardSnapBallCorrection,
  shouldSampleBallCorrection,
} from "./correctionPolicy";
import { HostAuthoritativeP2PRoom } from "./HostAuthoritativeP2PRoom";
import { clonePlayerInput, withOnlinePaddleResponse } from "./inputSanitization";
import { opponentInterpolationDelayTicks } from "./interpolation";
import { PeerConnectionAdapter, type PeerConnectionStatus } from "./PeerConnectionAdapter";
import {
  makeEnvelope,
  networkTickRate,
  paddleSampleRate,
  protocolVersion,
  snapshotRate,
  type ClientMessage,
  type NetworkEnvelope,
  type NetworkPaddleSample,
  type P2PSignal,
  type RankedLeaderboardEntry,
  type RankedMatchResult,
  type RankedProfileSnapshot,
  type RoomPlayer,
  type ServerEnvelope,
  type ServerMessage,
  type TransportChannel,
} from "./protocol";

type OnlineGameClientOptions = {
  url: string;
  roomCode?: string;
  botOpponent?: boolean;
  matchmaking?: boolean;
  ranked?: boolean;
  leaderboard?: boolean;
  p2pDirect?: boolean;
  peerConnectionConfiguration?: RTCConfiguration;
  peerConnectionFactory?: () => RTCPeerConnection;
  onRoomCode?: (roomCode: string) => void;
  onPlayerAssigned?: (player: PlayerIndex) => void;
};

type ServeHintOverride = {
  kicker: string;
  action: string;
};

type RemotePaddleSample = {
  tick: number;
  serverTime: number;
  pos: Vec2;
  vel: Vec2;
  target: Vec2;
};

type StoredRoomSession = {
  url: string;
  roomCode: string;
  playerIndex: PlayerIndex;
  reconnectToken: string;
};

export type NetworkDebugSnapshot = {
  roomCode: string;
  localPlayer: PlayerIndex;
  transportRoute: string;
  p2pStatus: string;
  p2pRttMs: number;
  p2pPacketJitterMs: number;
  p2pFailure: boolean;
  ready: boolean;
  connected: boolean;
  status: string;
  rttMs: number;
  rttJitterMs: number;
  paddleJitterMs: number;
  interpolationDelayTicks: number;
  interpolationDelayMs: number;
  predictedTick: number;
  remoteSamples: number;
  reconnectAttempts: number;
  lastCorrectionDistance: number;
  maxCorrectionDistance: number;
  correctionSamples: number;
  blendedCorrections: number;
  hardCorrections: number;
  heldSnapshots: number;
  ignoredStalePackets: number;
  ignoredStaleSnapshots: number;
  ignoredStaleEvents: number;
  ignoredStaleSequences: number;
  duplicatePredictedEvents: number;
};

export type ConnectionRouteSnapshot = {
  label: string;
  detail: string;
  directFailure: boolean;
  retryAvailable: boolean;
  serverModeAvailable: boolean;
};

export type OnlineMenuSnapshot = {
  isOnline: boolean;
  modeLabel: string;
  status: string;
  roomCode: string;
  canCopyInvite: boolean;
  canLeave: boolean;
  rematchPending: boolean;
};

export type ServerRankedHudState = {
  modeLabel: string;
  rankLabel: string;
  progressLabel: string;
  detailLabel: string;
  meterValue: number;
  isPaused: boolean;
};

export type RankedLeaderboardPanelState = {
  statusLabel: string;
  updatedLabel: string;
  viewerProfileId?: string;
  entries: RankedLeaderboardEntry[];
};

const fixedDt = 1 / networkTickRate;
const inputSendIntervalTicks = 2;
const maxHistoryTicks = networkTickRate * 6;
const localPredictionSnapshotHoldTicks = Math.round(networkTickRate * 0.75);
const predictedEventDedupeWindowTicks = Math.round(networkTickRate * 0.35);
const defaultRemoteInput: PlayerInput = {
  targetX: 0,
  targetY: 0,
  pointerActive: true,
  actionPressed: false,
};
const emptyLocalInput: PlayerInput = {
  targetX: 0,
  targetY: 0,
  pointerActive: false,
  actionPressed: false,
  responseRate: multiplayer.onlinePracticePaddle.responseRate,
};

function fallbackInput(input: PlayerInput): PlayerInput {
  return {
    ...clonePlayerInput(input),
    actionPressed: false,
  };
}

function cloneSample(sample: NetworkPaddleSample, tick: number, serverTime: number): RemotePaddleSample {
  return {
    tick,
    serverTime,
    pos: { x: sample.pos.x, y: sample.pos.y },
    vel: { x: sample.vel.x, y: sample.vel.y },
    target: { x: sample.target.x, y: sample.target.y },
  };
}

function paddleToSample(paddle: PaddleState, tick: number, serverTime: number): RemotePaddleSample {
  return {
    tick,
    serverTime,
    pos: { x: paddle.pos.x, y: paddle.pos.y },
    vel: { x: paddle.vel.x, y: paddle.vel.y },
    target: { x: paddle.target.x, y: paddle.target.y },
  };
}

function interpolateVec2(left: Vec2, right: Vec2, t: number): Vec2 {
  return {
    x: left.x + (right.x - left.x) * t,
    y: left.y + (right.y - left.y) * t,
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function roundDistance(value: number) {
  return Math.round(value * 1000) / 1000;
}

function ratingMeterValue(rating: number) {
  return clamp((rating - 900) / 700, 0, 1);
}

function eventLooksPredicted(predictedEvents: readonly SimulationEvent[], event: SimulationEvent) {
  return predictedEvents.some((predicted) => eventsMatch(predicted, event));
}

function eventsMatch(left: SimulationEvent, right: SimulationEvent) {
  if (left.type !== right.type) return false;

  if (left.type === "wallBounce" && right.type === "wallBounce") {
    return left.axis === right.axis && Math.abs(left.z - right.z) < 0.45;
  }
  if (left.type === "serve" && right.type === "serve") {
    return left.player === right.player;
  }
  if (left.type === "paddleHit" && right.type === "paddleHit") {
    return left.player === right.player;
  }
  if (left.type === "ballReset" && right.type === "ballReset") {
    return left.server === right.server;
  }
  if (left.type === "score" && right.type === "score") {
    return left.scorer === right.scorer && left.playerScore === right.playerScore && left.botScore === right.botScore;
  }
  if (left.type === "matchEnd" && right.type === "matchEnd") {
    return left.winner === right.winner;
  }

  return true;
}

export class OnlineGameClient {
  private socket?: WebSocket;
  private peer?: PeerConnectionAdapter<ClientMessage | ServerMessage, ClientMessage | ServerMessage>;
  private p2pHostRoom?: HostAuthoritativeP2PRoom;
  private sequence = 0;
  private lastUnreliableSequence = -1;
  private lastSnapshotTick = -1;
  private lastEventTick = -1;
  private pingTimer?: number;
  private reconnectTimer?: number;
  private p2pNegotiationTimer?: number;
  private p2pStatsTimer?: number;
  private pingId = 1;
  private readonly queuedEvents: SimulationEvent[] = [];
  private readonly localInputHistory = new Map<number, PlayerInput>();
  private readonly predictedEventsByTick = new Map<number, SimulationEvent[]>();
  private readonly remotePaddleSamples: RemotePaddleSample[] = [];
  private readonly ballVisualOffset: Vec3 = { x: 0, y: 0, z: 0 };
  private ballCorrectionBlendSeconds = ballCorrectionPolicy.minBlendSeconds;
  private status = "CONNECTING";
  private assignedPlayer: PlayerIndex = 0;
  private connected = false;
  private ready = false;
  private roomCode = "";
  private matchId = "";
  private playingBot = false;
  private rankedProfileToken = "";
  private rankedProfile?: RankedProfileSnapshot;
  private rankedResult?: RankedMatchResult;
  private rankedLeaderboardEntries: RankedLeaderboardEntry[] = [];
  private rankedLeaderboardViewerProfileId?: string;
  private rankedLeaderboardStatus = "SYNCING LADDER";
  private rankedLeaderboardUpdatedAt = 0;
  private players: RoomPlayer[] = [];
  private p2pDirectActive = false;
  private p2pDirectDisabled = false;
  private p2pFailure = false;
  private p2pOfferStarted = false;
  private p2pStatus = "OFF";
  private rematchRequested = false;
  private reconnectToken = "";
  private reconnectAttempts = 0;
  private attemptedResume = false;
  private predictedTick = 0;
  private pendingLocalPredictionTick?: number;
  private lastLocalInput: PlayerInput = emptyLocalInput;
  private clockOffsetMs = 0;
  private hasClockSync = false;
  private rttMs = 80;
  private rttJitterMs = 0;
  private p2pRttMs = 0;
  private p2pPacketJitterMs = 0;
  private paddleJitterMs = 0;
  private previousRttMs?: number;
  private previousP2PArrivalMs?: number;
  private previousP2PSentAt?: number;
  private previousPaddleArrivalMs?: number;
  private lastCorrectionDistance = 0;
  private maxCorrectionDistance = 0;
  private correctionSamples = 0;
  private blendedCorrections = 0;
  private hardCorrections = 0;
  private heldSnapshots = 0;
  private ignoredStalePackets = 0;
  private ignoredStaleSnapshots = 0;
  private ignoredStaleEvents = 0;
  private ignoredStaleSequences = 0;
  private duplicatePredictedEvents = 0;

  constructor(
    private readonly simulation: GameSimulation,
    private readonly options: OnlineGameClientOptions,
  ) {}

  get localPlayer() {
    return this.assignedPlayer;
  }

  get opponentLabel() {
    return this.playingBot ? "BOT" : "OPP";
  }

  get statusOverride() {
    return this.ready ? undefined : this.status;
  }

  get serveHintOverride(): ServeHintOverride | undefined {
    if (this.simulation.state.winner) {
      return {
        kicker: this.rematchRequested ? "REMATCH REQUESTED" : "MATCH COMPLETE",
        action: this.rematchRequested ? "WAITING" : "REMATCH",
      };
    }
    if (this.ready) return undefined;
    return {
      kicker: this.status,
      action: this.roomCode ? `ROOM ${this.roomCode}` : "CONNECTING",
    };
  }

  getBallVisualOffset() {
    return this.ballVisualOffset;
  }

  getNetworkDebug(): NetworkDebugSnapshot {
    const interpolationDelayTicks = this.interpolationDelayTicks();
    return {
      roomCode: this.roomCode,
      localPlayer: this.assignedPlayer,
      transportRoute: this.transportRoute(),
      p2pStatus: this.p2pStatus,
      p2pRttMs: Math.round(this.p2pRttMs),
      p2pPacketJitterMs: Math.round(this.p2pPacketJitterMs),
      p2pFailure: this.p2pFailure,
      ready: this.ready,
      connected: this.connected,
      status: this.status,
      rttMs: Math.round(this.rttMs),
      rttJitterMs: Math.round(this.rttJitterMs),
      paddleJitterMs: Math.round(this.paddleJitterMs),
      interpolationDelayTicks,
      interpolationDelayMs: Math.round((interpolationDelayTicks / networkTickRate) * 1000),
      predictedTick: this.predictedTick,
      remoteSamples: this.remotePaddleSamples.length,
      reconnectAttempts: this.reconnectAttempts,
      lastCorrectionDistance: roundDistance(this.lastCorrectionDistance),
      maxCorrectionDistance: roundDistance(this.maxCorrectionDistance),
      correctionSamples: this.correctionSamples,
      blendedCorrections: this.blendedCorrections,
      hardCorrections: this.hardCorrections,
      heldSnapshots: this.heldSnapshots,
      ignoredStalePackets: this.ignoredStalePackets,
      ignoredStaleSnapshots: this.ignoredStaleSnapshots,
      ignoredStaleEvents: this.ignoredStaleEvents,
      ignoredStaleSequences: this.ignoredStaleSequences,
      duplicatePredictedEvents: this.duplicatePredictedEvents,
    };
  }

  getConnectionRoute(): ConnectionRouteSnapshot {
    const route = this.transportRoute();
    const directRequested = this.options.p2pDirect && !this.playingBot && !this.p2pDirectDisabled;
    const label =
      route === "p2p-host"
        ? "DIRECT P2P HOST"
        : route === "p2p-guest"
          ? "DIRECT P2P GUEST"
          : route === "server-signaling"
            ? "P2P SETUP"
            : "SERVER ROUTED";
    const detail = this.p2pFailure
      ? "DIRECT CONNECTION FAILED"
      : directRequested
        ? this.p2pStatus
        : this.status || (this.connected ? "CONNECTED" : "CONNECTING");

    return {
      label,
      detail,
      directFailure: this.p2pFailure,
      retryAvailable: Boolean(this.options.p2pDirect && !this.playingBot && this.p2pFailure),
      serverModeAvailable: Boolean(this.options.p2pDirect && !this.playingBot && !this.p2pDirectActive && (this.p2pFailure || directRequested)),
    };
  }

  getOnlineMenu(): OnlineMenuSnapshot {
    return {
      isOnline: true,
      modeLabel: this.playingBot
        ? "ONLINE BOT"
        : this.options.leaderboard
          ? "SERVER LADDER"
        : this.options.ranked
          ? "SERVER RANKED"
        : this.options.matchmaking && !this.roomCode
          ? "QUICK MATCH"
          : this.options.p2pDirect && !this.p2pDirectDisabled
            ? "DIRECT ROOM"
            : "ONLINE ROOM",
      status: this.status || (this.ready ? "READY" : this.connected ? "CONNECTED" : "CONNECTING"),
      roomCode: this.roomCode,
      canCopyInvite: Boolean(this.roomCode && !this.playingBot && !this.options.ranked),
      canLeave: Boolean(this.connected || this.roomCode),
      rematchPending: this.rematchRequested,
    };
  }

  getRankedLeaderboardState(): RankedLeaderboardPanelState {
    return {
      statusLabel: this.rankedLeaderboardStatus,
      updatedLabel: this.rankedLeaderboardUpdatedAt > 0 ? formatClockTime(this.rankedLeaderboardUpdatedAt) : "",
      viewerProfileId: this.rankedLeaderboardViewerProfileId,
      entries: this.rankedLeaderboardEntries,
    };
  }

  getServerRankedHudState(): ServerRankedHudState | undefined {
    if (!this.options.ranked) return undefined;
    const profile = this.rankedProfile;
    if (!profile) {
      return {
        modeLabel: "SERVER RANKED",
        rankLabel: "SYNCING PROFILE",
        progressLabel: "SERVER AUTHORITY",
        detailLabel: this.status || "CONNECTING",
        meterValue: 0,
        isPaused: false,
      };
    }

    const detailLabel = this.rankedResult
      ? `${this.rankedResult.outcome === "win" ? "+" : ""}${this.rankedResult.ratingDelta} RATING`
      : profile.streak > 0
        ? `STREAK ${profile.streak}`
        : "SERVER AUTHORITY";

    return {
      modeLabel: "SERVER RANKED",
      rankLabel: profile.tierLabel.toUpperCase(),
      progressLabel: `${profile.rating} RATING · ${profile.wins}-${profile.losses}`,
      detailLabel,
      meterValue: ratingMeterValue(profile.rating),
      isPaused: false,
    };
  }

  connect() {
    if (this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return;
    const socket = new WebSocket(this.options.url);
    this.socket = socket;

    socket.addEventListener("open", () => {
      if (this.socket !== socket) return;
      this.connected = true;
      this.lastUnreliableSequence = -1;
      this.reconnectAttempts = 0;
      this.clearReconnectTimer();
      const preferredRoomCode = this.roomCode || this.options.roomCode;
      const storedSession = preferredRoomCode ? this.loadStoredSession(preferredRoomCode) : undefined;
      if (storedSession) {
        this.roomCode = storedSession.roomCode;
        this.assignedPlayer = storedSession.playerIndex;
        this.reconnectToken = storedSession.reconnectToken;
        this.attemptedResume = true;
        this.status = "RESUMING ROOM";
        this.send("reliable", {
          type: "resumeRoom",
          roomCode: storedSession.roomCode,
          playerIndex: storedSession.playerIndex,
          reconnectToken: storedSession.reconnectToken,
        });
      } else if (preferredRoomCode) {
        this.attemptedResume = false;
        this.status = "JOINING ROOM";
        this.send("reliable", { type: "joinRoom", roomCode: preferredRoomCode });
      } else if (this.options.botOpponent) {
        this.attemptedResume = false;
        this.playingBot = true;
        this.status = "CREATING BOT ROOM";
        this.send("reliable", { type: "createBotRoom" });
      } else if (this.options.ranked) {
        this.attemptedResume = false;
        this.p2pDirectDisabled = true;
        this.status = "RANKED MATCHMAKING";
        this.send("reliable", { type: "joinRanked", profileToken: this.loadRankedProfileToken() });
      } else if (this.options.leaderboard) {
        this.attemptedResume = false;
        this.status = "SERVER LADDER";
        this.requestRankedLeaderboard();
      } else if (this.options.matchmaking) {
        this.attemptedResume = false;
        this.status = "MATCHMAKING";
        this.send("reliable", { type: "joinMatchmaking" });
      } else {
        this.attemptedResume = false;
        this.status = "CREATING ROOM";
        this.send("reliable", { type: "createRoom" });
      }
      this.startPing();
    });
    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) return;
      this.handleRawMessage(String(event.data));
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.connected = false;
      this.ready = false;
      if (this.peer || this.p2pDirectActive) {
        this.closePeerConnection("SIGNALING CLOSED");
      }
      this.stopPing();
      if (this.roomCode && this.reconnectToken) {
        this.status = "RECONNECTING";
        this.scheduleReconnect();
      } else {
        this.status = "DISCONNECTED";
      }
    });
    socket.addEventListener("error", () => {
      if (this.socket !== socket) return;
      this.status = "CONNECTION ERROR";
    });
  }

  requestRankedLeaderboard(limit = 10) {
    this.rankedLeaderboardStatus = "SYNCING LADDER";
    this.send("reliable", { type: "requestRankedLeaderboard", limit, profileToken: this.rankedProfileToken || this.loadRankedProfileToken() });
  }

  retryP2PDirect() {
    if (!this.options.p2pDirect || this.playingBot) return;
    this.p2pDirectDisabled = false;
    this.p2pFailure = false;
    this.closePeerConnection("RETRYING DIRECT");
    this.p2pStatus = "RETRYING";
    if (this.roomCode) {
      this.ensurePeerConnection();
    }
    if (this.ready) {
      this.startPeerNegotiation();
    }
  }

  useServerRoutedMode() {
    if (this.p2pDirectActive) return;
    this.p2pDirectDisabled = true;
    this.p2pFailure = false;
    this.closePeerConnection("OFF");
    this.p2pStatus = "OFF";
  }

  requestRematch() {
    if (!this.simulation.state.winner || this.rematchRequested) return;
    this.rematchRequested = true;
    this.status = "REMATCH REQUESTED";

    if (this.p2pDirectActive && this.assignedPlayer === 0 && this.p2pHostRoom) {
      const events = this.p2pHostRoom.requestRematch(0);
      if (events.length > 0) {
        this.rematchRequested = false;
        this.status = "";
      }
      this.queuedEvents.push(...events);
      return;
    }
    if (this.p2pDirectActive && this.assignedPlayer === 1) {
      this.sendPeer("reliable", { type: "requestRematch" });
      return;
    }

    this.send("reliable", { type: "requestRematch" });
  }

  leaveRoom() {
    const roomCode = this.roomCode;
    if (roomCode) {
      this.clearStoredSession(roomCode);
    }
    this.reconnectToken = "";
    this.ready = false;
    this.status = "LEFT ROOM";
    this.send("reliable", { type: "leaveRoom" });
    this.closePeerConnection("OFF");
    this.socket?.close(1000, "leave");
  }

  updateFixed(dt: number, input: PlayerInput) {
    const onlineInput = withOnlinePaddleResponse(input);
    if (this.simulation.state.winner) {
      onlineInput.actionPressed = false;
    }
    this.lastLocalInput = clonePlayerInput(onlineInput);
    if (this.p2pHostRoom && this.p2pDirectActive) {
      const events = this.p2pHostRoom.updateFixed(dt, onlineInput);
      this.predictedTick = this.p2pHostRoom.currentTick;
      return events;
    }

    this.sendInput(this.predictedTick, onlineInput);
    if (!this.ready) return [];

    const tick = this.predictedTick;
    this.rememberLocalInput(tick, onlineInput);
    const predictedEvents = this.simulation.updateFixed(dt, this.makeInputPair(tick, onlineInput), tick);
    this.predictedTick += 1;
    this.predictedEventsByTick.set(this.predictedTick, predictedEvents);
    if (this.hasLocalPredictionEvent(predictedEvents)) {
      this.pendingLocalPredictionTick = this.predictedTick;
    }
    this.trimHistory();
    return predictedEvents;
  }

  sendInput(tick: number, input: PlayerInput) {
    if (this.p2pDirectActive && this.assignedPlayer === 1) {
      if (!this.roomCode) return;
      if (!input.actionPressed && tick % inputSendIntervalTicks !== 0) return;
      this.sendPeer("unreliableSequenced", {
        type: "input",
        tick,
        input,
      });
      return;
    }

    if (!this.connected || !this.roomCode) return;
    if (!input.actionPressed && tick % inputSendIntervalTicks !== 0) return;
    this.send("unreliableSequenced", {
      type: "input",
      tick,
      input,
    });
  }

  consumeEvents() {
    return this.queuedEvents.splice(0);
  }

  advancePresentation(dt: number) {
    const amount = 1 - Math.exp(-dt / this.ballCorrectionBlendSeconds);
    this.ballVisualOffset.x += (0 - this.ballVisualOffset.x) * amount;
    this.ballVisualOffset.y += (0 - this.ballVisualOffset.y) * amount;
    this.ballVisualOffset.z += (0 - this.ballVisualOffset.z) * amount;

    if (lengthVec3(this.ballVisualOffset) < ballCorrectionPolicy.settleDistance) {
      this.clearBallVisualOffset();
    }
  }

  private handleRawMessage(raw: string) {
    let envelope: ServerEnvelope;
    try {
      envelope = JSON.parse(raw) as ServerEnvelope;
    } catch {
      this.status = "BAD SERVER MESSAGE";
      return;
    }

    if (envelope.protocolVersion !== protocolVersion) {
      this.status = "PROTOCOL MISMATCH";
      return;
    }

    if (envelope.channel === "unreliableSequenced") {
      if (envelope.sequence <= this.lastUnreliableSequence) {
        this.ignoredStalePackets += 1;
        this.ignoredStaleSequences += 1;
        return;
      }
      this.lastUnreliableSequence = envelope.sequence;
    }

    this.handleMessage(envelope.message, "server");
  }

  private handleMessage(message: ServerMessage, source: "server" | "peer") {
    if (source === "server" && this.shouldIgnoreServerAuthorityMessage(message)) {
      return;
    }

    if (message.type === "hello") {
      this.syncClockFromServerTime(message.serverTime);
      return;
    }

    if (message.type === "rankedProfile") {
      this.rankedProfileToken = message.profileToken;
      this.rankedProfile = message.profile;
      this.storeRankedProfileToken(message.profileToken);
      return;
    }

    if (message.type === "roomCreated" || message.type === "roomJoined" || message.type === "roomResumed") {
      this.roomCode = message.roomCode;
      this.matchId = message.matchId;
      this.assignedPlayer = message.playerIndex;
      this.playingBot = this.remotePlayerIsBot(message.players, message.playerIndex);
      this.players = message.players;
      this.reconnectToken = message.reconnectToken;
      this.attemptedResume = false;
      if (message.type !== "roomResumed") {
        this.rankedResult = undefined;
      }
      this.ready = false;
      this.storeSession(message.roomCode, message.playerIndex, message.reconnectToken);
      this.syncClockFromServerTime(message.serverTime);
      this.initializeFromAuthoritativeModel(message.model, message.tick);
      this.seedRemotePaddleFromModel(message.model, message.tick, message.serverTime);
      this.options.onRoomCode?.(message.roomCode);
      this.options.onPlayerAssigned?.(message.playerIndex);
      this.status = message.type === "roomCreated" ? "WAITING FOR OPPONENT" : "WAITING FOR MATCH";
      return;
    }

    if (message.type === "roomReady") {
      this.roomCode = message.roomCode;
      this.matchId = message.matchId;
      this.players = message.players;
      this.ready = true;
      this.syncClockFromServerTime(message.serverTime);
      this.localInputHistory.clear();
      this.predictedEventsByTick.clear();
      this.reconcileToAuthoritativeModel(message.model, message.tick, message.serverTime, false);
      this.seedRemotePaddleFromModel(message.model, message.tick, message.serverTime);
      this.status = "";
      if (source === "server") {
        this.startPeerNegotiation();
      }
      return;
    }

    if (message.type === "matchmakingQueued") {
      this.ready = false;
      this.status = "MATCHMAKING";
      return;
    }

    if (message.type === "rankedQueued") {
      this.ready = false;
      this.rankedProfile = message.profile;
      this.status = "RANKED MATCHMAKING";
      return;
    }

    if (message.type === "rankedResult") {
      this.rankedProfile = message.result.profile;
      this.rankedResult = message.result;
      return;
    }

    if (message.type === "rankedLeaderboard") {
      this.rankedLeaderboardEntries = message.entries;
      this.rankedLeaderboardViewerProfileId = message.viewerProfileId;
      this.rankedLeaderboardUpdatedAt = message.serverTime;
      this.rankedLeaderboardStatus = message.entries.length > 0 ? `${message.entries.length} RANKED PROFILES` : "NO RANKED RESULTS";
      if (this.options.leaderboard && !this.roomCode) {
        this.status = this.rankedLeaderboardStatus;
      }
      return;
    }

    if (message.type === "p2pSignal") {
      this.acceptPeerSignal(message.signal);
      return;
    }

    if (message.type === "p2pDirectStarted") {
      this.players = message.players;
      this.matchId = message.matchId;
      this.p2pStatus = this.p2pDirectActive ? "DIRECT CONFIRMED" : "DIRECT READY";
      return;
    }

    if (message.type === "rematchRequested") {
      this.players = message.players;
      this.rematchRequested = message.playerIndex === this.assignedPlayer || this.rematchRequested;
      this.status = message.playerIndex === this.assignedPlayer ? "REMATCH REQUESTED" : "OPPONENT WANTS REMATCH";
      return;
    }

    if (message.type === "rematchStarted") {
      this.players = message.players;
      this.matchId = message.matchId;
      this.rematchRequested = false;
      this.rankedResult = undefined;
      this.ready = true;
      this.status = "";
      this.syncClockFromServerTime(message.serverTime);
      this.localInputHistory.clear();
      this.predictedEventsByTick.clear();
      this.remotePaddleSamples.splice(0);
      this.pendingLocalPredictionTick = undefined;
      this.reconcileToAuthoritativeModel(message.model, message.tick, message.serverTime, false);
      this.seedRemotePaddleFromModel(message.model, message.tick, message.serverTime);
      this.queuedEvents.push(...message.events);
      return;
    }

    if (message.type === "paddleSample") {
      this.recordPaddleSamples(message.paddles, message.tick, message.serverTime);
      return;
    }

    if (message.type === "snapshot") {
      if (message.tick < this.lastSnapshotTick) {
        this.ignoredStalePackets += 1;
        this.ignoredStaleSnapshots += 1;
        return;
      }
      this.lastSnapshotTick = message.tick;
      this.seedRemotePaddleFromModel(message.model, message.tick, message.serverTime);
      if (this.shouldHoldSnapshotForLocalPrediction(message.tick)) {
        this.heldSnapshots += 1;
        return;
      }
      if (this.ready) {
        this.reconcileToAuthoritativeModel(message.model, message.tick, message.serverTime, true);
      } else {
        this.initializeFromAuthoritativeModel(message.model, message.tick);
      }
      return;
    }

    if (message.type === "events") {
      if (message.events.some((event) => event.type === "matchEnd")) {
        this.rematchRequested = false;
      }
      if (message.tick < this.lastEventTick) {
        this.ignoredStalePackets += 1;
        this.ignoredStaleEvents += 1;
        return;
      }
      this.lastEventTick = message.tick;
      this.pendingLocalPredictionTick = undefined;
      this.seedRemotePaddleFromModel(message.model, message.tick, message.serverTime);
      const predicted = this.predictedEventsNear(message.tick);
      const serverOnlyEvents = message.events.filter((event) => !eventLooksPredicted(predicted, event));
      this.duplicatePredictedEvents += message.events.length - serverOnlyEvents.length;
      this.reconcileToAuthoritativeModel(message.model, message.tick, message.serverTime, this.shouldBlendEventCorrection(message.events));
      this.queuedEvents.push(...serverOnlyEvents);
      return;
    }

    if (message.type === "playerDisconnected") {
      this.ready = false;
      this.rematchRequested = false;
      if (this.peer || this.p2pDirectActive) {
        this.closePeerConnection("PEER DISCONNECTED");
      }
      this.status = "OPPONENT RECONNECTING";
      return;
    }

    if (message.type === "playerLeft") {
      this.ready = false;
      this.rematchRequested = false;
      if (this.peer || this.p2pDirectActive) {
        this.closePeerConnection("PEER LEFT");
      }
      this.status = "OPPONENT LEFT";
      return;
    }

    if (message.type === "serverShutdown") {
      this.ready = false;
      this.status = message.message.toUpperCase();
      if (this.peer || this.p2pDirectActive) {
        this.closePeerConnection("SERVER SHUTDOWN");
      }
      return;
    }

    if (message.type === "pong") {
      this.recordPong(message.clientTime, message.serverTime);
      return;
    }

    if (message.type === "error") {
      if (this.isP2PError(message.code)) {
        this.p2pStatus = message.code.toUpperCase();
        return;
      }

      const preferredRoomCode = this.roomCode || this.options.roomCode;
      if ((message.code === "resume_denied" || message.code === "room_not_found") && this.options.botOpponent) {
        if (preferredRoomCode) {
          this.clearStoredSession(preferredRoomCode);
        }
        this.roomCode = "";
        this.reconnectToken = "";
        this.attemptedResume = false;
        this.playingBot = true;
        this.status = "CREATING BOT ROOM";
        this.send("reliable", { type: "createBotRoom" });
        return;
      }

      if (message.code === "resume_denied" && this.attemptedResume && preferredRoomCode) {
        this.clearStoredSession(preferredRoomCode);
        this.reconnectToken = "";
        this.attemptedResume = false;
        this.status = "JOINING ROOM";
        this.send("reliable", { type: "joinRoom", roomCode: preferredRoomCode });
        return;
      }

      this.ready = false;
      this.status = message.message.toUpperCase();
    }
  }

  private ensurePeerConnection() {
    if (!this.options.p2pDirect || this.playingBot || this.p2pDirectDisabled || this.p2pFailure) return false;
    if (this.peer) return true;
    if (typeof RTCPeerConnection === "undefined") {
      this.p2pStatus = "UNSUPPORTED";
      return false;
    }

    this.p2pStatus = "WAITING";
    const peerConnection = this.options.peerConnectionFactory?.();
    this.peer = new PeerConnectionAdapter<ClientMessage | ServerMessage, ClientMessage | ServerMessage>({
      role: this.assignedPlayer === 0 ? "offerer" : "answerer",
      configuration: this.options.peerConnectionConfiguration,
      peerConnection,
      onSignal: (signal) => {
        this.send("reliable", { type: "p2pSignal", signal });
      },
      onMessage: (channel, envelope) => {
        this.handlePeerEnvelope(channel, envelope);
      },
      onChannelOpen: () => {
        this.activatePeerRoomIfReady();
      },
      onPeerReady: () => {
        this.activatePeerRoomIfReady();
      },
      onStatusChange: (status) => {
        this.recordPeerStatus(status);
      },
      onError: (error) => {
        this.recordPeerError(error);
      },
    });
    this.startP2PStats();
    return true;
  }

  private startPeerNegotiation() {
    if (!this.ensurePeerConnection() || !this.peer || this.p2pDirectActive) return;
    this.p2pStatus = "NEGOTIATING";
    this.startP2PNegotiationTimeout();
    if (this.assignedPlayer !== 0 || this.p2pOfferStarted) return;

    this.p2pOfferStarted = true;
    void this.peer
      .createOffer()
      .then(() => {
        this.announceLocalPeerReady();
      })
      .catch((error) => {
        this.recordPeerError(error instanceof Error ? error : new Error("Unable to create P2P offer."));
      });
  }

  private acceptPeerSignal(signal: P2PSignal) {
    if (!this.ensurePeerConnection() || !this.peer) return;
    this.p2pStatus = this.p2pDirectActive ? "DIRECT" : "NEGOTIATING";
    void this.peer
      .acceptSignal(signal)
      .then(() => {
        this.announceLocalPeerReady();
        this.activatePeerRoomIfReady();
      })
      .catch((error) => {
        this.recordPeerError(error instanceof Error ? error : new Error("Unable to accept P2P signal."));
      });
  }

  private activatePeerRoomIfReady() {
    if (!this.peer?.isReady || this.p2pDirectActive || this.playingBot || !this.roomCode) return;

    this.p2pDirectActive = true;
    this.p2pStatus = "DIRECT";
    this.p2pFailure = false;
    this.clearP2PNegotiationTimeout();
    this.send("reliable", { type: "p2pDirectReady", ready: true });
    this.localInputHistory.clear();
    this.predictedEventsByTick.clear();
    this.remotePaddleSamples.splice(0);
    this.pendingLocalPredictionTick = undefined;
    this.lastSnapshotTick = -1;
    this.lastEventTick = -1;

    if (this.assignedPlayer === 0) {
      this.p2pHostRoom = new HostAuthoritativeP2PRoom({
        simulation: this.simulation,
        roomCode: this.roomCode,
        matchId: this.matchId,
        players: this.players,
        startTick: this.predictedTick,
        send: (channel, message) => {
          this.sendPeer(channel, message);
        },
      });
      this.ready = true;
      this.status = "";
      this.p2pHostRoom.announceReady();
      return;
    }

    this.ready = false;
    this.status = "SYNCING DIRECT";
  }

  private announceLocalPeerReady() {
    if (!this.peer?.isLocallyReady || this.p2pDirectActive || this.playingBot || !this.roomCode) return;
    this.send("reliable", { type: "p2pSignal", signal: { kind: "peerReady", ready: true } });
  }

  private handlePeerEnvelope(channel: TransportChannel, envelope: NetworkEnvelope<ClientMessage | ServerMessage>) {
    if (channel === "unreliableSequenced") {
      this.observeP2PPacketArrival(envelope);
    }

    if (this.assignedPlayer === 0 && this.p2pHostRoom) {
      const message = envelope.message as ClientMessage;
      const events = this.p2pHostRoom.receiveMessage(message);
      if (message.type === "requestRematch") {
        this.status = "OPPONENT WANTS REMATCH";
      }
      if (events.length > 0) {
        this.rematchRequested = false;
        this.status = "";
      }
      this.queuedEvents.push(...events);
      return;
    }

    const message = envelope.message as ServerMessage;
    this.handleMessage(message, "peer");
  }

  private sendPeer(channel: TransportChannel, message: ClientMessage | ServerMessage) {
    if (!this.peer?.isReady) return;
    try {
      this.peer.sendMessage(channel, message);
    } catch (error) {
      this.recordPeerError(error instanceof Error ? error : new Error("Unable to send P2P message."));
    }
  }

  private recordPeerStatus(status: PeerConnectionStatus) {
    if (!this.peer) return;
    if (status === "failed") {
      this.failP2PNegotiation("DIRECT CONNECTION FAILED");
      return;
    }
    if (status === "closed") {
      this.closePeerConnection("CLOSED");
      return;
    }
    if (status === "disconnected" && this.p2pDirectActive) {
      this.ready = false;
      this.p2pStatus = "DISCONNECTED";
      this.status = "DIRECT DISCONNECTED";
      return;
    }
    if (!this.p2pDirectActive && status === "connected") {
      this.p2pStatus = "NEGOTIATING";
    }
  }

  private recordPeerError(error: Error) {
    if (this.p2pDirectActive) {
      this.p2pStatus = error.message.toUpperCase();
      this.ready = false;
      this.status = "DIRECT CONNECTION ERROR";
      return;
    }
    this.failP2PNegotiation(error.message || "DIRECT CONNECTION FAILED");
  }

  private closePeerConnection(status: string) {
    const peer = this.peer;
    this.clearP2PNegotiationTimeout();
    this.stopP2PStats();
    if (this.p2pDirectActive) {
      this.send("reliable", { type: "p2pDirectReady", ready: false });
    }
    this.peer = undefined;
    this.p2pHostRoom = undefined;
    this.p2pDirectActive = false;
    this.p2pOfferStarted = false;
    this.p2pStatus = status;
    this.previousP2PArrivalMs = undefined;
    this.previousP2PSentAt = undefined;
    peer?.close();
  }

  private failP2PNegotiation(status: string) {
    if (this.p2pDirectActive) return;
    this.p2pFailure = true;
    this.closePeerConnection(status.toUpperCase());
    this.p2pStatus = status.toUpperCase();
  }

  private startP2PNegotiationTimeout() {
    if (this.p2pNegotiationTimer !== undefined) return;
    this.p2pNegotiationTimer = window.setTimeout(() => {
      this.p2pNegotiationTimer = undefined;
      if (this.peer && !this.p2pDirectActive) {
        this.failP2PNegotiation("DIRECT CONNECTION FAILED");
      }
    }, multiplayer.p2p.negotiationTimeoutMs);
  }

  private clearP2PNegotiationTimeout() {
    if (this.p2pNegotiationTimer === undefined) return;
    window.clearTimeout(this.p2pNegotiationTimer);
    this.p2pNegotiationTimer = undefined;
  }

  private startP2PStats() {
    this.stopP2PStats();
    this.p2pStatsTimer = window.setInterval(() => {
      void this.sampleP2PStats();
    }, multiplayer.p2p.statsIntervalMs);
    void this.sampleP2PStats();
  }

  private stopP2PStats() {
    if (this.p2pStatsTimer === undefined) return;
    window.clearInterval(this.p2pStatsTimer);
    this.p2pStatsTimer = undefined;
  }

  private async sampleP2PStats() {
    const rttMs = await this.peer?.getSelectedCandidatePairRttMs().catch(() => undefined);
    if (rttMs === undefined) return;
    this.p2pRttMs = this.p2pRttMs === 0 ? rttMs : this.p2pRttMs * 0.82 + rttMs * 0.18;
  }

  private shouldIgnoreServerAuthorityMessage(message: ServerMessage) {
    return (
      this.p2pDirectActive &&
      (message.type === "roomReady" || message.type === "events" || message.type === "snapshot" || message.type === "paddleSample")
    );
  }

  private isP2PError(code: string) {
    return code === "p2p_unavailable" || code === "peer_unavailable" || code === "bad_signal";
  }

  private transportRoute() {
    if (this.p2pDirectActive) {
      return this.assignedPlayer === 0 ? "p2p-host" : "p2p-guest";
    }
    return this.options.p2pDirect && !this.p2pDirectDisabled && !this.p2pFailure ? "server-signaling" : "server-routed";
  }

  private initializeFromAuthoritativeModel(model: GameModel, tick: number) {
    this.simulation.applyModelSnapshot(model);
    this.predictedTick = tick;
    this.clearBallVisualOffset();
  }

  private clearBallVisualOffset() {
    this.ballVisualOffset.x = 0;
    this.ballVisualOffset.y = 0;
    this.ballVisualOffset.z = 0;
    this.ballCorrectionBlendSeconds = ballCorrectionPolicy.minBlendSeconds;
  }

  private reconcileToAuthoritativeModel(model: GameModel, tick: number, serverTime: number, blendCorrection: boolean) {
    const before = cloneVec3(this.simulation.ball.pos);
    const targetTick = Math.max(this.predictedTick, this.estimatePresentTick(tick, serverTime));

    this.simulation.applyModelSnapshot(model);
    this.fastForwardFrom(tick, targetTick);
    this.predictedTick = targetTick;
    this.applyBallCorrectionBlend(before, this.simulation.ball.pos, blendCorrection);
  }

  private fastForwardFrom(fromTick: number, targetTick: number) {
    for (let tick = fromTick; tick < targetTick; tick += 1) {
      const localInput = this.localInputHistory.get(tick) ?? fallbackInput(this.lastLocalInput);
      this.simulation.updateFixed(fixedDt, this.makeInputPair(tick, localInput), tick);
    }
  }

  private makeInputPair(tick: number, localInput: PlayerInput): [PlayerInput, PlayerInput] {
    const remoteInput = this.createRemoteInput(tick);
    return this.assignedPlayer === 0 ? [localInput, remoteInput] : [remoteInput, localInput];
  }

  private createRemoteInput(tick: number): PlayerInput {
    const sample = this.interpolateRemotePaddle(tick - this.interpolationDelayTicks());
    if (!sample) return defaultRemoteInput;
    return {
      targetX: sample.pos.x,
      targetY: sample.pos.y,
      pointerActive: true,
      actionPressed: false,
    };
  }

  private interpolateRemotePaddle(targetTick: number): RemotePaddleSample | undefined {
    if (this.remotePaddleSamples.length === 0) return undefined;
    if (targetTick <= this.remotePaddleSamples[0].tick) return this.remotePaddleSamples[0];

    for (let i = 1; i < this.remotePaddleSamples.length; i += 1) {
      const after = this.remotePaddleSamples[i];
      if (targetTick <= after.tick) {
        const before = this.remotePaddleSamples[i - 1];
        const span = Math.max(after.tick - before.tick, 1);
        const t = clamp((targetTick - before.tick) / span, 0, 1);
        return {
          tick: targetTick,
          serverTime: before.serverTime + (after.serverTime - before.serverTime) * t,
          pos: interpolateVec2(before.pos, after.pos, t),
          vel: interpolateVec2(before.vel, after.vel, t),
          target: interpolateVec2(before.target, after.target, t),
        };
      }
    }

    return this.remotePaddleSamples[this.remotePaddleSamples.length - 1];
  }

  private rememberLocalInput(tick: number, input: PlayerInput) {
    this.localInputHistory.set(tick, clonePlayerInput(input));
  }

  private trimHistory() {
    const minimumTick = this.predictedTick - maxHistoryTicks;
    for (const tick of this.localInputHistory.keys()) {
      if (tick < minimumTick) this.localInputHistory.delete(tick);
    }
    for (const tick of this.predictedEventsByTick.keys()) {
      if (tick < minimumTick) this.predictedEventsByTick.delete(tick);
    }
    while (this.remotePaddleSamples.length > 0 && this.remotePaddleSamples[0].tick < minimumTick) {
      this.remotePaddleSamples.shift();
    }
  }

  private predictedEventsNear(tick: number) {
    const events: SimulationEvent[] = [];
    for (let candidate = tick - predictedEventDedupeWindowTicks; candidate <= tick + predictedEventDedupeWindowTicks; candidate += 1) {
      events.push(...(this.predictedEventsByTick.get(candidate) ?? []));
    }
    return events;
  }

  private recordPaddleSamples(samples: readonly NetworkPaddleSample[], tick: number, serverTime: number) {
    this.observePaddleArrival();
    const remoteIndex = this.assignedPlayer === 0 ? 1 : 0;
    const remoteSample = samples.find((sample) => sample.index === remoteIndex);
    if (!remoteSample) return;
    this.insertRemotePaddleSample(cloneSample(remoteSample, tick, serverTime));
  }

  private remotePlayerIsBot(players: readonly { index: PlayerIndex; kind?: string }[], localPlayer: PlayerIndex) {
    const remoteIndex = localPlayer === 0 ? 1 : 0;
    return players.some((player) => player.index === remoteIndex && player.kind === "bot");
  }

  private seedRemotePaddleFromModel(model: GameModel, tick: number, serverTime: number) {
    const remotePaddle = this.assignedPlayer === 0 ? model.bot : model.player;
    this.insertRemotePaddleSample(paddleToSample(remotePaddle, tick, serverTime));
  }

  private insertRemotePaddleSample(sample: RemotePaddleSample) {
    const existingIndex = this.remotePaddleSamples.findIndex((candidate) => candidate.tick === sample.tick);
    if (existingIndex >= 0) {
      this.remotePaddleSamples[existingIndex] = sample;
    } else {
      this.remotePaddleSamples.push(sample);
      this.remotePaddleSamples.sort((left, right) => left.tick - right.tick);
    }

    if (this.remotePaddleSamples.length > maxHistoryTicks) {
      this.remotePaddleSamples.splice(0, this.remotePaddleSamples.length - maxHistoryTicks);
    }
  }

  private observePaddleArrival() {
    const now = Date.now();
    if (this.previousPaddleArrivalMs !== undefined) {
      const expectedMs = 1000 / paddleSampleRate;
      const jitterSample = Math.abs(now - this.previousPaddleArrivalMs - expectedMs);
      this.paddleJitterMs = this.paddleJitterMs === 0 ? jitterSample : this.paddleJitterMs * 0.86 + jitterSample * 0.14;
    }
    this.previousPaddleArrivalMs = now;
  }

  private observeP2PPacketArrival(envelope: NetworkEnvelope<unknown>) {
    const now = Date.now();
    if (this.previousP2PArrivalMs !== undefined && this.previousP2PSentAt !== undefined) {
      const arrivalDelta = now - this.previousP2PArrivalMs;
      const sentDelta = Math.max(envelope.sentAt - this.previousP2PSentAt, 0);
      const expectedUpperBoundMs = Math.max(1000 / (networkTickRate / inputSendIntervalTicks), 1000 / snapshotRate);
      const jitterSample = Math.min(Math.abs(arrivalDelta - sentDelta), expectedUpperBoundMs);
      this.p2pPacketJitterMs = this.p2pPacketJitterMs === 0 ? jitterSample : this.p2pPacketJitterMs * 0.84 + jitterSample * 0.16;
    }
    this.previousP2PArrivalMs = now;
    this.previousP2PSentAt = envelope.sentAt;
  }

  private interpolationDelayTicks() {
    return opponentInterpolationDelayTicks({
      rttMs: this.rttMs,
      rttJitterMs: this.rttJitterMs,
      paddleJitterMs: this.paddleJitterMs,
    });
  }

  private shouldBlendEventCorrection(events: readonly SimulationEvent[]) {
    const hardReset = events.some((event) => event.type === "ballReset" || event.type === "score" || event.type === "matchEnd");
    if (hardReset) return false;
    return events.some((event) => event.type === "serve" || event.type === "paddleHit");
  }

  private hasLocalPredictionEvent(events: readonly SimulationEvent[]) {
    return events.some(
      (event) =>
        (event.type === "serve" && event.player === this.assignedPlayer) ||
        (event.type === "paddleHit" && event.player === this.assignedPlayer),
    );
  }

  private shouldHoldSnapshotForLocalPrediction(snapshotTick: number) {
    if (this.pendingLocalPredictionTick === undefined) return false;
    if (snapshotTick <= this.pendingLocalPredictionTick + localPredictionSnapshotHoldTicks) {
      return true;
    }
    this.pendingLocalPredictionTick = undefined;
    return false;
  }

  private applyBallCorrectionBlend(before: Vec3, after: Vec3, blendCorrection: boolean) {
    const correction = ballCorrectionOffset(before, after);
    const distance = lengthVec3(correction);
    this.lastCorrectionDistance = distance;
    this.maxCorrectionDistance = Math.max(this.maxCorrectionDistance, distance);
    if (shouldSampleBallCorrection(distance)) {
      this.correctionSamples += 1;
    }
    const hardCorrection = shouldHardSnapBallCorrection(distance, blendCorrection);
    if (hardCorrection) {
      this.hardCorrections += 1;
    }

    if (!blendCorrection || this.simulation.state.serving || this.simulation.state.winner || hardCorrection) {
      this.clearBallVisualOffset();
      return;
    }

    if (!shouldSampleBallCorrection(distance)) return;
    this.blendedCorrections += 1;
    this.ballCorrectionBlendSeconds = blendSecondsForCorrectionDistance(distance);
    this.ballVisualOffset.x += correction.x;
    this.ballVisualOffset.y += correction.y;
    this.ballVisualOffset.z += correction.z;
  }

  private estimatePresentTick(tick: number, serverTime: number) {
    const serverNow = Date.now() + this.clockOffsetMs;
    const elapsedMs = clamp(serverNow - serverTime, 0, 1600);
    return tick + Math.round((elapsedMs / 1000) * networkTickRate);
  }

  private syncClockFromServerTime(serverTime: number) {
    const offset = serverTime - Date.now();
    this.clockOffsetMs = this.hasClockSync ? this.clockOffsetMs * 0.9 + offset * 0.1 : offset;
    this.hasClockSync = true;
  }

  private recordPong(clientTime: number, serverTime: number) {
    const now = Date.now();
    const rtt = Math.max(now - clientTime, 0);
    const offset = serverTime + rtt / 2 - now;
    this.clockOffsetMs = this.hasClockSync ? this.clockOffsetMs * 0.82 + offset * 0.18 : offset;
    this.hasClockSync = true;
    this.rttMs = this.rttMs * 0.82 + rtt * 0.18;

    if (this.previousRttMs !== undefined) {
      const jitterSample = Math.abs(rtt - this.previousRttMs);
      this.rttJitterMs = this.rttJitterMs * 0.84 + jitterSample * 0.16;
    }
    this.previousRttMs = rtt;
  }

  private startPing() {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.send("reliable", {
        type: "ping",
        id: this.pingId,
        clientTime: Date.now(),
        rttMs: Math.round(this.rttMs),
      });
      this.pingId += 1;
    }, 1000);
  }

  private stopPing() {
    if (this.pingTimer === undefined) return;
    window.clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }

  private scheduleReconnect() {
    if (this.reconnectTimer !== undefined) return;
    const delay = clamp(
      multiplayer.reconnectBaseDelayMs * 2 ** this.reconnectAttempts,
      multiplayer.reconnectBaseDelayMs,
      multiplayer.reconnectMaxDelayMs,
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delay);
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer === undefined) return;
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  private storageKey(roomCode: string) {
    return `curveball:multiplayer:${this.options.url}:${roomCode}`;
  }

  private rankedProfileStorageKey() {
    return `curveball:ranked-profile:${this.options.url}`;
  }

  private loadRankedProfileToken() {
    try {
      const token = window.localStorage.getItem(this.rankedProfileStorageKey());
      return token?.startsWith("ranked_token_") ? token : undefined;
    } catch {
      return undefined;
    }
  }

  private storeRankedProfileToken(profileToken: string) {
    if (!profileToken.startsWith("ranked_token_")) return;
    try {
      window.localStorage.setItem(this.rankedProfileStorageKey(), profileToken);
    } catch {
      // The server still owns the profile; losing the token only creates a fresh anonymous profile later.
    }
  }

  private loadStoredSession(roomCode: string): StoredRoomSession | undefined {
    try {
      const raw = window.localStorage.getItem(this.storageKey(roomCode));
      if (!raw) return undefined;
      const session = JSON.parse(raw) as StoredRoomSession;
      if (
        session.url === this.options.url &&
        session.roomCode === roomCode &&
        (session.playerIndex === 0 || session.playerIndex === 1) &&
        typeof session.reconnectToken === "string" &&
        session.reconnectToken.length > 0
      ) {
        return session;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private storeSession(roomCode: string, playerIndex: PlayerIndex, reconnectToken: string) {
    try {
      const session: StoredRoomSession = {
        url: this.options.url,
        roomCode,
        playerIndex,
        reconnectToken,
      };
      window.localStorage.setItem(this.storageKey(roomCode), JSON.stringify(session));
    } catch {
      // Losing resumability is acceptable when storage is unavailable.
    }
  }

  private clearStoredSession(roomCode: string) {
    try {
      window.localStorage.removeItem(this.storageKey(roomCode));
    } catch {
      // Storage may be disabled.
    }
  }

  private send(channel: TransportChannel, message: ClientMessage) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const envelope = makeEnvelope(channel, this.sequence, message);
    this.sequence += 1;
    this.socket.send(JSON.stringify(envelope));
  }
}

export function shouldUseOnlineMode(location: Location) {
  const params = new URLSearchParams(location.search);
  return (
    params.has("online") ||
    params.has("room") ||
    shouldUseOnlineBot(location) ||
    shouldUseMatchmaking(location) ||
    shouldUseRankedMatchmaking(location) ||
    shouldUseRankedLeaderboard(location)
  );
}

export function shouldUseOnlineBot(location: Location) {
  const params = new URLSearchParams(location.search);
  const value = params.get("bot");
  return params.has("bot") && value !== "0" && value !== "false";
}

export function shouldUseP2PDirectMode(location: Location) {
  const params = new URLSearchParams(location.search);
  const value = params.get("p2p");
  return params.has("p2p") && value !== "0" && value !== "false";
}

export function shouldUseMatchmaking(location: Location) {
  const params = new URLSearchParams(location.search);
  const value = params.get("match");
  return params.has("match") && value !== "0" && value !== "false";
}

export function shouldUseRankedMatchmaking(location: Location) {
  const params = new URLSearchParams(location.search);
  const value = params.get("ranked");
  return params.has("ranked") && value !== "0" && value !== "false";
}

export function shouldUseRankedLeaderboard(location: Location) {
  const params = new URLSearchParams(location.search);
  const value = params.get("ladder");
  return params.has("ladder") && value !== "0" && value !== "false";
}

function formatClockTime(timestamp: number) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }).toUpperCase();
}

export function getRoomCodeFromLocation(location: Location) {
  const roomCode = new URLSearchParams(location.search).get("room")?.trim().toUpperCase();
  return roomCode || undefined;
}

export function getMultiplayerUrl(location: Location) {
  const params = new URLSearchParams(location.search);
  const explicit = params.get("ws");
  if (explicit) return explicit;

  const configured = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_MULTIPLAYER_URL;
  if (configured) return configured;

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const host = /^517\d$/.test(location.port) ? `${location.hostname}:8787` : location.host;
  return `${protocol}//${host}/multiplayer`;
}
