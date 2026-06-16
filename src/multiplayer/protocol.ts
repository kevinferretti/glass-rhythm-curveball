import type { GameModel, PaddleState, PlayerIndex, PlayerInput, SimulationEvent } from "../game/state";

export const protocolVersion = 5;
export const networkTickRate = 120;
export const paddleSampleRate = 30;
export const snapshotRate = 15;

export type TransportChannel = "reliable" | "unreliableSequenced";

export type RoomPlayer = {
  index: PlayerIndex;
  connected: boolean;
  kind: "human" | "bot";
};

export type RankedProfileSnapshot = {
  profileId: string;
  rating: number;
  tierId: string;
  tierLabel: string;
  wins: number;
  losses: number;
  streak: number;
  bestRating: number;
  updatedAt: string;
};

export type RankedMatchResult = {
  profile: RankedProfileSnapshot;
  ratingDelta: number;
  outcome: "win" | "loss";
  opponent: {
    profileId: string;
    rating: number;
    tierLabel: string;
  };
  reason: "score" | "forfeit";
};

export type RankedLeaderboardEntry = RankedProfileSnapshot & {
  rank: number;
};

export type P2PSignal =
  | { kind: "offer"; sdp: string }
  | { kind: "answer"; sdp: string }
  | {
      kind: "iceCandidate";
      candidate: string;
      sdpMid?: string | null;
      sdpMLineIndex?: number | null;
      usernameFragment?: string | null;
    }
  | { kind: "peerReady"; ready: boolean };

export type ClientReliableMessage =
  | { type: "createRoom" }
  | { type: "createBotRoom" }
  | { type: "joinMatchmaking" }
  | { type: "joinRanked"; profileToken?: string }
  | { type: "requestRankedLeaderboard"; limit?: number; profileToken?: string }
  | { type: "joinRoom"; roomCode: string }
  | { type: "resumeRoom"; roomCode: string; playerIndex: PlayerIndex; reconnectToken: string }
  | { type: "leaveRoom" }
  | { type: "requestRematch" }
  | { type: "p2pSignal"; signal: P2PSignal }
  | { type: "p2pDirectReady"; ready: boolean }
  | { type: "ping"; id: number; clientTime: number; rttMs?: number };

export type ClientUnreliableMessage = {
  type: "input";
  tick: number;
  input: PlayerInput;
};

export type ClientMessage = ClientReliableMessage | ClientUnreliableMessage;

export type NetworkPaddleSample = {
  index: PlayerIndex;
  pos: PaddleState["pos"];
  vel: PaddleState["vel"];
  target: PaddleState["target"];
};

export type ServerReliableMessage =
  | { type: "hello"; serverTime: number; tickRate: number; paddleSampleRate: number; snapshotRate: number; sessionId: string }
  | { type: "rankedProfile"; profileToken: string; profile: RankedProfileSnapshot }
  | {
      type: "roomCreated";
      roomCode: string;
      matchId: string;
      playerIndex: PlayerIndex;
      reconnectToken: string;
      players: RoomPlayer[];
      tick: number;
      serverTime: number;
      model: GameModel;
    }
  | {
      type: "roomJoined";
      roomCode: string;
      matchId: string;
      playerIndex: PlayerIndex;
      reconnectToken: string;
      players: RoomPlayer[];
      tick: number;
      serverTime: number;
      model: GameModel;
    }
  | {
      type: "roomResumed";
      roomCode: string;
      matchId: string;
      playerIndex: PlayerIndex;
      reconnectToken: string;
      players: RoomPlayer[];
      tick: number;
      serverTime: number;
      model: GameModel;
    }
  | { type: "roomReady"; roomCode: string; matchId: string; players: RoomPlayer[]; tick: number; serverTime: number; model: GameModel }
  | { type: "matchmakingQueued"; serverTime: number }
  | { type: "rankedQueued"; serverTime: number; profile: RankedProfileSnapshot }
  | { type: "rankedResult"; roomCode: string; matchId: string; result: RankedMatchResult }
  | { type: "rankedLeaderboard"; serverTime: number; entries: RankedLeaderboardEntry[]; viewerProfileId?: string }
  | { type: "p2pDirectStarted"; roomCode: string; matchId: string; players: RoomPlayer[]; tick: number; serverTime: number }
  | { type: "rematchRequested"; roomCode: string; playerIndex: PlayerIndex; players: RoomPlayer[] }
  | {
      type: "rematchStarted";
      roomCode: string;
      matchId: string;
      players: RoomPlayer[];
      tick: number;
      serverTime: number;
      events: SimulationEvent[];
      model: GameModel;
    }
  | { type: "events"; roomCode: string; tick: number; serverTime: number; events: SimulationEvent[]; model: GameModel }
  | { type: "p2pSignal"; roomCode: string; fromPlayerIndex: PlayerIndex; signal: P2PSignal }
  | { type: "playerDisconnected"; playerIndex: PlayerIndex; players: RoomPlayer[]; reconnectGraceMs: number }
  | { type: "playerLeft"; playerIndex: PlayerIndex; players: RoomPlayer[] }
  | { type: "serverShutdown"; message: string }
  | { type: "pong"; id: number; clientTime: number; serverTime: number }
  | { type: "error"; code: string; message: string };

export type ServerUnreliableMessage =
  | {
      type: "snapshot";
      roomCode: string;
      tick: number;
      serverTime: number;
      model: GameModel;
    }
  | {
      type: "paddleSample";
      roomCode: string;
      tick: number;
      serverTime: number;
      paddles: NetworkPaddleSample[];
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
