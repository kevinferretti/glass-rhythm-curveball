import WebSocket from "ws";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { CurveballRoomServer } from "../server/RoomServer";
import { arena, multiplayer, paddles } from "../src/config";
import { GameSimulation } from "../src/game/GameSimulation";
import type { PlayerInput } from "../src/game/state";
import {
  makeEnvelope,
  networkTickRate,
  paddleSampleRate,
  snapshotRate,
  type ClientMessage,
  type ServerEnvelope,
  type ServerMessage,
  type TransportChannel,
} from "../src/multiplayer/protocol";
import { lengthVec2 } from "../src/game/vector";
import {
  ballCorrectionPolicy,
  blendSecondsForCorrectionDistance,
  shouldHardSnapBallCorrection,
} from "../src/multiplayer/correctionPolicy";
import { opponentInterpolationDelayMs, opponentInterpolationDelayTicks } from "../src/multiplayer/interpolation";

type MessagePredicate = (message: ServerMessage) => boolean;

class TestClient {
  private sequence = 0;
  private readonly pending: Array<{
    predicate: MessagePredicate;
    resolve: (message: ServerMessage) => void;
    reject: (error: Error) => void;
    timeout: NodeJS.Timeout;
  }> = [];

  readonly messages: ServerMessage[] = [];
  readonly socket: WebSocket;

  constructor(url: string, options?: WebSocket.ClientOptions) {
    this.socket = new WebSocket(url, options);
    this.socket.on("message", (raw) => {
      const envelope = JSON.parse(raw.toString()) as ServerEnvelope;
      const message = envelope.message;
      this.messages.push(message);
      for (const waiter of [...this.pending]) {
        if (waiter.predicate(message)) {
          clearTimeout(waiter.timeout);
          this.pending.splice(this.pending.indexOf(waiter), 1);
          waiter.resolve(message);
        }
      }
    });
  }

  waitForOpen() {
    if (this.socket.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", (error) => reject(error));
    });
  }

  waitFor(predicate: MessagePredicate, label: string, timeoutMs = 2500) {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise<ServerMessage>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const seen = this.messages.map((message) => message.type).join(", ");
        reject(new Error(`Timed out waiting for ${label}. Saw: ${seen}`));
      }, timeoutMs);

      this.pending.push({ predicate, resolve, reject, timeout });
    });
  }

  countMessages(predicate: MessagePredicate) {
    return this.messages.filter(predicate).length;
  }

  send(channel: TransportChannel, message: ClientMessage) {
    this.socket.send(JSON.stringify(makeEnvelope(channel, this.sequence, message)));
    this.sequence += 1;
  }

  close() {
    this.socket.close();
  }
}

const fixedDt = 1 / networkTickRate;

function wait(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function waitForSocketClose(socket: WebSocket, timeoutMs = 2500) {
  if (socket.readyState === WebSocket.CLOSED) {
    return Promise.resolve({ code: 1005, reason: "" });
  }
  return new Promise<{ code: number; reason: string }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Timed out waiting for socket close."));
    }, timeoutMs);
    socket.once("close", (code, reason) => {
      clearTimeout(timeout);
      resolve({ code, reason: reason.toString() });
    });
    socket.once("error", () => undefined);
  });
}

async function assertServerHardening() {
  const hardeningServer = new CurveballRoomServer({
    allowedOrigins: ["https://allowed.example"],
    clientMessageLimit: 2,
    clientMessageWindowMs: 5_000,
    roomAttemptLimit: 1,
    roomAttemptWindowMs: 60_000,
    heartbeatIntervalMs: 60_000,
    idleClientTimeoutMs: 60_000,
  });
  const { port } = await hardeningServer.listen({ host: "127.0.0.1", port: 0 });
  const hardeningUrl = `ws://127.0.0.1:${port}/multiplayer`;
  let allowedClient: TestClient | undefined;
  let firstRoomClient: TestClient | undefined;
  let limitedRoomClient: TestClient | undefined;

  try {
    const rejected = new WebSocket(hardeningUrl, { headers: { Origin: "https://blocked.example" } });
    const rejectedClose = await waitForSocketClose(rejected);
    if (rejectedClose.code !== 1008) {
      throw new Error(`Origin check did not reject blocked origin with policy close: ${JSON.stringify(rejectedClose)}`);
    }

    allowedClient = new TestClient(hardeningUrl, { headers: { Origin: "https://allowed.example" } });
    await allowedClient.waitForOpen();
    await allowedClient.waitFor((message) => message.type === "hello", "hardening hello");
    allowedClient.send("reliable", { type: "ping", id: 1, clientTime: Date.now(), rttMs: 42 });
    allowedClient.send("reliable", { type: "ping", id: 2, clientTime: Date.now(), rttMs: 42 });
    allowedClient.send("reliable", { type: "ping", id: 3, clientTime: Date.now(), rttMs: 42 });
    await allowedClient.waitFor((message) => message.type === "error" && message.code === "rate_limited", "client message rate limit");

    firstRoomClient = new TestClient(hardeningUrl, { headers: { Origin: "https://allowed.example" } });
    await firstRoomClient.waitForOpen();
    await firstRoomClient.waitFor((message) => message.type === "hello", "first hardening room hello");
    firstRoomClient.send("reliable", { type: "createRoom" });
    await firstRoomClient.waitFor((message) => message.type === "roomCreated", "first hardening room");
    for (let tick = 0; tick < 8; tick += 1) {
      firstRoomClient.send("unreliableSequenced", {
        type: "input",
        tick,
        input: { targetX: 0, targetY: 0, pointerActive: false, actionPressed: false },
      });
    }
    await wait(50);
    if (firstRoomClient.countMessages((message) => message.type === "error" && message.code === "rate_limited") > 0) {
      throw new Error("Active sequenced player input was incorrectly counted against the control-message rate limit.");
    }

    limitedRoomClient = new TestClient(hardeningUrl, { headers: { Origin: "https://allowed.example" } });
    await limitedRoomClient.waitForOpen();
    await limitedRoomClient.waitFor((message) => message.type === "hello", "limited hardening room hello");
    limitedRoomClient.send("reliable", { type: "createRoom" });
    await limitedRoomClient.waitFor((message) => message.type === "error" && message.code === "rate_limited", "room attempt rate limit");

    const healthResponse = await fetch(`http://127.0.0.1:${port}/healthz`);
    const health = (await healthResponse.json()) as { ok?: boolean; activeRooms?: number; connectedClients?: number; averageReportedRttMs?: number | null };
    if (!health.ok || (health.activeRooms ?? 0) < 1 || (health.connectedClients ?? 0) < 1 || health.averageReportedRttMs !== 42) {
      throw new Error(`Health endpoint did not expose expected safe metrics: ${JSON.stringify(health)}`);
    }
  } finally {
    allowedClient?.close();
    firstRoomClient?.close();
    limitedRoomClient?.close();
    await hardeningServer.close();
  }
}

