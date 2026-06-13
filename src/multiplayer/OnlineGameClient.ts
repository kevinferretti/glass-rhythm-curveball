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
import { opponentInterpolationDelayTicks } from "./interpolation";
import {
  makeEnvelope,
  networkTickRate,
  paddleSampleRate,
  protocolVersion,
  type ClientMessage,
  type NetworkPaddleSample,
  type ServerEnvelope,
  type ServerMessage,
  type TransportChannel,
} from "./protocol";

type OnlineGameClientOptions = {
  url: string;
  roomCode?: string;
  botOpponent?: boolean;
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
  maxSpeed: multiplayer.onlinePracticePaddle.maxSpeed,
  maxAcceleration: multiplayer.onlinePracticePaddle.maxAcceleration,
};

function cloneInput(input: PlayerInput): PlayerInput {
  return {
    targetX: input.targetX,
    targetY: input.targetY,
    pointerActive: input.pointerActive,
    actionPressed: Boolean(input.actionPressed),
    maxSpeed: input.maxSpeed,
    maxAcceleration: input.maxAcceleration,
  };
}

function fallbackInput(input: PlayerInput): PlayerInput {
  return {
    ...cloneInput(input),
    actionPressed: false,
  };
}

function withOnlinePaddleLimit(input: PlayerInput): PlayerInput {
  return {
    ...cloneInput(input),
    maxSpeed: multiplayer.onlinePracticePaddle.maxSpeed,
    maxAcceleration: multiplayer.onlinePracticePaddle.maxAcceleration,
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

function eventLooksPredicted(predictedEvents: readonly SimulationEvent[], event: SimulationEvent) {
  return predictedEvents.some((predicted) => eventsMatch(predicted, event));
}

function eventsMatch(left: SimulationEvent, right: SimulationEvent) {
  if (left.type !== right.type) return false;

  if (left.type === "pulse" && right.type === "pulse") {
    return left.color === right.color && Math.abs(left.z - right.z) < 0.35;
  }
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
  private sequence = 0;
  private lastUnreliableSequence = -1;
  private lastSnapshotTick = -1;
  private lastEventTick = -1;
  private pingTimer?: number;
  private reconnectTimer?: number;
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
  private playingBot = false;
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
  private paddleJitterMs = 0;
  private previousRttMs?: number;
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

  updateFixed(dt: number, input: PlayerInput) {
    const onlineInput = withOnlinePaddleLimit(input);
    this.lastLocalInput = cloneInput(onlineInput);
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

    this.handleMessage(envelope.message);
  }

  private handleMessage(message: ServerMessage) {
    if (message.type === "hello") {
      this.syncClockFromServerTime(message.serverTime);
      return;
    }

    if (message.type === "roomCreated" || message.type === "roomJoined" || message.type === "roomResumed") {
      this.roomCode = message.roomCode;
      this.assignedPlayer = message.playerIndex;
      this.playingBot = this.remotePlayerIsBot(message.players, message.playerIndex);
      this.reconnectToken = message.reconnectToken;
      this.attemptedResume = false;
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
      this.ready = true;
      this.syncClockFromServerTime(message.serverTime);
      this.localInputHistory.clear();
      this.predictedEventsByTick.clear();
      this.reconcileToAuthoritativeModel(message.model, message.tick, message.serverTime, false);
      this.seedRemotePaddleFromModel(message.model, message.tick, message.serverTime);
      this.status = "";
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
      this.status = "OPPONENT RECONNECTING";
      return;
    }

    if (message.type === "playerLeft") {
      this.ready = false;
      this.status = "OPPONENT LEFT";
      return;
    }

    if (message.type === "pong") {
      this.recordPong(message.clientTime, message.serverTime);
      return;
    }

    if (message.type === "error") {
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
    this.localInputHistory.set(tick, cloneInput(input));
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
  return params.has("online") || params.has("room") || shouldUseOnlineBot(location);
}

export function shouldUseOnlineBot(location: Location) {
  const params = new URLSearchParams(location.search);
  const value = params.get("bot");
  return params.has("bot") && value !== "0" && value !== "false";
}

export function getRoomCodeFromLocation(location: Location) {
  const roomCode = new URLSearchParams(location.search).get("room")?.trim().toUpperCase();
  return roomCode || undefined;
}

export function getMultiplayerUrl(location: Location) {
  const params = new URLSearchParams(location.search);
  const explicit = params.get("ws");
  if (explicit) return explicit;

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const host = /^517\d$/.test(location.port) ? `${location.hostname}:8787` : location.host;
  return `${protocol}//${host}/multiplayer`;
}
