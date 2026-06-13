import { GameSimulation } from "../game/GameSimulation";
import type { PlayerInput, SimulationEvent } from "../game/state";
import {
  consumeQueuedPlayerInput,
  createQueuedPlayerInput,
  queuePlayerInput,
  withOnlinePaddleLimit,
  type QueuedPlayerInput,
} from "./inputSanitization";
import {
  networkTickRate,
  paddleSampleRate,
  snapshotRate,
  type ClientMessage,
  type RoomPlayer,
  type ServerMessage,
  type TransportChannel,
} from "./protocol";
import { serializeModel, serializePaddle } from "./serialization";

type HostAuthoritativeP2PRoomOptions = {
  simulation: GameSimulation;
  roomCode: string;
  players: RoomPlayer[];
  startTick: number;
  send: (channel: TransportChannel, message: ServerMessage) => void;
  now?: () => number;
};

const paddleSampleIntervalTicks = Math.max(1, Math.round(networkTickRate / paddleSampleRate));
const snapshotIntervalTicks = Math.max(1, Math.round(networkTickRate / snapshotRate));

export class HostAuthoritativeP2PRoom {
  private tick: number;
  private remoteInput: QueuedPlayerInput = createQueuedPlayerInput();
  private readonly now: () => number;

  constructor(private readonly options: HostAuthoritativeP2PRoomOptions) {
    this.tick = options.startTick;
    this.now = options.now ?? Date.now;
  }

  get currentTick() {
    return this.tick;
  }

  announceReady() {
    this.options.send("reliable", {
      type: "roomReady",
      roomCode: this.options.roomCode,
      players: this.options.players,
      tick: this.tick,
      serverTime: this.now(),
      model: serializeModel(this.options.simulation.model),
    });
  }

  receiveMessage(message: ClientMessage) {
    if (message.type !== "input") return;
    this.remoteInput = queuePlayerInput(message.input, this.remoteInput, this.options.simulation.bot);
  }

  updateFixed(dt: number, localInput: PlayerInput): SimulationEvent[] {
    const events = this.options.simulation.updateFixed(
      dt,
      [withOnlinePaddleLimit(localInput), consumeQueuedPlayerInput(this.remoteInput)],
      this.tick,
    );
    this.tick += 1;
    const serverTime = this.now();

    if (events.length > 0) {
      this.options.send("reliable", {
        type: "events",
        roomCode: this.options.roomCode,
        tick: this.tick,
        serverTime,
        events,
        model: serializeModel(this.options.simulation.model),
      });
    }

    if (this.tick % paddleSampleIntervalTicks === 0) {
      this.options.send("unreliableSequenced", {
        type: "paddleSample",
        roomCode: this.options.roomCode,
        tick: this.tick,
        serverTime,
        paddles: [serializePaddle(0, this.options.simulation.player), serializePaddle(1, this.options.simulation.bot)],
      });
    }

    if (this.tick % snapshotIntervalTicks === 0) {
      this.options.send("unreliableSequenced", {
        type: "snapshot",
        roomCode: this.options.roomCode,
        tick: this.tick,
        serverTime,
        model: serializeModel(this.options.simulation.model),
      });
    }

    return events;
  }
}