function measurePaddleStepResponse(profile: Partial<Pick<PlayerInput, "responseRate" | "maxSpeed" | "maxAcceleration">>) {
  const simulation = new GameSimulation();
  const [targetX] = simulation.getPaddleLimit(simulation.player);
  const settleDistance = 0.05;
  const sampleTick = Math.round(networkTickRate * 0.1);
  let firstMovementTick = 0;
  let settleTick = 0;
  let maxObservedSpeed = 0;
  let progressAt100Ms = 0;

  for (let tick = 0; tick < networkTickRate; tick += 1) {
    simulation.updateFixed(
      fixedDt,
      [
        {
          targetX,
          targetY: 0,
          pointerActive: true,
          actionPressed: false,
          ...profile,
        },
        {
          targetX: 0,
          targetY: 0,
          pointerActive: false,
          actionPressed: false,
        },
      ],
      tick,
    );

    const movedDistance = Math.abs(simulation.player.pos.x);
    if (!firstMovementTick && movedDistance > 0.0001) {
      firstMovementTick = tick + 1;
    }
    if (!settleTick && Math.abs(targetX - simulation.player.pos.x) <= settleDistance) {
      settleTick = tick + 1;
    }
    if (tick + 1 === sampleTick) {
      progressAt100Ms = simulation.player.pos.x / targetX;
    }
    maxObservedSpeed = Math.max(maxObservedSpeed, lengthVec2(simulation.player.vel));
  }

  return {
    firstMovementTick,
    settleTick,
    progressAt100Ms,
    maxObservedSpeed,
  };
}

function assertOnlinePaddleFeelProfile() {
  const practice = measurePaddleStepResponse({ responseRate: paddles.responseRate });
  const online = measurePaddleStepResponse({ responseRate: multiplayer.onlinePracticePaddle.responseRate });
  const flashProgressAt100Ms = 26 / 27;
  const maxHumanSettleTick = Math.round(networkTickRate * 0.18);
  const minHumanSettleTick = Math.round(networkTickRate * 0.11);

  if (multiplayer.onlinePracticePaddle !== multiplayer.rankedPaddle) {
    throw new Error("Online practice and ranked human paddle profiles must stay identical until measured play justifies a split.");
  }
  if (Object.prototype.hasOwnProperty.call(multiplayer.onlinePracticePaddle, "maxSpeed")) {
    throw new Error(`Human online paddle should not have a max speed cap: ${JSON.stringify(multiplayer.onlinePracticePaddle)}`);
  }
  if (Object.prototype.hasOwnProperty.call(multiplayer.onlinePracticePaddle, "maxAcceleration")) {
    throw new Error(`Human online paddle should not have a max acceleration cap: ${JSON.stringify(multiplayer.onlinePracticePaddle)}`);
  }
  if (!online.firstMovementTick) {
    throw new Error(`Online paddle did not start moving during the feel profile: ${JSON.stringify({ practice, online })}`);
  }
  if (!online.settleTick || !practice.settleTick) {
    throw new Error(`Paddle feel profile did not settle: ${JSON.stringify({ practice, online })}`);
  }
  if (practice.settleTick > maxHumanSettleTick || online.settleTick > maxHumanSettleTick) {
    throw new Error(
      `Human paddle response is slower than the responsive-feel budget: ${JSON.stringify({
        practice,
        online,
        maxHumanSettleTick,
      })}`,
    );
  }
  if (practice.settleTick < minHumanSettleTick || online.settleTick < minHumanSettleTick) {
    throw new Error(
      `Human paddle response is too close to teleport movement: ${JSON.stringify({
        practice,
        online,
        minHumanSettleTick,
      })}`,
    );
  }
  if (Math.abs(practice.progressAt100Ms - flashProgressAt100Ms) > 0.015 || Math.abs(online.progressAt100Ms - flashProgressAt100Ms) > 0.015) {
    throw new Error(
      `Human paddle response no longer matches the original Curve Ball 100 ms follow curve: ${JSON.stringify({
        practice,
        online,
        flashProgressAt100Ms,
      })}`,
    );
  }
  if (online.settleTick > practice.settleTick) {
    throw new Error(`Online paddle response is slower than practice: ${JSON.stringify({ practice, online })}`);
  }
}

