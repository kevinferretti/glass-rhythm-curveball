import { GameSimulation } from "../game/GameSimulation";
import type { GameModel, PaddleState, PlayerIndex, PlayerInput, SimulationEvent } from "../game/state";
import { cloneVec3, lengthVec3, type Vec2, type Vec3 } from "../game/vector";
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

const fixedDt = 1 / networkTickRate;
const inputSendIntervalTicks = 2;
const maxHistoryTicks = networkTickRate * 6;
const localPredictionSnapshotHoldTicks = Math.round(networkTickRate * 0.75);
const predictedEventDedupeWindowTicks = Math.round(networkTickRate * 0.35);
const correctionBlendSeconds = 0.12;
const hardCorrectionDistance = 5.5;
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
};

function cloneInput(input: PlayerInput): PlayerInput {
  return {
    targetX: input.targetX,
    targetY: input.targetY,
    pointerActive: input.pointerActive,
    actionPressed: Boolean(input.actionPressed),
    maxSpeed: input.maxSpeed,
  };
}

function fallbackInput(input: PlayerInput): PlayerInput {
  return {
    ...cloneInput(input),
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
  private pingId = 1;
  private readonly queuedEvents: SimulationEvent[] = [];
  private readonly localInputHistory = new Map<number, PlayerInput>();
  private readonly predictedEventsByTick = new Map<number, SimulationEvent[]>();
  private readonly remotePaddleSamples: RemotePaddleSample[] = [];
  private readonly ballVisualOffset: Vec3 = { x: 0, y: 0, z: 0 };
  private status = "CONNECTING";
  private assignedPlayer: PlayerIndex = 0;
  private connected = false;
  private ready = false;
  private roomCode = "";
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

  constructor(
    private readonly simulation: GameSimulation,
    private readonly options: OnlineGameClientOptions,
  ) {}

  get localPlayer() {
    return this.assignedPlayer;
  }

  get opponentLabel() {
    return "OPP";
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

  connect() {
    if (this.socket) return;
    this.socket = new WebSocket(this.options.url);
    this.socket.addEventListener("open", () => {
      this.connected = true;
      this.status = this.options.roomCode ? "JOINING ROOM" : "CREATING ROOM";
      if (this.options.roomCode) {
        this.send("reliable", { type: "joinRoom", roomCode: this.options.roomCode });
      } else {
        this.send("reliable", { type: "createRoom" });
      }
      this.startPing();
    });
    this.socket.addEventListener("message", (event) => {
      this.handleRawMessage(String(event.data));
    });
    this.socket.addEventListener("close", () => {
      this.connected = false;
      this.ready = false;
      this.status = "DISCONNECTED";
      this.stopPing();
    });
    this.socket.addEventListener("error", () => {
      this.status = "CONNECTION ERROR";
    });
  }

  updateFixed(dt: number, input: PlayerInput) {
    this.lastLocalInput = cloneInput(input);
    this.sendInput(this.predictedTick, input);
    if (!this.ready) return [];

    const tick = this.predictedTick;
    this.rememberLocalInput(tick, input);
    const predictedEvents = this.simulation.updateFixed(dt, this.makeInputPair(tick, input), tick);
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
    const amount = 1 - Math.exp(-dt / correctionBlendSeconds);
    this.ballVisualOffset.x += (0 - this.ballVisualOffset.x) * amount;
    this.ballVisualOffset.y += (0 - this.ballVisualOffset.y) * amount;
    this.ballVisualOffset.z += (0 - this.ballVisualOffset.z) * amount;

    if (lengthVec3(this.ballVisualOffset) < 0.001) {
      this.ballVisualOffset.x = 0;
      this.ballVisualOffset.y = 0;
      this.ballVisualOffset.z = 0;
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
      if (envelope.sequence <= this.lastUnreliableSequence) return;
      this.lastUnreliableSequence = envelope.sequence;
    }

    this.handleMessage(envelope.message);
  }

  private handleMessage(message: ServerMessage) {
    if (message.type === "hello") {
      this.syncClockFromServerTime(message.serverTime);
      return;
    }

    if (message.type === "roomCreated" || message.type === "roomJoined") {
      this.roomCode = message.roomCode;
      this.assignedPlayer = message.playerIndex;
      this.ready = false;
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
      if (message.tick < this.lastSnapshotTick) return;
      this.lastSnapshotTick = message.tick;
      this.seedRemotePaddleFromModel(message.model, message.tick, message.serverTime);
      if (this.shouldHoldSnapshotForLocalPrediction(message.tick)) return;
      if (this.ready) {
        this.reconcileToAuthoritativeModel(message.model, message.tick, message.serverTime, true);
      } else {
        this.initializeFromAuthoritativeModel(message.model, message.tick);
      }
      return;
    }

    if (message.type === "events") {
      if (message.tick < this.lastEventTick) return;
      this.lastEventTick = message.tick;
      this.pendingLocalPredictionTick = undefined;
      this.seedRemotePaddleFromModel(message.model, message.tick, message.serverTime);
      const predicted = this.predictedEventsNear(message.tick);
      const serverOnlyEvents = message.events.filter((event) => !eventLooksPredicted(predicted, event));
      this.reconcileToAuthoritativeModel(message.model, message.tick, message.serverTime, this.shouldBlendEventCorrection(message.events));
      this.queuedEvents.push(...serverOnlyEvents);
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
      this.ready = false;
      this.status = message.message.toUpperCase();
    }
  }

  private initializeFromAuthoritativeModel(model: GameModel, tick: number) {
    this.simulation.applyModelSnapshot(model);
    this.predictedTick = tick;
    this.ballVisualOffset.x = 0;
    this.ballVisualOffset.y = 0;
    this.ballVisualOffset.z = 0;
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
    const delayMs = clamp(96 + this.rttJitterMs * 1.5 + this.paddleJitterMs * 2 + this.rttMs * 0.12, 80, 180);
    return Math.round((delayMs / 1000) * networkTickRate);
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
    const correction = {
      x: before.x - after.x,
      y: before.y - after.y,
      z: before.z - after.z,
    };
    const distance = lengthVec3(correction);

    if (!blendCorrection || this.simulation.state.serving || this.simulation.state.winner || distance > hardCorrectionDistance) {
      this.ballVisualOffset.x = 0;
      this.ballVisualOffset.y = 0;
      this.ballVisualOffset.z = 0;
      return;
    }

    if (distance < 0.01) return;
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

  private send(channel: TransportChannel, message: ClientMessage) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const envelope = makeEnvelope(channel, this.sequence, message);
    this.sequence += 1;
    this.socket.send(JSON.stringify(envelope));
  }
}

export function shouldUseOnlineMode(location: Location) {
  const params = new URLSearchParams(location.search);
  return params.has("online") || params.has("room");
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
