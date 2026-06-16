import { createServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import { randomBytes } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { WebSocket, WebSocketServer, type RawData } from "ws";

import { arena, multiplayer } from "../src/config";
import { GameSimulation } from "../src/game/GameSimulation";
import { type PlayerIndex, type PlayerInput, type SimulationEvent } from "../src/game/state";
import { lengthVec2 } from "../src/game/vector";
import {
  consumeQueuedPlayerInput,
  createQueuedPlayerInput,
  queuePlayerInput,
  type QueuedPlayerInput,
} from "../src/multiplayer/inputSanitization";
import {
  makeEnvelope,
  networkTickRate,
  paddleSampleRate,
  protocolVersion,
  snapshotRate,
  type ClientEnvelope,
  type ClientMessage,
  type P2PSignal,
  type RoomPlayer,
  type ServerMessage,
  type TransportChannel,
} from "../src/multiplayer/protocol";
import { serializeModel, serializePaddle } from "../src/multiplayer/serialization";
import { RankedProfileStore } from "./RankedProfiles";

type ServerOptions = {
  host?: string;
  port?: number;
};

type RoomServerOptions = {
  allowedOrigins?: string[];
  maxMessageBytes?: number;
  clientMessageLimit?: number;
  clientMessageWindowMs?: number;
  roomAttemptLimit?: number;
  roomAttemptWindowMs?: number;
  signalingLimit?: number;
  signalingWindowMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  idleClientTimeoutMs?: number;
  waitingRoomTimeoutMs?: number;
  finishedRoomTimeoutMs?: number;
  maxRoomLifetimeMs?: number;
  actionPressMinIntervalTicks?: number;
  replayCaptureTicks?: number;
  matchResultsPath?: string;
  suspiciousReplayDir?: string;
  rankedProfilesPath?: string;
};

type ResolvedRoomServerOptions = Required<RoomServerOptions>;

type RateBucket = {
  startedAt: number;
  count: number;
};

type ClientConnection = {
  id: string;
  ws: WebSocket;
  sessionId: string;
  rankedProfileToken?: string;
  sequence: number;
  lastReliableSequence: number;
  lastUnreliableSequence: number;
  connectedAt: number;
  lastMessageAt: number;
  lastPongAt: number;
  remoteAddress: string;
  messageRate: RateBucket;
  signalingRate: RateBucket;
  room?: Room;
  playerIndex?: PlayerIndex;
};

type PlayerSlot = {
  connection?: ClientConnection;
  reconnectToken?: string;
  rankedProfileToken?: string;
  disconnectedAt?: number;
  cleanupTimer?: NodeJS.Timeout;
  forfeitOnGraceExpiry?: boolean;
  bot?: boolean;
};

type RoomMode = "casual" | "ranked" | "bot";

type Room = {
  code: string;
  matchId: string;
  mode: RoomMode;
  simulation: GameSimulation;
  tick: number;
  players: [PlayerSlot, PlayerSlot];
  inputs: [QueuedPlayerInput, QueuedPlayerInput];
  p2pDirectReady: [boolean, boolean];
  p2pDirectActive: boolean;
  rematchRequested: [boolean, boolean];
  createdAt: number;
  lastActivityAt: number;
  finishedAt?: number;
  audit: MatchAudit;
  replayFrames: ReplayFrame[];
  rankedResultRecordedForMatchId?: string;
  interval?: NodeJS.Timeout;
};

type MatchAudit = {
  maxPaddleSpeed: [number, number];
  maxPaddleAcceleration: [number, number];
  impossibleInputCount: [number, number];
  actionPressCount: [number, number];
  actionSpamCount: [number, number];
  staleInputCount: [number, number];
  suspiciousPacketCount: number;
  lastActionTick: [number | undefined, number | undefined];
  previousVelocity: [{ x: number; y: number }, { x: number; y: number }];
  replayPersisted: boolean;
};

type ReplayFrame = {
  tick: number;
  inputs: [PlayerInput, PlayerInput];
  events: SimulationEvent[];
};

type ServerMetrics = {
  reconnects: number;
  roomErrors: number;
  p2pSignals: number;
  rateLimitDrops: number;
  reportedRttTotalMs: number;
  reportedRttSamples: number;
  shutdownNotices: number;
};

const roomCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const fixedDt = 1 / networkTickRate;
const paddleSampleIntervalTicks = Math.max(1, Math.round(networkTickRate / paddleSampleRate));
const snapshotIntervalTicks = Math.max(1, Math.round(networkTickRate / snapshotRate));
const maxSessionDescriptionLength = 64 * 1024;
const maxIceCandidateLength = 4096;
const maxSignalFieldLength = 256;
const defaultServerOptions: ResolvedRoomServerOptions = {
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  maxMessageBytes: Number(process.env.MAX_MESSAGE_BYTES ?? 96 * 1024),
  clientMessageLimit: Number(process.env.CLIENT_MESSAGE_LIMIT ?? 240),
  clientMessageWindowMs: Number(process.env.CLIENT_MESSAGE_WINDOW_MS ?? 1_000),
  roomAttemptLimit: Number(process.env.ROOM_ATTEMPT_LIMIT ?? 20),
  roomAttemptWindowMs: Number(process.env.ROOM_ATTEMPT_WINDOW_MS ?? 60_000),
  signalingLimit: Number(process.env.SIGNALING_MESSAGE_LIMIT ?? 120),
  signalingWindowMs: Number(process.env.SIGNALING_MESSAGE_WINDOW_MS ?? 10_000),
  heartbeatIntervalMs: Number(process.env.HEARTBEAT_INTERVAL_MS ?? 10_000),
  heartbeatTimeoutMs: Number(process.env.HEARTBEAT_TIMEOUT_MS ?? 30_000),
  idleClientTimeoutMs: Number(process.env.IDLE_CLIENT_TIMEOUT_MS ?? 60_000),
  waitingRoomTimeoutMs: Number(process.env.WAITING_ROOM_TIMEOUT_MS ?? 5 * 60_000),
  finishedRoomTimeoutMs: Number(process.env.FINISHED_ROOM_TIMEOUT_MS ?? 2 * 60_000),
  maxRoomLifetimeMs: Number(process.env.MAX_ROOM_LIFETIME_MS ?? 2 * 60 * 60_000),
  actionPressMinIntervalTicks: Number(process.env.ACTION_PRESS_MIN_INTERVAL_TICKS ?? Math.round(networkTickRate * 0.2)),
  replayCaptureTicks: Number(process.env.REPLAY_CAPTURE_TICKS ?? networkTickRate * 45),
  matchResultsPath: process.env.MATCH_RESULTS_PATH ?? "artifacts/match-results.jsonl",
  suspiciousReplayDir: process.env.SUSPICIOUS_REPLAY_DIR ?? "artifacts/suspicious-replays",
  rankedProfilesPath: process.env.RANKED_PROFILES_PATH ?? "artifacts/ranked-profiles.json",
};

function roomPlayers(room: Room): RoomPlayer[] {
  return room.players.map((slot, index) => ({
    index: index as PlayerIndex,
    connected: Boolean(slot.connection || slot.bot),
    kind: slot.bot ? "bot" : "human",
  }));
}

function sanitizeString(value: unknown, maxLength: number) {
  if (typeof value !== "string") return undefined;
  if (value.length === 0 || value.length > maxLength) return undefined;
  return value;
}

function sanitizeOptionalString(value: unknown, maxLength: number) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return sanitizeString(value, maxLength);
}