assertOnlinePaddleFeelProfile();

function assertOpponentInterpolationDelayProfile() {
  const directPath = opponentInterpolationDelayMs({ rttMs: 20, rttJitterMs: 0, paddleJitterMs: 0 });
  const nominalVps = opponentInterpolationDelayMs({ rttMs: 80, rttJitterMs: 6, paddleJitterMs: 4 });
  const noisyVps = opponentInterpolationDelayMs({ rttMs: 140, rttJitterMs: 20, paddleJitterMs: 14 });
  const noisyTicks = opponentInterpolationDelayTicks({ rttMs: 140, rttJitterMs: 20, paddleJitterMs: 14 });

  if (directPath < 70 || directPath > 80) {
    throw new Error(`Direct-path interpolation delay should stay near two 30 Hz samples: ${directPath}`);
  }
  if (nominalVps < 88 || nominalVps > 100) {
    throw new Error(`Nominal VPS interpolation delay should stay below the old 100+ ms feel: ${nominalVps}`);
  }
  if (noisyVps < nominalVps || noisyVps > 150) {
    throw new Error(`Noisy interpolation delay should adapt upward without exceeding the tuned cap: ${JSON.stringify({ nominalVps, noisyVps })}`);
  }
  if (noisyTicks <= 0 || noisyTicks > Math.round((150 / 1000) * networkTickRate)) {
    throw new Error(`Interpolation delay ticks exceeded the tuned cap: ${noisyTicks}`);
  }
}

assertOpponentInterpolationDelayProfile();

function assertBallCorrectionPolicy() {
  const smallCorrectionSeconds = blendSecondsForCorrectionDistance(ballCorrectionPolicy.smallDistance * 0.5);
  const measuredCorrectionSeconds = blendSecondsForCorrectionDistance(ballCorrectionPolicy.largeDistance);
  const missSizedCorrection = paddles.size * 1.12;

  if (smallCorrectionSeconds < 0.06 || smallCorrectionSeconds > 0.09) {
    throw new Error(`Small online ball corrections should clear quickly without popping: ${smallCorrectionSeconds}`);
  }
  if (measuredCorrectionSeconds <= smallCorrectionSeconds || measuredCorrectionSeconds > 0.17) {
    throw new Error(`Large blended ball corrections should be slower but still short-lived: ${JSON.stringify({ smallCorrectionSeconds, measuredCorrectionSeconds })}`);
  }
  if (ballCorrectionPolicy.hardSnapDistance > missSizedCorrection) {
    throw new Error(
      `Ball correction hard-snap threshold should stay near paddle scale, not hide miss-sized divergence: ${JSON.stringify({
        hardSnapDistance: ballCorrectionPolicy.hardSnapDistance,
        missSizedCorrection,
      })}`,
    );
  }
  if (ballCorrectionPolicy.hardSnapDistance < paddles.size * 0.95) {
    throw new Error(`Ball correction hard-snap threshold should not snap normal paddle-scale blends too early: ${ballCorrectionPolicy.hardSnapDistance}`);
  }
  if (!shouldHardSnapBallCorrection(ballCorrectionPolicy.hardSnapDistance + 0.001, true)) {
    throw new Error(`Ball correction threshold did not hard-snap once exceeded: ${ballCorrectionPolicy.hardSnapDistance}`);
  }
  if (shouldHardSnapBallCorrection(ballCorrectionPolicy.hardSnapDistance + 0.001, false)) {
    throw new Error("Ball correction hard snap should not run when correction blending is disabled for reset events.");
  }
}

assertBallCorrectionPolicy();
await assertServerHardening();

const tempRoot = await mkdtemp(join(tmpdir(), "curveball-ranked-"));
const rankedProfilesPath = join(tempRoot, "ranked-profiles.json");
const server = new CurveballRoomServer({ rankedProfilesPath });
const { port } = await server.listen({ host: "127.0.0.1", port: 0 });
const url = `ws://127.0.0.1:${port}/multiplayer`;

type IntrospectedRoom = {
  mode: string;
  simulation: GameSimulation;
  audit: {
    impossibleInputCount: [number, number];
    actionSpamCount: [number, number];
    suspiciousPacketCount: number;
  };
};

function serverRoom(code: string) {
  const rooms = (server as unknown as { rooms: Map<string, IntrospectedRoom> }).rooms;
  const room = rooms.get(code);
  if (!room) {
    throw new Error(`Expected server room ${code} to exist for protocol verification.`);
  }
  return room;
}

const first = new TestClient(url);
const second = new TestClient(url);
let resumedSecond: TestClient | undefined;
let botClient: TestClient | undefined;
let p2pHost: TestClient | undefined;
let p2pGuest: TestClient | undefined;
let matchFirst: TestClient | undefined;
let matchSecond: TestClient | undefined;
let rankedFirst: TestClient | undefined;
let rankedSecond: TestClient | undefined;
let rankedReturning: TestClient | undefined;

