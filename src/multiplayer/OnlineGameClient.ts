import { GameSimulation } from "../game/GameSimulation";
import type { PlayerIndex, PlayerInput, SimulationEvent } from "../game/state";
import {
  makeEnvelope,
  protocolVersion,
  type ClientMessage,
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

export class OnlineGameClient {
  private socket?: WebSocket;
  private sequence = 0;
  private lastUnreliableSequence = -1;
  private lastSnapshotTick = -1;
  private pingTimer?: number;
  private pingId = 1;
  private readonly queuedEvents: SimulationEvent[] = [];
  private status = "CONNECTING";
  private assignedPlayer: PlayerIndex = 0;
  private connected = false;
  private ready = false;
  private roomCode = "";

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

  sendInput(tick: number, input: PlayerInput) {
    if (!this.connected || !this.roomCode) return;
    if (!input.actionPressed && tick % 2 !== 0) return;
    this.send("unreliableSequenced", {
      type: "input",
      tick,
      input,
    });
  }

  consumeEvents() {
    return this.queuedEvents.splice(0);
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
      return;
    }

    if (message.type === "roomCreated" || message.type === "roomJoined") {
      this.roomCode = message.roomCode;
      this.assignedPlayer = message.playerIndex;
      this.ready = false;
      this.lastSnapshotTick = message.tick;
      this.simulation.applyModelSnapshot(message.model);
      this.options.onRoomCode?.(message.roomCode);
      this.options.onPlayerAssigned?.(message.playerIndex);
      this.status = message.type === "roomCreated" ? "WAITING FOR OPPONENT" : "WAITING FOR MATCH";
      return;
    }

    if (message.type === "roomReady") {
      this.roomCode = message.roomCode;
      this.ready = true;
      this.lastSnapshotTick = message.tick;
      this.simulation.applyModelSnapshot(message.model);
      this.status = "";
      return;
    }

    if (message.type === "snapshot") {
      if (message.tick < this.lastSnapshotTick) return;
      this.lastSnapshotTick = message.tick;
      this.simulation.applyModelSnapshot(message.model);
      return;
    }

    if (message.type === "events") {
      this.queuedEvents.push(...message.events);
      return;
    }

    if (message.type === "playerLeft") {
      this.ready = false;
      this.status = "OPPONENT LEFT";
      return;
    }

    if (message.type === "pong") {
      return;
    }

    if (message.type === "error") {
      this.ready = false;
      this.status = message.message.toUpperCase();
    }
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
    }, 2000);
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