function sanitizeRankedProfileToken(value: unknown) {
  if (typeof value !== "string") return undefined;
  if (!value.startsWith("ranked_token_") || value.length > 128) return undefined;
  return value;
}

function sanitizeOptionalNonNegativeInteger(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return undefined;
  return value;
}

function sanitizeP2PSignal(signal: P2PSignal | undefined): P2PSignal | undefined {
  if (!signal || typeof signal !== "object") return undefined;

  if (signal.kind === "offer" || signal.kind === "answer") {
    const sdp = sanitizeString(signal.sdp, maxSessionDescriptionLength);
    return sdp ? { kind: signal.kind, sdp } : undefined;
  }

  if (signal.kind === "iceCandidate") {
    const candidate = sanitizeString(signal.candidate, maxIceCandidateLength);
    const sdpMid = sanitizeOptionalString(signal.sdpMid, maxSignalFieldLength);
    const usernameFragment = sanitizeOptionalString(signal.usernameFragment, maxSignalFieldLength);
    const sdpMLineIndex = sanitizeOptionalNonNegativeInteger(signal.sdpMLineIndex);
    if (
      !candidate ||
      (signal.sdpMid !== undefined && sdpMid === undefined) ||
      (signal.usernameFragment !== undefined && usernameFragment === undefined) ||
      (signal.sdpMLineIndex !== undefined && sdpMLineIndex === undefined)
    ) {
      return undefined;
    }
    return {
      kind: "iceCandidate",
      candidate,
      sdpMid,
      sdpMLineIndex,
      usernameFragment,
    };
  }

  if (signal.kind === "peerReady") {
    return typeof signal.ready === "boolean" ? { kind: "peerReady", ready: signal.ready } : undefined;
  }

  return undefined;
}

function createReconnectToken() {
  return randomBytes(24).toString("base64url");
}

function createSessionId() {
  return `anon_${randomBytes(12).toString("base64url")}`;
}

function createMatchId() {
  return `match_${randomBytes(12).toString("base64url")}`;
}

function createMatchAudit(): MatchAudit {
  return {
    maxPaddleSpeed: [0, 0],
    maxPaddleAcceleration: [0, 0],
    impossibleInputCount: [0, 0],
    actionPressCount: [0, 0],
    actionSpamCount: [0, 0],
    staleInputCount: [0, 0],
    suspiciousPacketCount: 0,
    lastActionTick: [undefined, undefined],
    previousVelocity: [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ],
    replayPersisted: false,
  };
}

function clearSlotCleanup(slot: PlayerSlot) {
  if (!slot.cleanupTimer) return;
  clearTimeout(slot.cleanupTimer);
  slot.cleanupTimer = undefined;
}

function slotIsClaimed(slot: PlayerSlot) {
  return Boolean(slot.connection || slot.reconnectToken || slot.bot);
}

function roomHasClaimedHuman(room: Room) {
  return room.players.some((slot) => !slot.bot && Boolean(slot.connection || slot.reconnectToken));
}

function roomHasTwoClaimedHumans(room: Room) {
  return room.players.every((slot) => !slot.bot && Boolean(slot.connection || slot.reconnectToken));
}

function resolveServerOptions(options: RoomServerOptions): ResolvedRoomServerOptions {
  return {
    ...defaultServerOptions,
    ...options,
    allowedOrigins: options.allowedOrigins ?? defaultServerOptions.allowedOrigins,
  };
}

function createRateBucket(now = Date.now()): RateBucket {
  return { startedAt: now, count: 0 };
}

