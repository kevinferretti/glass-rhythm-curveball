import { createServer, type Server as HttpServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

import { GameSimulation } from "../src/game/GameSimulation";
import { cloneGameModel, type GameModel, type PaddleState, type PlayerIndex, type PlayerInput } from "../src/game/state";
import {
  makeEnvelope,
  networkTickRate,
  paddleSampleRate,
  protocolVersion,
  snapshotRate,
  type ClientEnvelope,
  type ClientMessage,
  type NetworkPaddleSample,
  type RoomPlayer,
  type ServerMessage,
  type TransportChannel,
} from "../src/multiplayer/protocol";

type ServerOptions = {
  host?: string;
  port?: number;
};

type QueuedInput = {
  targetX: number;
  targetY: number;
  pointerActive: boolean;
  actionQueued: boolean;
};

type ClientConnection = {
  id: string;
  ws: WebSocket;
  sequence: number;
  room?: Room;
  playerIndex?: PlayerIndex;
};

type Room = {
  code: string;
  simulation: GameSimulation;
  tick: number;
  players: [ClientConnection | undefined, ClientConnection | undefined];
  inputs: [QueuedInput, QueuedInput];
  interval?: NodeJS.Timeout;
};

const roomCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const fixedDt = 1 / networkTickRate;
const paddleSampleIntervalTicks = Math.max(1, Math.round(networkTickRate / paddleSampleRate));
const snapshotIntervalTicks = Math.max(1, Math.round(networkTickRate / snapshotRate));

function emptyQueuedInput(): QueuedInput {
  return {
    targetX: 0,
    targetY: 0,
    pointerActive: false,
    actionQueued: false,
  };
}

function roomPlayers(room: Room): RoomPlayer[] {
  return room.players.map((player, index) => ({
    index: index as PlayerIndex,
    connected: Boolean(player),
  }));
}

function sanitizeNumber(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function sanitizeInput(input: PlayerInput | undefined, previous: QueuedInput): QueuedInput {
  return {
    targetX: sanitizeNumber(input?.targetX, previous.targetX),
    targetY: sanitizeNumber(input?.targetY, previous.targetY),
    pointerActive: Boolean(input?.pointerActive),
    actionQueued: previous.actionQueued || Boolean(input?.actionPressed),
  };
}

function serializeModel(model: GameModel) {
  return cloneGameModel(model);
}

function serializePaddle(index: PlayerIndex, paddle: PaddleState): NetworkPaddleSample {
  return {
    index,
    pos: { x: paddle.pos.x, y: paddle.pos.y },
    vel: { x: paddle.vel.x, y: paddle.vel.y },
    target: { x: paddle.target.x, y: paddle.target.y },
  };
}

export class CurveballRoomServer {
  private readonly httpServer: HttpServer;
  private readonly wsServer: WebSocketServer;
  private readonly rooms = new Map<string, Room>();
  private nextClientId = 1;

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
    for (const room of this.rooms.values()) {
      this.stopRoom(room);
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
    ws.on("close", () => {
      this.removeClient(client);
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

    this.handleMessage(client, envelope.message);
  }

  private handleMessage(client: ClientConnection, message: ClientMessage) {
    if (message.type === "createRoom") {
      this.createRoom(client);
    } else if (message.type === "joinRoom") {
      this.joinRoom(client, message.roomCode);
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

  private createRoom(client: ClientConnection) {
    if (client.room) {
      this.sendError(client, "already_in_room", "Client is already in a room.");
      return;
    }

    const room: Room = {
      code: this.createRoomCode(),
      simulation: new GameSimulation(),
      tick: 0,
      players: [client, undefined],
      inputs: [emptyQueuedInput(), emptyQueuedInput()],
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
      players: roomPlayers(room),
      tick: room.tick,
      serverTime: Date.now(),
      model: serializeModel(room.simulation.model),
    });
    this.send(client, "reliable", {
      type: "events",
      tick: room.tick,
      serverTime: Date.now(),
      events: initialEvents,
      model: serializeModel(room.simulation.model),
    });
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

    const index = room.players[0] ? 1 : 0;
    if (room.players[index]) {
      this.sendError(client, "room_full", "Room already has two players.");
      return;
    }

    room.players[index] = client;
    client.room = room;
    client.playerIndex = index as PlayerIndex;
    client.sequence = 0;

    this.send(client, "reliable", {
      type: "roomJoined",
      roomCode: room.code,
      playerIndex: client.playerIndex,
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

  private updateInput(client: ClientConnection, input: PlayerInput) {
    if (!client.room || client.playerIndex === undefined) return;
    const current = client.room.inputs[client.playerIndex];
    client.room.inputs[client.playerIndex] = sanitizeInput(input, current);
  }

  private startRoom(room: Room) {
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
    if (!this.roomIsReady(room)) {
      this.stopRoom(room);
      return;
    }

    const inputs = room.inputs.map((input) => {
      const tickInput: PlayerInput = {
        targetX: input.targetX,
        targetY: input.targetY,
        pointerActive: input.pointerActive,
        actionPressed: input.actionQueued,
      };
      input.actionQueued = false;
      return tickInput;
    }) as [PlayerInput, PlayerInput];

    const events = room.simulation.updateFixed(fixedDt, inputs, room.tick);
    room.tick += 1;

    if (events.length > 0) {
      this.broadcast(room, "reliable", {
        type: "events",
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

  private removeClient(client: ClientConnection) {
    const room = client.room;
    const playerIndex = client.playerIndex;
    if (!room || playerIndex === undefined || room.players[playerIndex] !== client) return;

    room.players[playerIndex] = undefined;
    client.room = undefined;
    client.playerIndex = undefined;
    this.stopRoom(room);

    if (!room.players[0] && !room.players[1]) {
      this.rooms.delete(room.code);
      return;
    }

    this.broadcast(room, "reliable", {
      type: "playerLeft",
      playerIndex,
      players: roomPlayers(room),
    });
  }

  private roomIsReady(room: Room) {
    return Boolean(room.players[0] && room.players[1]);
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
      if (client) {
        this.send(client, channel, message);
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
