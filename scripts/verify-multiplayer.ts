import WebSocket from "ws";

import { CurveballRoomServer } from "../server/RoomServer";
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

  constructor(url: string) {
    this.socket = new WebSocket(url);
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

  send(channel: TransportChannel, message: ClientMessage) {
    this.socket.send(JSON.stringify(makeEnvelope(channel, this.sequence, message)));
    this.sequence += 1;
  }

  close() {
    this.socket.close();
  }
}

const server = new CurveballRoomServer();
const { port } = await server.listen({ host: "127.0.0.1", port: 0 });
const url = `ws://127.0.0.1:${port}/multiplayer`;

const first = new TestClient(url);
const second = new TestClient(url);

try {
  await first.waitForOpen();
  const firstHello = await first.waitFor((message) => message.type === "hello", "first hello");
  if (firstHello.type !== "hello" || firstHello.tickRate !== networkTickRate || firstHello.paddleSampleRate !== paddleSampleRate || firstHello.snapshotRate !== snapshotRate) {
    throw new Error(`Unexpected hello payload: ${JSON.stringify(firstHello)}`);
  }
  first.send("reliable", { type: "createRoom" });
  const created = await first.waitFor((message) => message.type === "roomCreated", "roomCreated");
  if (created.type !== "roomCreated") throw new Error("Unexpected room creation response.");

  await second.waitForOpen();
  await second.waitFor((message) => message.type === "hello", "second hello");
  second.send("reliable", { type: "joinRoom", roomCode: created.roomCode });
  const joined = await second.waitFor((message) => message.type === "roomJoined", "roomJoined");
  if (joined.type !== "roomJoined" || joined.playerIndex !== 1) {
    throw new Error(`Second client did not join as player 1: ${JSON.stringify(joined)}`);
  }

  await first.waitFor((message) => message.type === "roomReady", "first roomReady");
  await second.waitFor((message) => message.type === "roomReady", "second roomReady");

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

  const playerMoved = Math.abs(snapshot.model.player.pos.x - 1.4) < 0.001 && Math.abs(snapshot.model.player.pos.y + 0.6) < 0.001;
  if (!playerMoved) {
    throw new Error(`Authoritative player input did not reach the simulation: ${JSON.stringify(snapshot.model.player.pos)}`);
  }

  console.log(`Multiplayer room ${created.roomCode} created, joined, served, and synchronized.`);
} finally {
  first.close();
  second.close();
  await server.close();
}