function allowRate(bucket: RateBucket, limit: number, windowMs: number, now = Date.now()) {
  if (now - bucket.startedAt >= windowMs) {
    bucket.startedAt = now;
    bucket.count = 0;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

function rawMessageSize(raw: RawData) {
  if (typeof raw === "string") return Buffer.byteLength(raw);
  if (Array.isArray(raw)) return raw.reduce((total, item) => total + item.byteLength, 0);
  return raw.byteLength;
}

function safeNumber(value: number) {
  return Number.isFinite(value) ? value : 0;
}

export class CurveballRoomServer {
  private readonly httpServer: HttpServer;
  private readonly wsServer: WebSocketServer;
  private readonly options: ResolvedRoomServerOptions;
  private readonly clients = new Set<ClientConnection>();
  private readonly rooms = new Map<string, Room>();
  private readonly matchmakingQueue: ClientConnection[] = [];
  private readonly rankedQueue: ClientConnection[] = [];
  private readonly roomAttemptRates = new Map<string, RateBucket>();
  private readonly rankedProfiles: RankedProfileStore;
  private readonly metrics: ServerMetrics = {
    reconnects: 0,
    roomErrors: 0,
    p2pSignals: 0,
    rateLimitDrops: 0,
    reportedRttTotalMs: 0,
    reportedRttSamples: 0,
    shutdownNotices: 0,
  };
  private readonly maintenanceInterval: NodeJS.Timeout;
  private nextClientId = 1;
  private closing = false;

  constructor(options: RoomServerOptions = {}) {
    this.options = resolveServerOptions(options);
    this.rankedProfiles = new RankedProfileStore(this.options.rankedProfilesPath);
    this.httpServer = createServer((request, response) => {
      if (request.url === "/healthz") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(this.healthSnapshot()));
        return;
      }

      response.writeHead(404, { "content-type": "text/plain" });
      response.end("Not found");
    });

    this.wsServer = new WebSocketServer({ server: this.httpServer, path: "/multiplayer", maxPayload: this.options.maxMessageBytes });
    this.wsServer.on("connection", (ws, request) => {
      request.socket.setNoDelay(true);
      this.acceptConnection(ws, request);
    });
    this.maintenanceInterval = setInterval(() => {
      this.maintainConnectionsAndRooms();
    }, Math.max(this.options.heartbeatIntervalMs, 1_000));
  }

  listen(options: ServerOptions = {}) {
    const host = options.host ?? process.env.HOST ?? "0.0.0.0";
    const port = options.port ?? Number(process.env.PORT ?? 8787);
    return new Promise<{ host: string; port: number }>((resolve) => {
      this.httpServer.listen(port, host, () => {
        const address = this.httpServer.address();
        const actualPort = typeof address === "object" && address ? address.port : port;
        resolve({ host, port: actualPort });
      });
    });
  }

  close() {
    this.closing = true;
    clearInterval(this.maintenanceInterval);
    for (const client of this.clients) {
      this.send(client, "reliable", { type: "serverShutdown", message: "Server is shutting down." });
      this.metrics.shutdownNotices += 1;
    }
    for (const room of this.rooms.values()) {
      this.stopRoom(room);
      for (const slot of room.players) {
        clearSlotCleanup(slot);
      }
    }

    for (const client of this.clients) {
      client.ws.close(1001, "server_shutdown");
    }

    return new Promise<void>((resolve, reject) => {
      this.wsServer.close((wsError) => {
        if (wsError) {
          reject(wsError);
          return;
        }
        this.httpServer.close((httpError) => {
          if (httpError) {
            reject(httpError);
            return;
          }
          resolve();
        });
      });
    });
  }

  private acceptConnection(ws: WebSocket, request: IncomingMessage) {
    if (!this.originIsAllowed(request.headers.origin)) {
      this.log("ws_origin_rejected", { origin: request.headers.origin ?? "", remoteAddress: request.socket.remoteAddress ?? "" });
      ws.close(1008, "origin_not_allowed");
      return;
    }

    const now = Date.now();
    const client: ClientConnection = {
      id: `${this.nextClientId}`,
      ws,
      sessionId: createSessionId(),
      sequence: 0,
      lastReliableSequence: -1,
      lastUnreliableSequence: -1,
      connectedAt: now,
      lastMessageAt: now,
      lastPongAt: now,
      remoteAddress: request.socket.remoteAddress ?? "unknown",
      messageRate: createRateBucket(now),
      signalingRate: createRateBucket(now),
    };
    this.nextClientId += 1;
    this.clients.add(client);
    this.log("client_connected", { clientId: client.id, remoteAddress: client.remoteAddress });

    this.send(client, "reliable", {
      type: "hello",
      serverTime: Date.now(),
      tickRate: networkTickRate,
      paddleSampleRate,
      snapshotRate,
      sessionId: client.sessionId,
    });

    ws.on("message", (raw) => {
      this.handleRawMessage(client, raw);
    });
    ws.on("pong", () => {
      client.lastPongAt = Date.now();
    });
    ws.on("close", (_code, reason) => {
      this.clients.delete(client);
      this.removeClient(client, reason.toString() === "leave");
      this.log("client_closed", { clientId: client.id, reason: reason.toString() });
    });
    ws.on("error", () => {
      this.clients.delete(client);
      this.removeClient(client);
    });
  }

  private handleRawMessage(client: ClientConnection, raw: RawData) {
    client.lastMessageAt = Date.now();
    if (rawMessageSize(raw) > this.options.maxMessageBytes) {
      this.metrics.roomErrors += 1;
      this.log("message_rejected", { clientId: client.id, reason: "message_too_large", bytes: rawMessageSize(raw) });
      this.sendError(client, "message_too_large", "Message exceeded the server size limit.");
      client.ws.close(1009, "message_too_large");
      return;
    }

    let envelope: ClientEnvelope;
    try {
      envelope = JSON.parse(raw.toString()) as ClientEnvelope;
    } catch {
      this.metrics.roomErrors += 1;
      this.log("message_rejected", { clientId: client.id, reason: "bad_json" });
      this.sendError(client, "bad_json", "Message was not valid JSON.");
      return;
    }

    if (envelope.protocolVersion !== protocolVersion || !envelope.message) {
      this.metrics.roomErrors += 1;
      this.log("message_rejected", { clientId: client.id, reason: "bad_protocol" });
      this.sendError(client, "bad_protocol", "Protocol version did not match.");
      return;
    }

    const activeSequencedInput =
      envelope.channel === "unreliableSequenced" && envelope.message.type === "input" && client.room && client.playerIndex !== undefined;
    if (!activeSequencedInput && !this.allowClientMessage(client)) return;

    if (envelope.channel === "unreliableSequenced") {
      if (envelope.sequence <= client.lastUnreliableSequence) {
        if (envelope.message.type === "input" && client.room && client.playerIndex !== undefined) {
          client.room.audit.staleInputCount[client.playerIndex] += 1;
          client.room.audit.suspiciousPacketCount += 1;
        }
        return;
      }
      client.lastUnreliableSequence = envelope.sequence;
    } else {
      if (envelope.sequence <= client.lastReliableSequence) return;
      client.lastReliableSequence = envelope.sequence;
    }

    this.handleMessage(client, envelope.message);
  }

  private handleMessage(client: ClientConnection, message: ClientMessage) {
    if (message.type === "createRoom") {
      if (!this.allowRoomAttempt(client, "createRoom")) return;
      this.removeFromQueues(client);
      this.createRoom(client);
    } else if (message.type === "createBotRoom") {
      if (!this.allowRoomAttempt(client, "createBotRoom")) return;
      this.removeFromQueues(client);
      this.createBotRoom(client);
    } else if (message.type === "joinMatchmaking") {
      if (!this.allowRoomAttempt(client, "joinMatchmaking")) return;
      this.joinMatchmaking(client);
    } else if (message.type === "joinRanked") {
      if (!this.allowRoomAttempt(client, "joinRanked")) return;
      void this.joinRanked(client, message.profileToken).catch((error) => {
        this.metrics.roomErrors += 1;
        this.log("ranked_join_failed", { clientId: client.id, error: error instanceof Error ? error.message : String(error) });
        this.sendError(client, "ranked_unavailable", "Ranked matchmaking is temporarily unavailable.");
      });
    } else if (message.type === "requestRankedLeaderboard") {
      void this.sendRankedLeaderboard(client, message.limit, message.profileToken).catch((error) => {
        this.metrics.roomErrors += 1;
        this.log("ranked_leaderboard_failed", { clientId: client.id, error: error instanceof Error ? error.message : String(error) });
        this.sendError(client, "ranked_unavailable", "Ranked ladder is temporarily unavailable.");
      });
    } else if (message.type === "joinRoom") {
      if (!this.allowRoomAttempt(client, "joinRoom")) return;
      this.removeFromQueues(client);
      this.joinRoom(client, message.roomCode);
    } else if (message.type === "resumeRoom") {
      if (!this.allowRoomAttempt(client, "resumeRoom")) return;
      this.removeFromQueues(client);
      this.resumeRoom(client, message.roomCode, message.playerIndex, message.reconnectToken);
    } else if (message.type === "leaveRoom") {
      this.leaveRoom(client);
    } else if (message.type === "requestRematch") {
      this.requestRematch(client);
    } else if (message.type === "p2pSignal") {
      this.relayP2PSignal(client, message.signal);
    } else if (message.type === "p2pDirectReady") {
      this.updateP2PDirectReady(client, message.ready);
    } else if (message.type === "input") {
      this.updateInput(client, message.input);
    } else if (message.type === "ping") {
      if (typeof message.rttMs === "number" && Number.isFinite(message.rttMs) && message.rttMs >= 0) {
        this.metrics.reportedRttTotalMs += message.rttMs;
        this.metrics.reportedRttSamples += 1;
      }
      this.send(client, "reliable", {
        type: "pong",
        id: message.id,
        clientTime: message.clientTime,
        serverTime: Date.now(),
      });
    }
  }

  private allowClientMessage(client: ClientConnection) {
    if (allowRate(client.messageRate, this.options.clientMessageLimit, this.options.clientMessageWindowMs)) return true;
    this.metrics.rateLimitDrops += 1;
    this.log("rate_limit_drop", { clientId: client.id, bucket: "client_messages" });
    this.sendError(client, "rate_limited", "Too many messages were sent too quickly.");
    return false;
  }

  private allowRoomAttempt(client: ClientConnection, action: string) {
    const bucket = this.roomAttemptRates.get(client.remoteAddress) ?? createRateBucket();
    this.roomAttemptRates.set(client.remoteAddress, bucket);
    if (allowRate(bucket, this.options.roomAttemptLimit, this.options.roomAttemptWindowMs)) return true;
    this.metrics.rateLimitDrops += 1;
    this.log("rate_limit_drop", { clientId: client.id, remoteAddress: client.remoteAddress, bucket: "room_attempts", action });
    this.sendError(client, "rate_limited", "Too many room attempts were sent too quickly.");
    return false;
  }

  private allowSignalingMessage(client: ClientConnection) {
    if (allowRate(client.signalingRate, this.options.signalingLimit, this.options.signalingWindowMs)) return true;
    this.metrics.rateLimitDrops += 1;
    this.log("rate_limit_drop", { clientId: client.id, bucket: "p2p_signaling" });
    this.sendError(client, "rate_limited", "Too many P2P signaling messages were sent too quickly.");
    return false;
  }

  private relayP2PSignal(client: ClientConnection, signal: P2PSignal | undefined) {
    if (!this.allowSignalingMessage(client)) return;
    if (!client.room || client.playerIndex === undefined) {
      this.sendError(client, "not_in_room", "Client must be in a room before sending P2P signaling.");
      return;
    }
    if (client.room.mode === "ranked") {
      this.sendError(client, "p2p_unavailable", "Ranked matches stay server-authoritative and do not support P2P signaling.");
      return;
    }

    const normalizedSignal = sanitizeP2PSignal(signal);
    if (!normalizedSignal) {
      this.metrics.roomErrors += 1;
      this.log("p2p_signal_rejected", { clientId: client.id, reason: "bad_signal" });
      this.sendError(client, "bad_signal", "P2P signaling payload was not valid.");
      return;
    }

    const remoteIndex = (client.playerIndex === 0 ? 1 : 0) as PlayerIndex;
    const remoteSlot = client.room.players[remoteIndex];
    if (remoteSlot.bot) {
      this.metrics.roomErrors += 1;
      this.sendError(client, "p2p_unavailable", "P2P signaling is only available between two human peers.");
      return;
    }
    if (!remoteSlot.connection) {
      this.metrics.roomErrors += 1;
      this.sendError(client, "peer_unavailable", "The remote peer is not connected.");
      return;
    }

    this.touchRoom(client.room);
    this.metrics.p2pSignals += 1;
    this.log("p2p_signal_relayed", {
      roomCode: client.room.code,
      fromPlayerIndex: client.playerIndex,
      signalKind: normalizedSignal.kind,
    });
    this.send(remoteSlot.connection, "reliable", {
      type: "p2pSignal",
      roomCode: client.room.code,
      fromPlayerIndex: client.playerIndex,
      signal: normalizedSignal,
    });
  }

  private updateP2PDirectReady(client: ClientConnection, ready: boolean) {
    if (!client.room || client.playerIndex === undefined) {
      this.sendError(client, "not_in_room", "Client must be in a room before confirming P2P direct readiness.");
      return;
    }

    const room = client.room;
    if (room.mode === "ranked") {
      this.sendError(client, "p2p_unavailable", "Ranked matches stay server-authoritative and do not support P2P direct mode.");
      return;
    }
    if (room.players.some((slot) => slot.bot)) {
      this.sendError(client, "p2p_unavailable", "P2P direct mode is only available between two human peers.");
      return;
    }
    if (!this.roomIsReady(room)) {
      this.sendError(client, "peer_unavailable", "Both peers must be connected before P2P direct mode can start.");
      return;
    }

    room.p2pDirectReady[client.playerIndex] = Boolean(ready);
    this.touchRoom(room);
    if (!ready) {
      room.p2pDirectActive = false;
      return;
    }
    if (room.p2pDirectActive || !room.p2pDirectReady[0] || !room.p2pDirectReady[1]) return;

    room.p2pDirectActive = true;
    this.log("p2p_direct_started", { roomCode: room.code });
    this.stopRoom(room);
    this.broadcast(room, "reliable", {
      type: "p2pDirectStarted",
      roomCode: room.code,
      matchId: room.matchId,
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
    });
  }

  private joinMatchmaking(client: ClientConnection) {
    if (client.room) {
      this.sendError(client, "already_in_room", "Client is already in a room.");
      return;
    }

    this.removeFromQueues(client);
    const opponent = this.matchmakingQueue.shift();
    if (!opponent || opponent.ws.readyState !== WebSocket.OPEN || opponent.room) {
      this.matchmakingQueue.push(client);
      this.log("matchmaking_queued", { clientId: client.id, queueSize: this.matchmakingQueue.length });
      this.send(client, "reliable", {
        type: "matchmakingQueued",
        serverTime: Date.now(),
      });
      return;
    }

    this.log("matchmaking_matched", { player0ClientId: opponent.id, player1ClientId: client.id });
    this.createRoom(opponent);
    const matchedRoom = opponent.room as Room | undefined;
    if (!matchedRoom) return;
    this.joinRoom(client, matchedRoom.code);
  }

  private async joinRanked(client: ClientConnection, profileToken: string | undefined) {
    if (client.room) {
      this.sendError(client, "already_in_room", "Client is already in a room.");
      return;
    }

    this.removeFromQueues(client);
    const identity = await this.rankedProfiles.identify(sanitizeRankedProfileToken(profileToken));
    if (client.ws.readyState !== WebSocket.OPEN || client.room) return;
    client.rankedProfileToken = identity.token;
    this.send(client, "reliable", {
      type: "rankedProfile",
      profileToken: identity.token,
      profile: identity.profile,
    });

    let opponent: ClientConnection | undefined;
    while (this.rankedQueue.length > 0 && !opponent) {
      const candidate = this.rankedQueue.shift();
      if (candidate && candidate.ws.readyState === WebSocket.OPEN && !candidate.room && candidate.rankedProfileToken) {
        opponent = candidate;
      }
    }

    if (!opponent) {
      this.rankedQueue.push(client);
      this.log("ranked_queued", { clientId: client.id, profileId: identity.profile.profileId, queueSize: this.rankedQueue.length });
      this.send(client, "reliable", {
        type: "rankedQueued",
        serverTime: Date.now(),
        profile: identity.profile,
      });
      return;
    }

    this.log("ranked_matched", { player0ClientId: opponent.id, player1ClientId: client.id });
    this.createRankedRoom(opponent, client);
  }

  private async sendRankedLeaderboard(client: ClientConnection, limit: number | undefined, profileToken: string | undefined) {
    const entries = await this.rankedProfiles.leaderboard(limit);
    const viewerToken = sanitizeRankedProfileToken(profileToken) ?? client.rankedProfileToken;
    const viewerProfile = viewerToken ? await this.rankedProfiles.snapshot(viewerToken) : undefined;
    if (client.ws.readyState !== WebSocket.OPEN) return;
    this.send(client, "reliable", {
      type: "rankedLeaderboard",
      serverTime: Date.now(),
      entries,
      viewerProfileId: viewerProfile?.profileId,
    });
  }

  private removeFromMatchmaking(client: ClientConnection) {
    const index = this.matchmakingQueue.indexOf(client);
    if (index < 0) return false;
    this.matchmakingQueue.splice(index, 1);
    this.log("matchmaking_cancelled", { clientId: client.id, queueSize: this.matchmakingQueue.length });
    return true;
  }

  private removeFromRankedQueue(client: ClientConnection) {
    const index = this.rankedQueue.indexOf(client);
    if (index < 0) return false;
    this.rankedQueue.splice(index, 1);
    this.log("ranked_cancelled", { clientId: client.id, queueSize: this.rankedQueue.length });
    return true;
  }

  private removeFromQueues(client: ClientConnection) {
    const removedCasual = this.removeFromMatchmaking(client);
    const removedRanked = this.removeFromRankedQueue(client);
    return removedCasual || removedRanked;
  }

  private isInQueue(client: ClientConnection) {
    return this.matchmakingQueue.includes(client) || this.rankedQueue.includes(client);
  }

  private createRoom(client: ClientConnection) {
    if (client.room) {
      this.sendError(client, "already_in_room", "Client is already in a room.");
      return;
    }

    const now = Date.now();
    const room: Room = {
      code: this.createRoomCode(),
      matchId: createMatchId(),
      mode: "casual",
      simulation: new GameSimulation(),
      tick: 0,
      players: [{ connection: client, reconnectToken: createReconnectToken() }, {}],
      inputs: [createQueuedPlayerInput(), createQueuedPlayerInput()],
      p2pDirectReady: [false, false],
      p2pDirectActive: false,
      rematchRequested: [false, false],
      createdAt: now,
      lastActivityAt: now,
      audit: createMatchAudit(),
      replayFrames: [],
    };
    this.rooms.set(room.code, room);
    this.log("room_created", { roomCode: room.code, clientId: client.id, bot: false });

    client.room = room;
    client.playerIndex = 0;
    const initialEvents = room.simulation.resetBall();
    client.sequence = 0;

    this.send(client, "reliable", {
      type: "roomCreated",
      roomCode: room.code,
      matchId: room.matchId,
      playerIndex: 0,
      reconnectToken: room.players[0].reconnectToken ?? "",
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });
    this.send(client, "reliable", {
      type: "events",
      roomCode: room.code,
      tick: room.tick,
      serverTime: Date.now(),
      events: initialEvents,
      model: serializeModel(room.simulation.model),
    });
  }

  private createBotRoom(client: ClientConnection) {
    if (client.room) {
      this.sendError(client, "already_in_room", "Client is already in a room.");
      return;
    }

    const now = Date.now();
    const room: Room = {
      code: this.createRoomCode(),
      matchId: createMatchId(),
      mode: "bot",
      simulation: new GameSimulation(),
      tick: 0,
      players: [{ connection: client, reconnectToken: createReconnectToken() }, { bot: true }],
      inputs: [createQueuedPlayerInput(), createQueuedPlayerInput()],
      p2pDirectReady: [false, false],
      p2pDirectActive: false,
      rematchRequested: [false, false],
      createdAt: now,
      lastActivityAt: now,
      audit: createMatchAudit(),
      replayFrames: [],
    };
    this.rooms.set(room.code, room);
    this.log("room_created", { roomCode: room.code, clientId: client.id, bot: true });

    client.room = room;
    client.playerIndex = 0;
    const initialEvents = room.simulation.resetBall();
    client.sequence = 0;

    this.send(client, "reliable", {
      type: "roomCreated",
      roomCode: room.code,
      matchId: room.matchId,
      playerIndex: 0,
      reconnectToken: room.players[0].reconnectToken ?? "",
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });
    this.send(client, "reliable", {
      type: "events",
      roomCode: room.code,
      tick: room.tick,
      serverTime: Date.now(),
      events: initialEvents,
      model: serializeModel(room.simulation.model),
    });
    this.broadcast(room, "reliable", {
      type: "roomReady",
      roomCode: room.code,
      matchId: room.matchId,
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });
    this.startRoom(room);
  }

  private createRankedRoom(player0: ClientConnection, player1: ClientConnection) {
    if (player0.room || player1.room) {
      this.sendError(player0, "already_in_room", "Client is already in a room.");
      this.sendError(player1, "already_in_room", "Client is already in a room.");
      return;
    }
    if (!player0.rankedProfileToken || !player1.rankedProfileToken) {
      this.sendError(player0, "ranked_identity_required", "Ranked matchmaking requires a server ranked profile.");
      this.sendError(player1, "ranked_identity_required", "Ranked matchmaking requires a server ranked profile.");
      return;
    }

    const now = Date.now();
    const room: Room = {
      code: this.createRoomCode(),
      matchId: createMatchId(),
      mode: "ranked",
      simulation: new GameSimulation(),
      tick: 0,
      players: [
        { connection: player0, reconnectToken: createReconnectToken(), rankedProfileToken: player0.rankedProfileToken },
        { connection: player1, reconnectToken: createReconnectToken(), rankedProfileToken: player1.rankedProfileToken },
      ],
      inputs: [createQueuedPlayerInput(), createQueuedPlayerInput()],
      p2pDirectReady: [false, false],
      p2pDirectActive: false,
      rematchRequested: [false, false],
      createdAt: now,
      lastActivityAt: now,
      audit: createMatchAudit(),
      replayFrames: [],
    };
    this.rooms.set(room.code, room);
    this.log("ranked_room_created", { roomCode: room.code, player0ClientId: player0.id, player1ClientId: player1.id });

    player0.room = room;
    player0.playerIndex = 0;
    player0.sequence = 0;
    player1.room = room;
    player1.playerIndex = 1;
    player1.sequence = 0;
    const initialEvents = room.simulation.resetBall();

    this.send(player0, "reliable", {
      type: "roomCreated",
      roomCode: room.code,
      matchId: room.matchId,
      playerIndex: 0,
      reconnectToken: room.players[0].reconnectToken ?? "",
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });
    this.send(player1, "reliable", {
      type: "roomJoined",
      roomCode: room.code,
      matchId: room.matchId,
      playerIndex: 1,
      reconnectToken: room.players[1].reconnectToken ?? "",
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });
    this.broadcast(room, "reliable", {
      type: "events",
      roomCode: room.code,
      tick: room.tick,
      serverTime: Date.now(),
      events: initialEvents,
      model: serializeModel(room.simulation.model),
    });
    this.broadcast(room, "reliable", {
      type: "roomReady",
      roomCode: room.code,
      matchId: room.matchId,
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });
    this.startRoom(room);
  }

  private joinRoom(client: ClientConnection, requestedCode: string) {
    if (client.room) {
      this.sendError(client, "already_in_room", "Client is already in a room.");
      return;
    }

    const roomCode = requestedCode.trim().toUpperCase();
    const room = this.rooms.get(roomCode);
    if (!room) {
      this.sendError(client, "room_not_found", "Room code was not found.");
      return;
    }
    if (room.mode === "ranked") {
      this.sendError(client, "ranked_room_private", "Ranked rooms can only be joined through ranked matchmaking or resume.");
      return;
    }

    const index = room.players.findIndex((slot) => !slotIsClaimed(slot));
    if (index < 0) {
      this.sendError(client, "room_full", "Room already has two players.");
      return;
    }

    const playerIndex = index as PlayerIndex;
    room.players[playerIndex] = { connection: client, reconnectToken: createReconnectToken() };
    this.touchRoom(room);
    this.log("room_joined", { roomCode: room.code, clientId: client.id, playerIndex });
    client.room = room;
    client.playerIndex = playerIndex;
    client.sequence = 0;

    this.send(client, "reliable", {
      type: "roomJoined",
      roomCode: room.code,
      matchId: room.matchId,
      playerIndex: client.playerIndex,
      reconnectToken: room.players[playerIndex].reconnectToken ?? "",
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });

    if (this.roomIsReady(room)) {
      this.broadcast(room, "reliable", {
        type: "roomReady",
        roomCode: room.code,
        matchId: room.matchId,
        players: roomPlayers(room),
        tick: room.tick,
        serverTime: Date.now(),
        model: serializeModel(room.simulation.model),
      });
      this.startRoom(room);
    }
  }

  private resumeRoom(client: ClientConnection, requestedCode: string, playerIndex: PlayerIndex, reconnectToken: string) {
    if (client.room) {
      this.sendError(client, "already_in_room", "Client is already in a room.");
      return;
    }

    const roomCode = requestedCode.trim().toUpperCase();
    const room = this.rooms.get(roomCode);
    if (!room) {
      this.sendError(client, "room_not_found", "Room code was not found.");
      return;
    }

    const slot = room.players[playerIndex];
    if (!slot?.reconnectToken || slot.reconnectToken !== reconnectToken) {
      this.sendError(client, "resume_denied", "Room resume token was not valid.");
      return;
    }

    if (slot.connection) {
      this.sendError(client, "slot_connected", "Player is already connected.");
      return;
    }

    clearSlotCleanup(slot);
    slot.connection = client;
    slot.disconnectedAt = undefined;
    slot.forfeitOnGraceExpiry = undefined;
    client.room = room;
    client.playerIndex = playerIndex;
    client.rankedProfileToken = slot.rankedProfileToken;
    client.sequence = 0;
    this.metrics.reconnects += 1;
    this.touchRoom(room);
    this.log("room_resumed", { roomCode: room.code, clientId: client.id, playerIndex });

    this.send(client, "reliable", {
      type: "roomResumed",
      roomCode: room.code,
      matchId: room.matchId,
      playerIndex,
      reconnectToken,
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });
    if (slot.rankedProfileToken) {
      void this.rankedProfiles.snapshot(slot.rankedProfileToken).then((profile) => {
        if (!profile) return;
        this.send(client, "reliable", {
          type: "rankedProfile",
          profileToken: slot.rankedProfileToken ?? "",
          profile,
        });
      });
    }

    if (this.roomIsReady(room)) {
      this.broadcast(room, "reliable", {
        type: "roomReady",
        roomCode: room.code,
        matchId: room.matchId,
        players: roomPlayers(room),
        tick: room.tick,
        serverTime: Date.now(),
        model: serializeModel(room.simulation.model),
      });
      this.startRoom(room);
    }
  }

  private leaveRoom(client: ClientConnection) {
    this.removeClient(client, true);
  }

  private requestRematch(client: ClientConnection) {
    if (!client.room || client.playerIndex === undefined) {
      this.sendError(client, "not_in_room", "Client must be in a room before requesting a rematch.");
      return;
    }

    const room = client.room;
    if (!room.simulation.state.winner) {
      this.sendError(client, "match_not_finished", "Rematch is only available after a match ends.");
      return;
    }

    room.rematchRequested[client.playerIndex] = true;
    this.touchRoom(room);
    if (room.players[0].bot) room.rematchRequested[0] = true;
    if (room.players[1].bot) room.rematchRequested[1] = true;

    this.broadcast(room, "reliable", {
      type: "rematchRequested",
      roomCode: room.code,
      playerIndex: client.playerIndex,
      players: roomPlayers(room),
    });

    if (!room.rematchRequested[0] || !room.rematchRequested[1]) return;

    room.rematchRequested = [false, false];
    room.inputs = [createQueuedPlayerInput(), createQueuedPlayerInput()];
    room.matchId = createMatchId();
    room.audit = createMatchAudit();
    room.replayFrames = [];
    room.rankedResultRecordedForMatchId = undefined;
    const events = room.simulation.restartMatch();
    room.finishedAt = undefined;
    this.log("rematch_started", { roomCode: room.code });
    this.broadcast(room, "reliable", {
      type: "rematchStarted",
      roomCode: room.code,
      matchId: room.matchId,
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      events,
      model: serializeModel(room.simulation.model),
    });
    if (this.roomIsReady(room)) {
      this.startRoom(room);
    }
  }

  private updateInput(client: ClientConnection, input: PlayerInput) {
    if (!client.room || client.playerIndex === undefined) return;
    if (client.room.p2pDirectActive) return;
    const room = client.room;
    const playerIndex = client.playerIndex;
    const paddle = playerIndex === 0 ? room.simulation.player : room.simulation.bot;
    const inputForQueue = { ...input };
    if (this.inputTargetIsImpossible(input, paddle)) {
      room.audit.impossibleInputCount[playerIndex] += 1;
      room.audit.suspiciousPacketCount += 1;
    }
    if (input.actionPressed) {
      room.audit.actionPressCount[playerIndex] += 1;
      const previousActionTick = room.audit.lastActionTick[playerIndex];
      if (previousActionTick !== undefined && room.tick - previousActionTick < this.options.actionPressMinIntervalTicks) {
        inputForQueue.actionPressed = false;
        room.audit.actionSpamCount[playerIndex] += 1;
        room.audit.suspiciousPacketCount += 1;
      } else {
        room.audit.lastActionTick[playerIndex] = room.tick;
      }
    }
    const current = client.room.inputs[client.playerIndex];
    client.room.inputs[client.playerIndex] = queuePlayerInput(inputForQueue, current, paddle);
    this.touchRoom(room);
  }

  private inputTargetIsImpossible(input: PlayerInput, paddle: { size: number }) {
    const limitX = arena.width / 2 - paddle.size / 2 - 0.08;
    const limitY = arena.height / 2 - paddle.size / 2 - 0.08;
    return (
      typeof input.targetX !== "number" ||
      typeof input.targetY !== "number" ||
      !Number.isFinite(input.targetX) ||
      !Number.isFinite(input.targetY) ||
      Math.abs(input.targetX) > limitX + 0.001 ||
      Math.abs(input.targetY) > limitY + 0.001
    );
  }

  private recordAuditAfterStep(room: Room, previousVelocity: [{ x: number; y: number }, { x: number; y: number }]) {
    const paddles = [room.simulation.player, room.simulation.bot] as const;
    for (const [index, paddle] of paddles.entries()) {
      const playerIndex = index as PlayerIndex;
      const speed = lengthVec2(paddle.vel);
      const acceleration = Math.hypot(paddle.vel.x - previousVelocity[playerIndex].x, paddle.vel.y - previousVelocity[playerIndex].y) / fixedDt;
      room.audit.maxPaddleSpeed[playerIndex] = Math.max(room.audit.maxPaddleSpeed[playerIndex], speed);
      room.audit.maxPaddleAcceleration[playerIndex] = Math.max(room.audit.maxPaddleAcceleration[playerIndex], acceleration);
      room.audit.previousVelocity[playerIndex] = { x: paddle.vel.x, y: paddle.vel.y };
    }
  }

  private captureReplayFrame(room: Room, inputs: [PlayerInput, PlayerInput], events: SimulationEvent[]) {
    room.replayFrames.push({
      tick: room.tick,
      inputs: [
        { ...inputs[0] },
        { ...inputs[1] },
      ],
      events,
    });
    if (room.replayFrames.length > this.options.replayCaptureTicks) {
      room.replayFrames.splice(0, room.replayFrames.length - this.options.replayCaptureTicks);
    }
  }

  private auditSummary(room: Room) {
    return {
      maxPaddleSpeed: room.audit.maxPaddleSpeed.map((value) => Math.round(value * 1000) / 1000),
      maxPaddleAcceleration: room.audit.maxPaddleAcceleration.map((value) => Math.round(value * 1000) / 1000),
      impossibleInputCount: room.audit.impossibleInputCount,
      actionPressCount: room.audit.actionPressCount,
      actionSpamCount: room.audit.actionSpamCount,
      staleInputCount: room.audit.staleInputCount,
      suspiciousPacketCount: room.audit.suspiciousPacketCount,
    };
  }

  private recordMatchResult(room: Room, events: readonly SimulationEvent[]) {
    const matchEnd = events.find((event) => event.type === "matchEnd");
    if (!matchEnd || matchEnd.type !== "matchEnd") return;
    const reason = matchEnd.reason ?? "score";

    const result = {
      matchId: room.matchId,
      endedAt: new Date().toISOString(),
      mode: room.mode === "ranked" ? "ranked" : room.players.some((slot) => slot.bot) ? "online-bot" : room.p2pDirectActive ? "p2p-direct" : "server-routed",
      reason,
      winner: matchEnd.winner,
      score: {
        player: room.simulation.state.playerScore,
        opponent: room.simulation.state.botScore,
      },
      audit: this.auditSummary(room),
    };
    void this.appendJsonLine(this.options.matchResultsPath, result);
    void this.recordRankedResult(room, matchEnd.winner, reason).catch((error) => {
      this.metrics.roomErrors += 1;
      this.log("ranked_result_failed", { roomCode: room.code, matchId: room.matchId, error: error instanceof Error ? error.message : String(error) });
    });
    if (room.audit.suspiciousPacketCount > 0) {
      void this.persistSuspiciousReplay(room, result);
    }
  }

  private async recordRankedResult(room: Room, winner: PlayerIndex, reason: "score" | "forfeit") {
    if (room.mode !== "ranked") return;
    if (room.rankedResultRecordedForMatchId === room.matchId) return;
    const tokens = room.players.map((slot) => slot.rankedProfileToken);
    if (typeof tokens[0] !== "string" || typeof tokens[1] !== "string") return;
    room.rankedResultRecordedForMatchId = room.matchId;

    const results = await this.rankedProfiles.recordMatch(room.matchId, [tokens[0], tokens[1]], winner, reason);
    if (!results) return;

    for (const index of [0, 1] as const) {
      const connection = room.players[index].connection;
      if (!connection) continue;
      this.send(connection, "reliable", {
        type: "rankedResult",
        roomCode: room.code,
        matchId: room.matchId,
        result: results[index],
      });
    }
  }

  private async appendJsonLine(path: string, value: unknown) {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${JSON.stringify(value)}\n`, "utf8");
  }

  private async persistSuspiciousReplay(room: Room, result: unknown) {
    if (room.audit.replayPersisted) return;
    room.audit.replayPersisted = true;
    await mkdir(this.options.suspiciousReplayDir, { recursive: true });
    await writeFile(
      join(this.options.suspiciousReplayDir, `${room.matchId}.json`),
      JSON.stringify(
        {
          result,
          replayFrames: room.replayFrames,
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  private startRoom(room: Room) {
    if (room.p2pDirectActive) return;
    if (room.interval) return;
    room.interval = setInterval(() => {
      this.stepRoom(room);
    }, 1000 / networkTickRate);
  }

  private stopRoom(room: Room) {
    if (!room.interval) return;
    clearInterval(room.interval);
    room.interval = undefined;
  }

  private roomShouldForfeitOnLeave(room: Room) {
    return !room.p2pDirectActive && !room.simulation.state.winner && roomHasTwoClaimedHumans(room);
  }

  private forfeitMatch(room: Room, forfeitingPlayer: PlayerIndex, reason: "intentional_leave" | "reconnect_grace_expired") {
    if (room.simulation.state.winner) return;

    const winner: PlayerIndex = forfeitingPlayer === 0 ? 1 : 0;
    room.simulation.state.winner = winner === 0 ? "MATCH WON" : "MATCH LOST";
    room.simulation.state.lastScorer = "FORFEIT";
    room.simulation.state.serving = true;
    room.finishedAt = Date.now();
    room.rematchRequested = [false, false];

    const events: SimulationEvent[] = [{ type: "matchEnd", winner, reason: "forfeit" }];
    this.log("match_forfeited", { roomCode: room.code, forfeitingPlayer, winner, reason });
    this.recordMatchResult(room, events);
    this.broadcast(room, "reliable", {
      type: "events",
      roomCode: room.code,
      tick: room.tick,
      serverTime: Date.now(),
      events,
      model: serializeModel(room.simulation.model),
    });
  }

  private stepRoom(room: Room) {
    if (room.p2pDirectActive) {
      this.stopRoom(room);
      return;
    }
    if (!this.roomIsReady(room)) {
      this.stopRoom(room);
      return;
    }

    const inputs = room.inputs.map((input, index) => {
      if (room.players[index]?.bot) {
        const botInput = room.simulation.createBotInput(room.tick);
        if (room.simulation.state.serving && room.simulation.getServingPlayerIndex() === index) {
          botInput.actionPressed = true;
        }
        return botInput;
      }

      return consumeQueuedPlayerInput(input);
    }) as [PlayerInput, PlayerInput];

    const previousVelocity: [{ x: number; y: number }, { x: number; y: number }] = [
      { x: room.simulation.player.vel.x, y: room.simulation.player.vel.y },
      { x: room.simulation.bot.vel.x, y: room.simulation.bot.vel.y },
    ];
    const events = room.simulation.updateFixed(fixedDt, inputs, room.tick);
    room.tick += 1;
    this.recordAuditAfterStep(room, previousVelocity);
    this.captureReplayFrame(room, inputs, events);

    if (events.length > 0) {
      if (events.some((event) => event.type === "matchEnd")) {
        room.finishedAt = Date.now();
        this.log("match_finished", { roomCode: room.code });
        this.recordMatchResult(room, events);
      }
      this.broadcast(room, "reliable", {
        type: "events",
        roomCode: room.code,
        tick: room.tick,
        serverTime: Date.now(),
        events,
        model: serializeModel(room.simulation.model),
      });
    }

    if (room.tick % paddleSampleIntervalTicks === 0) {
      this.broadcast(room, "unreliableSequenced", {
        type: "paddleSample",
        roomCode: room.code,
        tick: room.tick,
        serverTime: Date.now(),
        paddles: [serializePaddle(0, room.simulation.player), serializePaddle(1, room.simulation.bot)],
      });
    }

    if (room.tick % snapshotIntervalTicks === 0) {
      this.broadcast(room, "unreliableSequenced", {
        type: "snapshot",
        roomCode: room.code,
        tick: room.tick,
        serverTime: Date.now(),
        model: serializeModel(room.simulation.model),
      });
    }
  }

  private removeClient(client: ClientConnection, intentionalLeave = false) {
    this.removeFromQueues(client);
    const room = client.room;
    const playerIndex = client.playerIndex;
    if (!room || playerIndex === undefined || room.players[playerIndex].connection !== client) return;

    const slot = room.players[playerIndex];
    const shouldForfeit = this.roomShouldForfeitOnLeave(room);
    slot.connection = undefined;
    slot.disconnectedAt = Date.now();
    slot.forfeitOnGraceExpiry = shouldForfeit;
    client.room = undefined;
    client.playerIndex = undefined;
    this.stopRoom(room);
    this.clearP2PDirect(room);
    room.rematchRequested[playerIndex] = false;

    if (this.closing) return;

    if (intentionalLeave) {
      clearSlotCleanup(slot);
      slot.reconnectToken = undefined;
      slot.disconnectedAt = undefined;
      slot.cleanupTimer = undefined;
      slot.forfeitOnGraceExpiry = undefined;
      if (shouldForfeit) {
        this.forfeitMatch(room, playerIndex, "intentional_leave");
      }
      if (!roomHasClaimedHuman(room)) {
        this.rooms.delete(room.code);
        this.log("room_closed", { roomCode: room.code, reason: "last_player_left" });
        return;
      }
      this.log("player_left", { roomCode: room.code, playerIndex, intentional: true });
      this.broadcast(room, "reliable", {
        type: "playerLeft",
        playerIndex,
        players: roomPlayers(room),
      });
      return;
    }

    this.log("player_disconnected", { roomCode: room.code, playerIndex, reconnectGraceMs: multiplayer.reconnectGraceMs });
    this.broadcast(room, "reliable", {
      type: "playerDisconnected",
      playerIndex,
      players: roomPlayers(room),
      reconnectGraceMs: multiplayer.reconnectGraceMs,
    });

    clearSlotCleanup(slot);
    slot.cleanupTimer = setTimeout(() => {
      if (slot.connection || slot.disconnectedAt === undefined) return;
      const shouldForfeitAfterGrace = Boolean(slot.forfeitOnGraceExpiry);
      slot.reconnectToken = undefined;
      slot.disconnectedAt = undefined;
      slot.cleanupTimer = undefined;
      slot.forfeitOnGraceExpiry = undefined;
      if (shouldForfeitAfterGrace) {
        this.forfeitMatch(room, playerIndex, "reconnect_grace_expired");
      }

      if (!roomHasClaimedHuman(room)) {
        this.rooms.delete(room.code);
        this.log("room_closed", { roomCode: room.code, reason: "reconnect_grace_expired" });
        return;
      }

      this.log("player_left", { roomCode: room.code, playerIndex, intentional: false });
      this.broadcast(room, "reliable", {
        type: "playerLeft",
        playerIndex,
        players: roomPlayers(room),
      });
    }, multiplayer.reconnectGraceMs);
  }

  private roomIsReady(room: Room) {
    return Boolean((room.players[0].connection || room.players[0].bot) && (room.players[1].connection || room.players[1].bot));
  }

  private touchRoom(room: Room) {
    room.lastActivityAt = Date.now();
  }

  private maintainConnectionsAndRooms() {
    const now = Date.now();
    for (const client of this.clients) {
      if (now - client.lastPongAt > this.options.heartbeatTimeoutMs) {
        this.log("client_heartbeat_timeout", { clientId: client.id });
        client.ws.terminate();
        continue;
      }
      if (!client.room && !this.isInQueue(client) && now - client.connectedAt > this.options.idleClientTimeoutMs) {
        this.sendError(client, "idle_timeout", "Connection was idle for too long.");
        this.log("client_idle_timeout", { clientId: client.id });
        client.ws.close(1000, "idle_timeout");
        continue;
      }
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.ping();
      }
    }

    for (const room of [...this.rooms.values()]) {
      if (!roomHasClaimedHuman(room)) {
        this.closeRoom(room, "abandoned", false);
        continue;
      }

      if (now - room.createdAt > this.options.maxRoomLifetimeMs) {
        this.closeRoom(room, "max_lifetime", true);
        continue;
      }

      if (!this.roomIsReady(room) && now - room.createdAt > this.options.waitingRoomTimeoutMs) {
        this.closeRoom(room, "waiting_timeout", true);
        continue;
      }

      if (room.simulation.state.winner) {
        room.finishedAt ??= now;
        if (now - room.finishedAt > this.options.finishedRoomTimeoutMs) {
          this.closeRoom(room, "finished_timeout", true);
        }
      } else {
        room.finishedAt = undefined;
      }
    }
  }

  private closeRoom(room: Room, reason: string, notifyClients: boolean) {
    this.stopRoom(room);
    this.clearP2PDirect(room);
    for (const slot of room.players) {
      clearSlotCleanup(slot);
      const connection = slot.connection;
      slot.connection = undefined;
      slot.reconnectToken = undefined;
      slot.disconnectedAt = undefined;
      slot.cleanupTimer = undefined;
      if (!connection) continue;
      connection.room = undefined;
      connection.playerIndex = undefined;
      if (notifyClients) {
        this.sendError(connection, "room_closed", `Room closed: ${reason}.`);
        connection.ws.close(1000, reason);
      }
    }
    this.rooms.delete(room.code);
    this.log("room_closed", { roomCode: room.code, reason });
  }

  private healthSnapshot() {
    let botRooms = 0;
    let p2pRooms = 0;
    let rankedRooms = 0;
    for (const room of this.rooms.values()) {
      if (room.players.some((slot) => slot.bot)) botRooms += 1;
      if (room.p2pDirectActive) p2pRooms += 1;
      if (room.mode === "ranked") rankedRooms += 1;
    }
    return {
      ok: true,
      activeRooms: this.rooms.size,
      connectedClients: this.clients.size,
      botRooms,
      p2pRooms,
      rankedRooms,
      rankedQueued: this.rankedQueue.length,
      reconnects: this.metrics.reconnects,
      roomErrors: this.metrics.roomErrors,
      p2pSignals: this.metrics.p2pSignals,
      rateLimitDrops: this.metrics.rateLimitDrops,
      averageReportedRttMs:
        this.metrics.reportedRttSamples > 0 ? Math.round(this.metrics.reportedRttTotalMs / this.metrics.reportedRttSamples) : null,
      shutdownNotices: this.metrics.shutdownNotices,
    };
  }

  private originIsAllowed(origin: string | undefined) {
    if (this.options.allowedOrigins.length === 0) return true;
    if (!origin) return false;
    return this.options.allowedOrigins.includes(origin);
  }

  private log(event: string, fields: Record<string, unknown> = {}) {
    console.log(
      JSON.stringify({
        level: "info",
        event,
        time: new Date().toISOString(),
        ...fields,
      }),
    );
  }

  private clearP2PDirect(room: Room) {
    room.p2pDirectReady = [false, false];
    room.p2pDirectActive = false;
  }

  private createRoomCode() {
    for (let attempts = 0; attempts < 100; attempts += 1) {
      let code = "";
      for (let i = 0; i < 5; i += 1) {
        code += roomCodeAlphabet[Math.floor(Math.random() * roomCodeAlphabet.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new Error("Unable to create unique room code.");
  }

  private broadcast(room: Room, channel: TransportChannel, message: ServerMessage) {
    for (const client of room.players) {
      if (client.connection) {
        this.send(client.connection, channel, message);
      }
    }
  }

  private sendError(client: ClientConnection, code: string, message: string) {
    this.send(client, "reliable", { type: "error", code, message });
  }

  private send(client: ClientConnection, channel: TransportChannel, message: ServerMessage) {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    const envelope = makeEnvelope(channel, client.sequence, message);
    client.sequence += 1;
    client.ws.send(JSON.stringify(envelope));
  }
}