try {
  await first.waitForOpen();
  const firstHello = await first.waitFor((message) => message.type === "hello", "first hello");
  if (firstHello.type !== "hello" || firstHello.tickRate !== networkTickRate || firstHello.paddleSampleRate !== paddleSampleRate || firstHello.snapshotRate !== snapshotRate) {
    throw new Error(`Unexpected hello payload: ${JSON.stringify(firstHello)}`);
  }
  if (!firstHello.sessionId.startsWith("anon_")) {
    throw new Error(`Server did not assign an anonymous session identity: ${JSON.stringify(firstHello)}`);
  }
  first.send("reliable", { type: "createRoom" });
  const created = await first.waitFor((message) => message.type === "roomCreated", "roomCreated");
  if (created.type !== "roomCreated") throw new Error("Unexpected room creation response.");
  if (!created.matchId.startsWith("match_")) {
    throw new Error(`Server did not assign a match ID: ${JSON.stringify(created)}`);
  }

  await second.waitForOpen();
  await second.waitFor((message) => message.type === "hello", "second hello");
  second.send("reliable", { type: "joinRoom", roomCode: created.roomCode });
  const joined = await second.waitFor((message) => message.type === "roomJoined", "roomJoined");
  if (joined.type !== "roomJoined" || joined.playerIndex !== 1) {
    throw new Error(`Second client did not join as player 1: ${JSON.stringify(joined)}`);
  }
  if (joined.matchId !== created.matchId) {
    throw new Error(`Joined client did not receive the authoritative match ID: ${JSON.stringify({ created, joined })}`);
  }
  if (!joined.reconnectToken) {
    throw new Error("Joined client did not receive a reconnect token.");
  }

  await first.waitFor((message) => message.type === "roomReady", "first roomReady");
  await second.waitFor((message) => message.type === "roomReady", "second roomReady");

  first.send("reliable", { type: "p2pSignal", signal: { kind: "peerReady", ready: true } });
  const peerReadySignal = await second.waitFor(
    (message) => message.type === "p2pSignal" && message.fromPlayerIndex === 0 && message.signal.kind === "peerReady",
    "peer-ready signal",
  );
  if (
    peerReadySignal.type !== "p2pSignal" ||
    peerReadySignal.roomCode !== created.roomCode ||
    peerReadySignal.signal.kind !== "peerReady" ||
    !peerReadySignal.signal.ready
  ) {
    throw new Error(`P2P peer-ready signal was not relayed to the peer: ${JSON.stringify(peerReadySignal)}`);
  }

  first.send("reliable", { type: "p2pSignal", signal: { kind: "offer", sdp: "v=0\r\no=curveball-host 1 1 IN IP4 127.0.0.1" } });
  const offerSignal = await second.waitFor(
    (message) => message.type === "p2pSignal" && message.fromPlayerIndex === 0 && message.signal.kind === "offer",
    "offer signal",
  );
  if (offerSignal.type !== "p2pSignal" || offerSignal.signal.kind !== "offer" || !offerSignal.signal.sdp.includes("curveball-host")) {
    throw new Error(`P2P offer signal was not relayed to the peer: ${JSON.stringify(offerSignal)}`);
  }

  second.send("reliable", { type: "p2pSignal", signal: { kind: "answer", sdp: "v=0\r\no=curveball-joiner 1 1 IN IP4 127.0.0.1" } });
  const answerSignal = await first.waitFor(
    (message) => message.type === "p2pSignal" && message.fromPlayerIndex === 1 && message.signal.kind === "answer",
    "answer signal",
  );
  if (answerSignal.type !== "p2pSignal" || answerSignal.signal.kind !== "answer" || !answerSignal.signal.sdp.includes("curveball-joiner")) {
    throw new Error(`P2P answer signal was not relayed to the peer: ${JSON.stringify(answerSignal)}`);
  }

  first.send("reliable", {
    type: "p2pSignal",
    signal: {
      kind: "iceCandidate",
      candidate: "candidate:1 1 udp 2122260223 192.0.2.10 54400 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "curve",
    },
  });
  const iceSignal = await second.waitFor(
    (message) => message.type === "p2pSignal" && message.fromPlayerIndex === 0 && message.signal.kind === "iceCandidate",
    "ICE candidate signal",
  );
  if (
    iceSignal.type !== "p2pSignal" ||
    iceSignal.signal.kind !== "iceCandidate" ||
    iceSignal.signal.sdpMid !== "0" ||
    iceSignal.signal.sdpMLineIndex !== 0 ||
    iceSignal.signal.usernameFragment !== "curve"
  ) {
    throw new Error(`P2P ICE candidate signal was not relayed to the peer: ${JSON.stringify(iceSignal)}`);
  }

  first.send("unreliableSequenced", {
    type: "input",
    tick: 1,
    input: {
      targetX: 1.4,
      targetY: -0.6,
      pointerActive: true,
      actionPressed: true,
    },
  });
  second.send("unreliableSequenced", {
    type: "input",
    tick: 1,
    input: {
      targetX: -1.2,
      targetY: 0.5,
      pointerActive: true,
      actionPressed: false,
    },
  });

  const serveEvents = await first.waitFor(
    (message) => message.type === "events" && message.events.some((event) => event.type === "serve"),
    "serve event",
  );
  if (serveEvents.type !== "events") throw new Error("Unexpected serve event envelope.");
  if (serveEvents.model.state.serving || Math.abs(serveEvents.model.ball.vel.z) <= 0) {
    throw new Error(`Authoritative event did not carry the post-serve model: ${JSON.stringify(serveEvents.model)}`);
  }

  const paddleSample = await first.waitFor(
    (message) => message.type === "paddleSample" && message.paddles.length === 2,
    "paddle sample",
  );
  if (paddleSample.type !== "paddleSample") throw new Error("Unexpected paddle sample response.");
  const paddleSampleInterval = Math.max(1, Math.round(networkTickRate / paddleSampleRate));
  if (paddleSample.tick % paddleSampleInterval !== 0) {
    throw new Error(`Paddle sample tick ${paddleSample.tick} did not align to interval ${paddleSampleInterval}.`);
  }

  const snapshot = await first.waitFor(
    (message) => message.type === "snapshot" && !message.model.state.serving && Math.abs(message.model.ball.vel.z) > 0,
    "post-serve snapshot",
  );
  if (snapshot.type !== "snapshot") throw new Error("Unexpected snapshot response.");
  const snapshotInterval = Math.max(1, Math.round(networkTickRate / snapshotRate));
  if (snapshot.tick % snapshotInterval !== 0) {
    throw new Error(`Snapshot tick ${snapshot.tick} did not align to interval ${snapshotInterval}.`);
  }

  const requestedTarget = { x: 1.4, y: -0.6 };
  if (
    Math.abs(snapshot.model.player.target.x - requestedTarget.x) > 0.001 ||
    Math.abs(snapshot.model.player.target.y - requestedTarget.y) > 0.001
  ) {
    throw new Error(`Authoritative player target did not reach the simulation: ${JSON.stringify(snapshot.model.player.target)}`);
  }
  const initialTargetDistance = Math.hypot(requestedTarget.x, requestedTarget.y);
  const remainingTargetDistance = Math.hypot(
    requestedTarget.x - snapshot.model.player.pos.x,
    requestedTarget.y - snapshot.model.player.pos.y,
  );
  if (remainingTargetDistance >= initialTargetDistance - 0.05) {
    throw new Error(`Authoritative player paddle did not move toward its target: ${JSON.stringify(snapshot.model.player.pos)}`);
  }

  first.send("unreliableSequenced", {
    type: "input",
    tick: snapshot.tick + 1,
    input: {
      targetX: 999,
      targetY: -999,
      pointerActive: true,
      actionPressed: false,
    },
  });

  const validationSnapshot = await first.waitFor(
    (message) => message.type === "snapshot" && message.tick > snapshot.tick,
    "validated snapshot",
  );
  if (validationSnapshot.type !== "snapshot") throw new Error("Unexpected validation snapshot response.");
  const limit = arena.width / 2 - validationSnapshot.model.player.size / 2 - 0.08;
  if (Math.abs(validationSnapshot.model.player.target.x - limit) > 0.001 || Math.abs(validationSnapshot.model.player.target.y + limit) > 0.001) {
    throw new Error(`Server did not clamp impossible paddle target: ${JSON.stringify(validationSnapshot.model.player.target)}`);
  }
  const validationRoom = serverRoom(created.roomCode);
  if (validationRoom.audit.impossibleInputCount[0] < 1 || validationRoom.audit.suspiciousPacketCount < 1) {
    throw new Error(`Server audit did not count impossible input: ${JSON.stringify(validationRoom.audit)}`);
  }

  first.send("unreliableSequenced", {
    type: "input",
    tick: validationSnapshot.tick + 2,
    input: {
      targetX: 0,
      targetY: 0,
      pointerActive: true,
      actionPressed: true,
    },
  });
  first.send("unreliableSequenced", {
    type: "input",
    tick: validationSnapshot.tick + 3,
    input: {
      targetX: 0,
      targetY: 0,
      pointerActive: true,
      actionPressed: true,
    },
  });
  await wait(30);
  if (validationRoom.audit.actionSpamCount[0] < 1) {
    throw new Error(`Server audit did not count action spam: ${JSON.stringify(validationRoom.audit)}`);
  }

  second.close();
  await first.waitFor((message) => message.type === "playerDisconnected" && message.playerIndex === 1, "playerDisconnected");

  resumedSecond = new TestClient(url);
  await resumedSecond.waitForOpen();
  await resumedSecond.waitFor((message) => message.type === "hello", "resume hello");
  resumedSecond.send("reliable", {
    type: "resumeRoom",
    roomCode: created.roomCode,
    playerIndex: 1,
    reconnectToken: joined.reconnectToken,
  });
  const resumed = await resumedSecond.waitFor((message) => message.type === "roomResumed", "roomResumed");
  if (resumed.type !== "roomResumed" || resumed.playerIndex !== 1 || resumed.roomCode !== created.roomCode) {
    throw new Error(`Second client did not resume the original room: ${JSON.stringify(resumed)}`);
  }
  await first.waitFor(
    (message) => message.type === "roomReady" && message.tick >= validationSnapshot.tick,
    "first roomReady after resume",
  );
  await resumedSecond.waitFor(
    (message) => message.type === "roomReady" && message.tick >= validationSnapshot.tick,
    "second roomReady after resume",
  );

  const resumedRoom = serverRoom(created.roomCode);
  resumedRoom.simulation.state.winner = "MATCH WON";
  resumedRoom.simulation.state.serving = true;
  first.send("reliable", { type: "requestRematch" });
  const firstRematchRequest = await first.waitFor(
    (message) => message.type === "rematchRequested" && message.roomCode === created.roomCode && message.playerIndex === 0,
    "first rematch request",
  );
  if (firstRematchRequest.type !== "rematchRequested") throw new Error("Unexpected first rematch request response.");
  resumedSecond.send("reliable", { type: "requestRematch" });
  const rematchStarted = await first.waitFor(
    (message) => message.type === "rematchStarted" && message.roomCode === created.roomCode,
    "rematch started",
  );
  if (
    rematchStarted.type !== "rematchStarted" ||
    rematchStarted.matchId === created.matchId ||
    rematchStarted.model.state.winner ||
    rematchStarted.model.state.playerScore !== 0 ||
    rematchStarted.model.state.botScore !== 0 ||
    !rematchStarted.events.some((event) => event.type === "ballReset")
  ) {
    throw new Error(`Explicit rematch did not reset the match: ${JSON.stringify(rematchStarted)}`);
  }
  await resumedSecond.waitFor(
    (message) => message.type === "rematchStarted" && message.roomCode === created.roomCode,
    "resumed player rematch started",
  );

  resumedSecond.send("reliable", { type: "leaveRoom" });
  const forfeitEvents = await first.waitFor(
    (message) =>
      message.type === "events" &&
      message.roomCode === created.roomCode &&
      message.events.some((event) => event.type === "matchEnd" && event.winner === 0 && event.reason === "forfeit"),
    "intentional leave forfeit",
  );
  if (
    forfeitEvents.type !== "events" ||
    forfeitEvents.model.state.winner !== "MATCH WON" ||
    !forfeitEvents.model.state.serving
  ) {
    throw new Error(`Intentional leave did not end the active match by forfeit: ${JSON.stringify(forfeitEvents)}`);
  }
  await first.waitFor(
    (message) => message.type === "playerLeft" && message.playerIndex === 1,
    "intentional leave",
  );

  p2pHost = new TestClient(url);
  p2pGuest = new TestClient(url);
  await p2pHost.waitForOpen();
  await p2pHost.waitFor((message) => message.type === "hello", "P2P host hello");
  p2pHost.send("reliable", { type: "createRoom" });
  const p2pCreated = await p2pHost.waitFor((message) => message.type === "roomCreated", "P2P roomCreated");
  if (p2pCreated.type !== "roomCreated") throw new Error("Unexpected P2P room creation response.");

  await p2pGuest.waitForOpen();
  await p2pGuest.waitFor((message) => message.type === "hello", "P2P guest hello");
  p2pGuest.send("reliable", { type: "joinRoom", roomCode: p2pCreated.roomCode });
  await p2pGuest.waitFor((message) => message.type === "roomJoined", "P2P roomJoined");
  await p2pHost.waitFor((message) => message.type === "roomReady" && message.roomCode === p2pCreated.roomCode, "P2P host roomReady");
  await p2pGuest.waitFor((message) => message.type === "roomReady" && message.roomCode === p2pCreated.roomCode, "P2P guest roomReady");

  p2pHost.send("reliable", { type: "p2pDirectReady", ready: true });
  p2pHost.send("unreliableSequenced", {
    type: "input",
    tick: 1,
    input: {
      targetX: 1.1,
      targetY: 0.4,
      pointerActive: true,
      actionPressed: true,
    },
  });
  const singlePeerServe = await p2pHost.waitFor(
    (message) => message.type === "events" && message.roomCode === p2pCreated.roomCode && message.events.some((event) => event.type === "serve"),
    "single-peer direct-ready should not stop server authority",
  );
  if (singlePeerServe.type !== "events" || singlePeerServe.model.state.serving || Math.abs(singlePeerServe.model.ball.vel.z) <= 0) {
    throw new Error(`Server authority stopped before both P2P peers were ready: ${JSON.stringify(singlePeerServe)}`);
  }

  p2pGuest.send("reliable", { type: "p2pDirectReady", ready: true });
  const p2pStarted = await p2pHost.waitFor(
    (message) => message.type === "p2pDirectStarted" && message.roomCode === p2pCreated.roomCode,
    "P2P direct started",
  );
  if (p2pStarted.type !== "p2pDirectStarted") throw new Error("Unexpected P2P direct-start response.");
  await p2pGuest.waitFor(
    (message) => message.type === "p2pDirectStarted" && message.roomCode === p2pCreated.roomCode,
    "P2P guest direct started",
  );

  const gameplayBeforeDirectInput = p2pHost.countMessages(
    (message) => message.type === "events" || message.type === "snapshot" || message.type === "paddleSample",
  );
  p2pHost.send("unreliableSequenced", {
    type: "input",
    tick: p2pStarted.tick + 1,
    input: {
      targetX: -2,
      targetY: 2,
      pointerActive: true,
      actionPressed: true,
    },
  });
  p2pGuest.send("unreliableSequenced", {
    type: "input",
    tick: p2pStarted.tick + 1,
    input: {
      targetX: 2,
      targetY: -2,
      pointerActive: true,
      actionPressed: true,
    },
  });
  await wait(180);
  const gameplayAfterDirectInput = p2pHost.countMessages(
    (message) => message.type === "events" || message.type === "snapshot" || message.type === "paddleSample",
  );
  if (gameplayAfterDirectInput !== gameplayBeforeDirectInput) {
    throw new Error("Server continued sending authoritative gameplay messages after both peers entered P2P direct mode.");
  }

  p2pHost.send("reliable", { type: "p2pSignal", signal: { kind: "peerReady", ready: false } });
  await p2pGuest.waitFor(
    (message) => message.type === "p2pSignal" && message.roomCode === p2pCreated.roomCode && message.signal.kind === "peerReady" && !message.signal.ready,
    "P2P signaling after direct start",
  );

  matchFirst = new TestClient(url);
  matchSecond = new TestClient(url);
  await matchFirst.waitForOpen();
  await matchSecond.waitForOpen();
  await matchFirst.waitFor((message) => message.type === "hello", "first matchmaking hello");
  await matchSecond.waitFor((message) => message.type === "hello", "second matchmaking hello");
  matchFirst.send("reliable", { type: "joinMatchmaking" });
  await matchFirst.waitFor((message) => message.type === "matchmakingQueued", "matchmaking queued");
  matchSecond.send("reliable", { type: "joinMatchmaking" });
  const matchCreated = await matchFirst.waitFor((message) => message.type === "roomCreated", "matchmaking room created");
  const matchJoined = await matchSecond.waitFor((message) => message.type === "roomJoined", "matchmaking room joined");
  if (
    matchCreated.type !== "roomCreated" ||
    matchJoined.type !== "roomJoined" ||
    matchCreated.roomCode !== matchJoined.roomCode ||
    matchCreated.playerIndex !== 0 ||
    matchJoined.playerIndex !== 1
  ) {
    throw new Error(`Matchmaking did not pair clients into one room: ${JSON.stringify({ matchCreated, matchJoined })}`);
  }
  await matchFirst.waitFor((message) => message.type === "roomReady" && message.roomCode === matchCreated.roomCode, "matchmaking first ready");
  await matchSecond.waitFor((message) => message.type === "roomReady" && message.roomCode === matchCreated.roomCode, "matchmaking second ready");

  rankedFirst = new TestClient(url);
  rankedSecond = new TestClient(url);
  await rankedFirst.waitForOpen();
  await rankedSecond.waitForOpen();
  await rankedFirst.waitFor((message) => message.type === "hello", "first ranked hello");
  await rankedSecond.waitFor((message) => message.type === "hello", "second ranked hello");

  rankedFirst.send("reliable", { type: "joinRanked" });
  const firstRankedProfile = await rankedFirst.waitFor((message) => message.type === "rankedProfile", "first ranked profile");
  if (firstRankedProfile.type !== "rankedProfile" || firstRankedProfile.profile.rating !== 1000 || !firstRankedProfile.profileToken.startsWith("ranked_token_")) {
    throw new Error(`First ranked client did not receive a server-owned profile: ${JSON.stringify(firstRankedProfile)}`);
  }
  const firstRankedQueued = await rankedFirst.waitFor((message) => message.type === "rankedQueued", "first ranked queued");
  if (firstRankedQueued.type !== "rankedQueued" || firstRankedQueued.profile.profileId !== firstRankedProfile.profile.profileId) {
    throw new Error(`Ranked queue did not echo the authoritative profile: ${JSON.stringify(firstRankedQueued)}`);
  }

  rankedSecond.send("reliable", { type: "joinRanked" });
  const secondRankedProfile = await rankedSecond.waitFor((message) => message.type === "rankedProfile", "second ranked profile");
  if (secondRankedProfile.type !== "rankedProfile" || secondRankedProfile.profile.rating !== 1000) {
    throw new Error(`Second ranked client did not receive a server-owned profile: ${JSON.stringify(secondRankedProfile)}`);
  }
  const rankedCreated = await rankedFirst.waitFor((message) => message.type === "roomCreated", "ranked room created");
  const rankedJoined = await rankedSecond.waitFor((message) => message.type === "roomJoined", "ranked room joined");
  if (
    rankedCreated.type !== "roomCreated" ||
    rankedJoined.type !== "roomJoined" ||
    rankedCreated.roomCode !== rankedJoined.roomCode ||
    rankedCreated.playerIndex !== 0 ||
    rankedJoined.playerIndex !== 1
  ) {
    throw new Error(`Ranked matchmaking did not create a two-player authoritative room: ${JSON.stringify({ rankedCreated, rankedJoined })}`);
  }
  await rankedFirst.waitFor((message) => message.type === "roomReady" && message.roomCode === rankedCreated.roomCode, "ranked first ready");
  await rankedSecond.waitFor((message) => message.type === "roomReady" && message.roomCode === rankedCreated.roomCode, "ranked second ready");

  const rankedRoom = serverRoom(rankedCreated.roomCode);
  if (rankedRoom.mode !== "ranked") {
    throw new Error(`Ranked matchmaking produced a non-ranked room: ${JSON.stringify({ mode: rankedRoom.mode })}`);
  }
  rankedFirst.send("reliable", { type: "p2pDirectReady", ready: true });
  const rankedP2PError = await rankedFirst.waitFor(
    (message) => message.type === "error" && message.code === "p2p_unavailable",
    "ranked P2P rejection",
  );
  if (rankedP2PError.type !== "error") {
    throw new Error(`Ranked room did not reject P2P direct mode: ${JSON.stringify(rankedP2PError)}`);
  }

  (server as unknown as { forfeitMatch: (room: unknown, forfeitingPlayer: 1, reason: "intentional_leave") => void }).forfeitMatch(
    rankedRoom,
    1,
    "intentional_leave",
  );
  const rankedWinnerResult = await rankedFirst.waitFor(
    (message) => message.type === "rankedResult" && message.roomCode === rankedCreated.roomCode,
    "ranked winner rating result",
  );
  const rankedLoserResult = await rankedSecond.waitFor(
    (message) => message.type === "rankedResult" && message.roomCode === rankedCreated.roomCode,
    "ranked loser rating result",
  );
  if (
    rankedWinnerResult.type !== "rankedResult" ||
    rankedLoserResult.type !== "rankedResult" ||
    rankedWinnerResult.result.outcome !== "win" ||
    rankedLoserResult.result.outcome !== "loss" ||
    rankedWinnerResult.result.ratingDelta <= 0 ||
    rankedLoserResult.result.ratingDelta >= 0 ||
    rankedWinnerResult.result.profile.rating <= firstRankedProfile.profile.rating ||
    rankedLoserResult.result.profile.rating >= secondRankedProfile.profile.rating
  ) {
    throw new Error(`Ranked authoritative results were not applied correctly: ${JSON.stringify({ rankedWinnerResult, rankedLoserResult })}`);
  }

  const persistedRanked = JSON.parse(await readFile(rankedProfilesPath, "utf8")) as {
    profiles?: Array<{ token?: string; profileId?: string; rating?: number; wins?: number; losses?: number }>;
  };
  const persistedWinner = persistedRanked.profiles?.find((profile) => profile.token === firstRankedProfile.profileToken);
  if (!persistedWinner || persistedWinner.rating !== rankedWinnerResult.result.profile.rating || persistedWinner.wins !== 1) {
    throw new Error(`Ranked profile was not persisted by the server: ${JSON.stringify({ persistedRanked, rankedWinnerResult })}`);
  }

  rankedReturning = new TestClient(url);
  await rankedReturning.waitForOpen();
  await rankedReturning.waitFor((message) => message.type === "hello", "returning ranked hello");
  rankedReturning.send("reliable", { type: "joinRanked", profileToken: firstRankedProfile.profileToken });
  const returningProfile = await rankedReturning.waitFor((message) => message.type === "rankedProfile", "returning ranked profile");
  if (
    returningProfile.type !== "rankedProfile" ||
    returningProfile.profile.profileId !== firstRankedProfile.profile.profileId ||
    returningProfile.profile.rating !== rankedWinnerResult.result.profile.rating ||
    returningProfile.profile.wins !== 1
  ) {
    throw new Error(`Server did not restore the ranked profile by token: ${JSON.stringify({ returningProfile, rankedWinnerResult })}`);
  }
  rankedReturning.send("reliable", { type: "requestRankedLeaderboard", limit: 5, profileToken: firstRankedProfile.profileToken });
  const rankedLeaderboard = await rankedReturning.waitFor((message) => message.type === "rankedLeaderboard", "ranked leaderboard");
  if (
    rankedLeaderboard.type !== "rankedLeaderboard" ||
    rankedLeaderboard.viewerProfileId !== firstRankedProfile.profile.profileId ||
    rankedLeaderboard.entries.length < 2 ||
    rankedLeaderboard.entries[0].profileId !== firstRankedProfile.profile.profileId ||
    rankedLeaderboard.entries[0].rank !== 1 ||
    rankedLeaderboard.entries[0].rating !== rankedWinnerResult.result.profile.rating ||
    rankedLeaderboard.entries[1].profileId !== secondRankedProfile.profile.profileId
  ) {
    throw new Error(`Server-ranked leaderboard was not sorted or viewer-aware: ${JSON.stringify({ rankedLeaderboard, rankedWinnerResult })}`);
  }

  botClient = new TestClient(url);
  await botClient.waitForOpen();
  const botHello = await botClient.waitFor((message) => message.type === "hello", "bot hello");
  if (botHello.type !== "hello" || botHello.tickRate !== networkTickRate) {
    throw new Error(`Unexpected bot-room hello payload: ${JSON.stringify(botHello)}`);
  }
  botClient.send("reliable", { type: "createBotRoom" });
  const botRoom = await botClient.waitFor((message) => message.type === "roomCreated", "bot roomCreated");
  if (botRoom.type !== "roomCreated") throw new Error("Unexpected bot room creation response.");
  const botSlot = botRoom.players.find((player) => player.index === 1);
  if (!botSlot || botSlot.kind !== "bot" || !botSlot.connected) {
    throw new Error(`Bot room did not claim player 1 as a connected bot: ${JSON.stringify(botRoom.players)}`);
  }
  await botClient.waitFor((message) => message.type === "roomReady" && message.roomCode === botRoom.roomCode, "bot roomReady");
  botClient.send("reliable", { type: "p2pSignal", signal: { kind: "peerReady", ready: true } });
  const botSignalError = await botClient.waitFor(
    (message) => message.type === "error" && message.code === "p2p_unavailable",
    "bot-room P2P unavailable error",
  );
  if (botSignalError.type !== "error" || botSignalError.code !== "p2p_unavailable") {
    throw new Error(`Bot rooms should reject P2P signaling: ${JSON.stringify(botSignalError)}`);
  }
  botClient.send("unreliableSequenced", {
    type: "input",
    tick: 1,
    input: {
      targetX: 0.7,
      targetY: -0.4,
      pointerActive: true,
      actionPressed: true,
    },
  });
  const botServe = await botClient.waitFor(
    (message) => message.type === "events" && message.roomCode === botRoom.roomCode && message.events.some((event) => event.type === "serve"),
    "bot-room serve event",
  );
  if (botServe.type !== "events" || botServe.model.state.serving || Math.abs(botServe.model.ball.vel.z) <= 0) {
    throw new Error(`Bot room did not serve through the authoritative simulation: ${JSON.stringify(botServe)}`);
  }
  await botClient.waitFor(
    (message) => message.type === "paddleSample" && message.roomCode === botRoom.roomCode && message.paddles.some((paddle) => paddle.index === 1),
    "bot-room paddle sample",
  );

  console.log(`Multiplayer rooms created, joined, signaled, served, validated, reconnected, rematched, left, and bot-tested.`);
} finally {
  first.close();
  second.close();
  resumedSecond?.close();
  botClient?.close();
  p2pHost?.close();
  p2pGuest?.close();
  matchFirst?.close();
  matchSecond?.close();
  rankedFirst?.close();
  rankedSecond?.close();
  rankedReturning?.close();
  await server.close();
  await rm(tempRoot, { recursive: true, force: true });
}
