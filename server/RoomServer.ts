import { createServer, type Server as HttpServer } from "node:http";
import { randomBytes } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";

import { multiplayer } from "../src/config";
import { GameSimulation } from "../src/game/GameSimulation";
import { type PlayerIndex, type PlayerInput } from "../src/game/state";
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

type ServerOptions = {
  host?: string;
  port?: number;
};

type ClientConnection = {
  id: string;
  ws: WebSocket;
  sequence: number;
  lastReliableSequence: number;
  lastUnreliableSequence: number;
  room?: Room;
  playerIndex?: PlayerIndex;
};

type PlayerSlot = {
  connection?: ClientConnection;
  reconnectToken?: string;
  disconnectedAt?: number;
  cleanupTimer?: NodeJS.Timeout;
  bot?: boolean;
};

type Room = {
  code: string;
  simulation: GameSimulation;
  tick: number;
  players: [PlayerSlot, PlayerSlot];
  inputs: [QueuedPlayerInput, QueuedPlayerInput];
  p2pDirectReady: [boolean, boolean];
  p2pDirectActive: boolean;
  rematchRequested: [boolean, boolean];
  interval?: NodeJS.Timeout;
};

const roomCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const fixedDt = 1 / networkTickRate;
const paddleSampleIntervalTicks = Math.max(1, Math.round(networkTickRate / paddleSampleRate));
const snapshotIntervalTicks = Math.max(1, Math.round(networkTickRate / snapshotRate));
const maxSessionDescriptionLength = 64 * 1024;
const maxIceCandidateLength = 4096;
const maxSignalFieldLength = 256;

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

export class CurveballRoomServer {
  private readonly httpServer: HttpServer;
  private readonly wsServer: WebSocketServer;
  private readonly rooms = new Map<string, Room>();
  private nextClientId = 1;
  private closing = false;

