import type { GameModel, PlayerIndex, PlayerInput, SimulationEvent } from "../game/state";

export const protocolVersion = 1;
export const networkTickRate = 120;
export const snapshotRate = 60;

export type TransportChannel = "reliable" | "unreliableSequenced";

export type RoomPlayer = {
  index: PlayerIndex;
  connected: boolean;
};

export type ClientReliableMessage =
  | { type: "createRoom" }
  | { type: "joinRoom"; roomCode: string }
  | { type: "ping"; id: number; clientTime: number };

export type ClientUnreliableMessage = {
  type: "input";
  tick: number;
  input: PlayerInput;
};

export type ClientMessage = ClientReliableMessage | ClientUnreliableMessage;

export type ServerReliableMessage =
  | { type: "hello"; serverTime: number; tickRate: number; snapshotRate: number }
  | { type: "roomCreated"; roomCode: string; playerIndex: PlayerIndex; players: RoomPlayer[]; tick: number; model: GameModel }
  | { type: "roomJoined"; roomCode: string; playerIndex: PlayerIndex; players: RoomPlayer[]; tick: number; model: GameModel }
  | { type: "roomReady"; roomCode: string; players: RoomPlayer[]; tick: number; model: GameModel }
  | { type: "events"; tick: number; events: SimulationEvent[] }
  | { type: "playerLeft"; playerIndex: PlayerIndex; players: RoomPlayer[] }
  | { type: "pong"; id: number; clientTime: number; serverTime: number }
  | { type: "error"; code: string; message: string };

export type ServerUnreliableMessage = {
  type: "snapshot";
  roomCode: string;
  tick: number;
  serverTime: number;
  model: GameModel;
};

export type ServerMessage = ServerReliableMessage | ServerUnreliableMessage;

export type NetworkEnvelope<TMessage> = {
  protocolVersion: typeof protocolVersion;
  channel: TransportChannel;
  sequence: number;
  sentAt: number;
  message: TMessage;
};

export type ClientEnvelope = NetworkEnvelope<ClientMessage>;
export type ServerEnvelope = NetworkEnvelope<ServerMessage>;

export function makeEnvelope<TMessage>(
  channel: TransportChannel,
  sequence: number,
  message: TMessage,
  sentAt = Date.now(),
): NetworkEnvelope<TMessage> {
  return {
    protocolVersion,
    channel,
    sequence,
    sentAt,
    message,
  };
}

export function isPlayerIndex(value: number): value is PlayerIndex {
  return value === 0 || value === 1;
}