  constructor() {
    this.httpServer = createServer((request, response) => {
      if (request.url === "/healthz") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, rooms: this.rooms.size }));
        return;
      }

      response.writeHead(404, { "content-type": "text/plain" });
      response.end("Not found");
    });

    this.wsServer = new WebSocketServer({ server: this.httpServer, path: "/multiplayer" });
    this.wsServer.on("connection", (ws, request) => {
      request.socket.setNoDelay(true);
      this.acceptConnection(ws);
    });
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
    for (const room of this.rooms.values()) {
      this.stopRoom(room);
      for (const slot of room.players) {
        clearSlotCleanup(slot);
      }
    }

    for (const client of this.wsServer.clients) {
      client.close();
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

  private acceptConnection(ws: WebSocket) {
    const client: ClientConnection = {
      id: `${this.nextClientId}`,
      ws,
      sequence: 0,
      lastReliableSequence: -1,
      lastUnreliableSequence: -1,
    };
    this.nextClientId += 1;

    this.send(client, "reliable", {
      type: "hello",
      serverTime: Date.now(),
      tickRate: networkTickRate,
      paddleSampleRate,
      snapshotRate,
    });

    ws.on("message", (raw) => {
      this.handleRawMessage(client, raw.toString());
    });
    ws.on("close", (_code, reason) => {
      this.removeClient(client, reason.toString() === "leave");
    });
    ws.on("error", () => {
      this.removeClient(client);
    });
  }

  private handleRawMessage(client: ClientConnection, raw: string) {
    let envelope: ClientEnvelope;
    try {
      envelope = JSON.parse(raw) as ClientEnvelope;
    } catch {
      this.sendError(client, "bad_json", "Message was not valid JSON.");
      return;
    }

    if (envelope.protocolVersion !== protocolVersion || !envelope.message) {
      this.sendError(client, "bad_protocol", "Protocol version did not match.");
      return;
    }

    if (envelope.channel === "unreliableSequenced") {
      if (envelope.sequence <= client.lastUnreliableSequence) return;
      client.lastUnreliableSequence = envelope.sequence;
    } else {
      if (envelope.sequence <= client.lastReliableSequence) return;
      client.lastReliableSequence = envelope.sequence;
    }

    this.handleMessage(client, envelope.message);
  }

  private handleMessage(client: ClientConnection, message: ClientMessage) {
    if (message.type === "createRoom") {
      this.createRoom(client);
    } else if (message.type === "createBotRoom") {
      this.createBotRoom(client);
    } else if (message.type === "joinRoom") {
      this.joinRoom(client, message.roomCode);
    } else if (message.type === "resumeRoom") {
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
      this.send(client, "reliable", {
        type: "pong",
        id: message.id,
        clientTime: message.clientTime,
        serverTime: Date.now(),
      });
    }
  }

  private relayP2PSignal(client: ClientConnection, signal: P2PSignal | undefined) {
    if (!client.room || client.playerIndex === undefined) {
      this.sendError(client, "not_in_room", "Client must be in a room before sending P2P signaling.");
      return;
    }

    const normalizedSignal = sanitizeP2PSignal(signal);
    if (!normalizedSignal) {
      this.sendError(client, "bad_signal", "P2P signaling payload was not valid.");
      return;
    }

    const remoteIndex = (client.playerIndex === 0 ? 1 : 0) as PlayerIndex;
    const remoteSlot = client.room.players[remoteIndex];
    if (remoteSlot.bot) {
      this.sendError(client, "p2p_unavailable", "P2P signaling is only available between two human peers.");
      return;
    }
    if (!remoteSlot.connection) {
      this.sendError(client, "peer_unavailable", "The remote peer is not connected.");
      return;
    }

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
    if (room.players.some((slot) => slot.bot)) {
      this.sendError(client, "p2p_unavailable", "P2P direct mode is only available between two human peers.");
      return;
    }
    if (!this.roomIsReady(room)) {
      this.sendError(client, "peer_unavailable", "Both peers must be connected before P2P direct mode can start.");
      return;
    }

    room.p2pDirectReady[client.playerIndex] = Boolean(ready);
    if (!ready) {
      room.p2pDirectActive = false;
      return;
    }
    if (room.p2pDirectActive || !room.p2pDirectReady[0] || !room.p2pDirectReady[1]) return;

    room.p2pDirectActive = true;
    this.stopRoom(room);
    this.broadcast(room, "reliable", {
      type: "p2pDirectStarted",
      roomCode: room.code,
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
    });
  }

  private createRoom(client: ClientConnection) {
    if (client.room) {
      this.sendError(client, "already_in_room", "Client is already in a room.");
      return;
    }

    const room: Room = {
      code: this.createRoomCode(),
      simulation: new GameSimulation(),
      tick: 0,
      players: [{ connection: client, reconnectToken: createReconnectToken() }, {}],
      inputs: [createQueuedPlayerInput(), createQueuedPlayerInput()],
      p2pDirectReady: [false, false],
      p2pDirectActive: false,
      rematchRequested: [false, false],
    };
    this.rooms.set(room.code, room);

    client.room = room;
    client.playerIndex = 0;
    const initialEvents = room.simulation.resetBall();
    client.sequence = 0;

    this.send(client, "reliable", {
      type: "roomCreated",
      roomCode: room.code,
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

    const room: Room = {
      code: this.createRoomCode(),
      simulation: new GameSimulation(),
      tick: 0,
      players: [{ connection: client, reconnectToken: createReconnectToken() }, { bot: true }],
      inputs: [createQueuedPlayerInput(), createQueuedPlayerInput()],
      p2pDirectReady: [false, false],
      p2pDirectActive: false,
      rematchRequested: [false, false],
    };
    this.rooms.set(room.code, room);

    client.room = room;
    client.playerIndex = 0;
    const initialEvents = room.simulation.resetBall();
    client.sequence = 0;

    this.send(client, "reliable", {
      type: "roomCreated",
      roomCode: room.code,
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

    const index = room.players.findIndex((slot) => !slotIsClaimed(slot));
    if (index < 0) {
      this.sendError(client, "room_full", "Room already has two players.");
      return;
    }

    const playerIndex = index as PlayerIndex;
    room.players[playerIndex] = { connection: client, reconnectToken: createReconnectToken() };
    client.room = room;
    client.playerIndex = playerIndex;
    client.sequence = 0;

    this.send(client, "reliable", {
      type: "roomJoined",
      roomCode: room.code,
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
    client.room = room;
    client.playerIndex = playerIndex;
    client.sequence = 0;

    this.send(client, "reliable", {
      type: "roomResumed",
      roomCode: room.code,
      playerIndex,
      reconnectToken,
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });

    if (this.roomIsReady(room)) {
      this.broadcast(room, "reliable", {
        type: "roomReady",
        roomCode: room.code,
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
    const events = room.simulation.restartMatch();
    this.broadcast(room, "reliable", {
      type: "rematchStarted",
      roomCode: room.code,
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
    const current = client.room.inputs[client.playerIndex];
    const paddle = client.playerIndex === 0 ? client.room.simulation.player : client.room.simulation.bot;
    client.room.inputs[client.playerIndex] = queuePlayerInput(input, current, paddle);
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

    const events = room.simulation.updateFixed(fixedDt, inputs, room.tick);
    room.tick += 1;

    if (events.length > 0) {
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
    const room = client.room;
    const playerIndex = client.playerIndex;
    if (!room || playerIndex === undefined || room.players[playerIndex].connection !== client) return;

    const slot = room.players[playerIndex];
    slot.connection = undefined;
    slot.disconnectedAt = Date.now();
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
      if (!roomHasClaimedHuman(room)) {
        this.rooms.delete(room.code);
        return;
      }
      this.broadcast(room, "reliable", {
        type: "playerLeft",
        playerIndex,
        players: roomPlayers(room),
      });
      return;
    }

    this.broadcast(room, "reliable", {
      type: "playerDisconnected",
      playerIndex,
      players: roomPlayers(room),
      reconnectGraceMs: multiplayer.reconnectGraceMs,
    });

    clearSlotCleanup(slot);
    slot.cleanupTimer = setTimeout(() => {
      if (slot.connection || slot.disconnectedAt === undefined) return;
      slot.reconnectToken = undefined;
      slot.disconnectedAt = undefined;
      slot.cleanupTimer = undefined;

      if (!roomHasClaimedHuman(room)) {
        this.rooms.delete(room.code);
        return;
      }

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
