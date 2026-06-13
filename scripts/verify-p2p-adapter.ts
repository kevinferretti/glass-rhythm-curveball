import {
  PeerConnectionAdapter,
  peerDataChannelOptions,
  selectedCandidatePairRttMs,
  type PeerConnectionStatus,
} from "../src/multiplayer/PeerConnectionAdapter";
import { GameSimulation } from "../src/game/GameSimulation";
import { HostAuthoritativeP2PRoom } from "../src/multiplayer/HostAuthoritativeP2PRoom";
import {
  makeEnvelope,
  networkTickRate,
  paddleSampleRate,
  snapshotRate,
  type NetworkEnvelope,
  type P2PSignal,
  type ServerMessage,
  type TransportChannel,
} from "../src/multiplayer/protocol";

type Listener = (event?: unknown) => void;

class FakeDataChannel {
  readonly label: string;
  readonly ordered: boolean;
  readonly maxRetransmits: number | null;
  readyState = "connecting";
  peer?: FakeDataChannel;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Listener[]>();

  constructor(label: string, options: RTCDataChannelInit = {}) {
    this.label = label;
    this.ordered = options.ordered ?? true;
    this.maxRetransmits = options.maxRetransmits ?? null;
  }

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string) {
    if (this.readyState !== "open") throw new Error(`Cannot send on ${this.label} while ${this.readyState}.`);
    this.sent.push(data);
    this.peer?.dispatch("message", { data });
  }

  open() {
    this.readyState = "open";
    this.dispatch("open", {});
  }

  close() {
    this.readyState = "closed";
    this.dispatch("close", {});
  }

  link(peer: FakeDataChannel) {
    this.peer = peer;
    peer.peer = this;
  }

  dispatch(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

class FakePeerConnection {
  connectionState: PeerConnectionStatus = "new";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  readonly createdChannels: Array<{ label: string; options: RTCDataChannelInit; channel: FakeDataChannel }> = [];
  readonly iceCandidates: RTCIceCandidateInit[] = [];
  readonly stats = new Map<string, unknown>([
    [
      "selected-pair",
      {
        type: "candidate-pair",
        state: "succeeded",
        selected: true,
        currentRoundTripTime: 0.027,
      },
    ],
  ]);
  private readonly listeners = new Map<string, Listener[]>();

  constructor(private readonly name: string) {}

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  createDataChannel(label: string, options: RTCDataChannelInit = {}) {
    const channel = new FakeDataChannel(label, options);
    this.createdChannels.push({ label, options, channel });
    return channel as unknown as RTCDataChannel;
  }

  async createOffer() {
    return { type: "offer", sdp: `v=0\r\no=${this.name}-offer 1 1 IN IP4 127.0.0.1` } satisfies RTCSessionDescriptionInit;
  }

  async createAnswer() {
    return { type: "answer", sdp: `v=0\r\no=${this.name}-answer 1 1 IN IP4 127.0.0.1` } satisfies RTCSessionDescriptionInit;
  }

  async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.localDescription = description;
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.remoteDescription = description;
  }

  async addIceCandidate(candidate: RTCIceCandidateInit) {
    this.iceCandidates.push(candidate);
  }

  async getStats() {
    return this.stats;
  }

  close() {
    this.connectionState = "closed";
    this.dispatch("connectionstatechange", {});
  }

  receiveDataChannel(channel: FakeDataChannel) {
    this.dispatch("datachannel", { channel });
  }

  emitIceCandidate(candidate: RTCIceCandidateInit) {
    this.dispatch("icecandidate", {
      candidate: {
        toJSON: () => candidate,
      },
    });
  }

  dispatch(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertChannelOptions(fakePeer: FakePeerConnection) {
  const reliable = fakePeer.createdChannels.find((channel) => channel.label === "reliable");
  const unreliable = fakePeer.createdChannels.find((channel) => channel.label === "unreliableSequenced");

  assert(reliable, "Offerer did not create the reliable data channel.");
  assert(unreliable, "Offerer did not create the unreliable/sequenced data channel.");
  assert(reliable.options.ordered === peerDataChannelOptions.reliable.ordered, "Reliable channel must be ordered.");
  assert(unreliable.options.ordered === false, "Unreliable/sequenced channel must be unordered.");
  assert(unreliable.options.maxRetransmits === 0, "Unreliable/sequenced channel must disable retransmits.");
}

async function verifyOffererChannels() {
  const fakePeer = new FakePeerConnection("offerer");
  const signals: P2PSignal[] = [];
  const messages: Array<{ channel: TransportChannel; envelope: NetworkEnvelope<unknown> }> = [];
  const opened: TransportChannel[] = [];

  const adapter = new PeerConnectionAdapter({
    role: "offerer",
    peerConnection: fakePeer as unknown as RTCPeerConnection,
    onSignal: (signal) => signals.push(signal),
    onMessage: (channel, envelope) => messages.push({ channel, envelope }),
    onChannelOpen: (channel) => opened.push(channel),
  });

  assertChannelOptions(fakePeer);

  const reliable = fakePeer.createdChannels.find((channel) => channel.label === "reliable")?.channel;
  const unreliable = fakePeer.createdChannels.find((channel) => channel.label === "unreliableSequenced")?.channel;
  assert(reliable && unreliable, "Offerer channels were not available for verification.");

  const remoteReliable = new FakeDataChannel("reliable");
  const remoteUnreliable = new FakeDataChannel("unreliableSequenced", { ordered: false, maxRetransmits: 0 });
  reliable.link(remoteReliable);
  unreliable.link(remoteUnreliable);

  const remoteReliableMessages: NetworkEnvelope<unknown>[] = [];
  remoteReliable.addEventListener("message", (event) => {
    remoteReliableMessages.push(JSON.parse((event as MessageEvent<string>).data) as NetworkEnvelope<unknown>);
  });

  reliable.open();
  unreliable.open();
  remoteReliable.open();
  remoteUnreliable.open();

  assert(opened.includes("reliable") && opened.includes("unreliableSequenced"), "Adapter did not report both channel-open events.");
  assert(signals.some((signal) => signal.kind === "peerReady" && signal.ready), "Adapter did not emit peerReady after both channels opened.");
  assert(adapter.isLocallyReady, "Adapter did not mark local channels ready.");

  adapter.sendMessage("reliable", { type: "authoritativeEvent", tick: 10 });
  assert(remoteReliableMessages.length === 1, "Reliable data message did not reach the remote channel.");
  assert(remoteReliableMessages[0].channel === "reliable", "Reliable data message used the wrong envelope channel.");

  remoteUnreliable.send(JSON.stringify(makeEnvelope("unreliableSequenced", 7, { type: "input", tick: 7 })));
  remoteUnreliable.send(JSON.stringify(makeEnvelope("unreliableSequenced", 6, { type: "input", tick: 6 })));
  remoteUnreliable.send(JSON.stringify(makeEnvelope("unreliableSequenced", 8, { type: "input", tick: 8 })));

  assert(messages.length === 2, `Expected stale unreliable message to be dropped, got ${messages.length} messages.`);
  assert(messages[0].envelope.sequence === 7 && messages[1].envelope.sequence === 8, "Unreliable sequencing was not preserved.");
}

async function verifyAnswererChannels() {
  const fakePeer = new FakePeerConnection("answerer");
  const signals: P2PSignal[] = [];
  const closed: TransportChannel[] = [];
  const adapter = new PeerConnectionAdapter({
    role: "answerer",
    peerConnection: fakePeer as unknown as RTCPeerConnection,
    onSignal: (signal) => signals.push(signal),
    onChannelClose: (channel) => closed.push(channel),
  });

  assert(fakePeer.createdChannels.length === 0, "Answerer should wait for remotely-created data channels.");

  const unknown = new FakeDataChannel("unexpected");
  fakePeer.receiveDataChannel(unknown);
  assert(unknown.readyState === "closed", "Answerer should close unexpected data channels.");

  const reliable = new FakeDataChannel("reliable");
  const unreliable = new FakeDataChannel("unreliableSequenced", { ordered: false, maxRetransmits: 0 });
  fakePeer.receiveDataChannel(reliable);
  fakePeer.receiveDataChannel(unreliable);

  reliable.open();
  unreliable.open();
  assert(adapter.getDataChannelState("reliable") === "open", "Answerer did not attach the reliable channel.");
  assert(adapter.getDataChannelState("unreliableSequenced") === "open", "Answerer did not attach the unreliable channel.");
  assert(signals.some((signal) => signal.kind === "peerReady" && signal.ready), "Answerer did not emit peerReady after channel attach.");

  reliable.close();
  assert(closed.includes("reliable"), "Answerer did not report channel close.");
  assert(signals.some((signal) => signal.kind === "peerReady" && !signal.ready), "Answerer did not emit peerReady false after channel close.");
}

async function verifySignaling() {
  const offerPeer = new FakePeerConnection("host");
  const answerPeer = new FakePeerConnection("guest");
  const offerSignals: P2PSignal[] = [];
  const answerSignals: P2PSignal[] = [];
  const remoteReadiness: boolean[] = [];

  const offerer = new PeerConnectionAdapter({
    role: "offerer",
    peerConnection: offerPeer as unknown as RTCPeerConnection,
    onSignal: (signal) => offerSignals.push(signal),
    onPeerReady: (ready) => remoteReadiness.push(ready),
  });
  const answerer = new PeerConnectionAdapter({
    role: "answerer",
    peerConnection: answerPeer as unknown as RTCPeerConnection,
    onSignal: (signal) => answerSignals.push(signal),
  });

  await offerer.createOffer();
  const offer = offerSignals.find((signal) => signal.kind === "offer");
  assert(offer?.kind === "offer" && offer.sdp.includes("host-offer"), "Offerer did not emit an SDP offer.");

  await answerer.acceptSignal(offer);
  const answer = answerSignals.find((signal) => signal.kind === "answer");
  assert(answer?.kind === "answer" && answer.sdp.includes("guest-answer"), "Answerer did not emit an SDP answer.");
  assert(answerPeer.remoteDescription?.type === "offer", "Answerer did not install the remote offer.");

  await offerer.acceptSignal(answer);
  assert(offerPeer.remoteDescription?.type === "answer", "Offerer did not install the remote answer.");

  offerPeer.emitIceCandidate({
    candidate: "candidate:1 1 udp 2122260223 192.0.2.10 54400 typ host",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "curve",
  } as RTCIceCandidateInit);
  const ice = offerSignals.find((signal) => signal.kind === "iceCandidate");
  assert(ice?.kind === "iceCandidate" && ice.usernameFragment === "curve", "Adapter did not serialize ICE candidates.");

  await answerer.acceptSignal(ice);
  assert(answerPeer.iceCandidates.length === 1, "Answerer did not install the remote ICE candidate.");

  await offerer.acceptSignal({ kind: "peerReady", ready: true });
  assert(offerer.isRemoteReady && remoteReadiness[0] === true, "Adapter did not record remote peer readiness.");

  const rttMs = await offerer.getSelectedCandidatePairRttMs();
  assert(rttMs === 27, `Adapter did not expose selected candidate-pair RTT: ${rttMs}`);
  assert(selectedCandidatePairRttMs(offerPeer.stats) === 27, "Candidate-pair RTT helper did not read selected stats.");
}

function verifyHostAuthoritativeRoom() {
  const simulation = new GameSimulation();
  simulation.resetBall();
  const sent: Array<{ channel: TransportChannel; message: ServerMessage }> = [];
  const room = new HostAuthoritativeP2PRoom({
    simulation,
    roomCode: "P2P01",
    matchId: "match_verify",
    players: [
      { index: 0, connected: true, kind: "human" },
      { index: 1, connected: true, kind: "human" },
    ],
    startTick: 0,
    send: (channel, message) => sent.push({ channel, message }),
    now: () => 10_000 + room.currentTick,
  });

  room.announceReady();
  const ready = sent.find((entry) => entry.message.type === "roomReady");
  assert(ready?.channel === "reliable", "P2P host did not announce direct room readiness reliably.");

  room.receiveMessage({
    type: "input",
    tick: 0,
    input: {
      targetX: -1.2,
      targetY: 0.5,
      pointerActive: true,
      actionPressed: false,
    },
  });

  const fixedDt = 1 / networkTickRate;
  const snapshotInterval = Math.max(1, Math.round(networkTickRate / snapshotRate));
  for (let tick = 0; tick < snapshotInterval; tick += 1) {
    room.updateFixed(fixedDt, {
      targetX: 1.4,
      targetY: -0.6,
      pointerActive: true,
      actionPressed: tick === 0,
    });
  }

  const serveEvents = sent.find((entry) => entry.message.type === "events" && entry.message.events.some((event) => event.type === "serve"));
  assert(serveEvents?.channel === "reliable", "P2P host did not send serve events reliably.");
  if (serveEvents.message.type !== "events" || serveEvents.message.model.state.serving || Math.abs(serveEvents.message.model.ball.vel.z) <= 0) {
    throw new Error(`P2P host event did not carry the post-serve authoritative model: ${JSON.stringify(serveEvents?.message)}`);
  }

  const paddleSampleInterval = Math.max(1, Math.round(networkTickRate / paddleSampleRate));
  const paddleSample = sent.find((entry) => entry.message.type === "paddleSample");
  assert(paddleSample?.channel === "unreliableSequenced", "P2P host did not send paddle samples over the unreliable channel.");
  if (paddleSample.message.type !== "paddleSample" || paddleSample.message.tick % paddleSampleInterval !== 0) {
    throw new Error(`P2P host paddle sample did not align to cadence: ${JSON.stringify(paddleSample?.message)}`);
  }

  const snapshot = sent.find((entry) => entry.message.type === "snapshot");
  assert(snapshot?.channel === "unreliableSequenced", "P2P host did not send snapshots over the unreliable channel.");
  if (snapshot.message.type !== "snapshot" || snapshot.message.tick % snapshotInterval !== 0) {
    throw new Error(`P2P host snapshot did not align to cadence: ${JSON.stringify(snapshot?.message)}`);
  }
  if (snapshot.message.type === "snapshot" && Math.abs(snapshot.message.model.bot.target.x + 1.2) > 0.001) {
    throw new Error(`P2P host did not apply the peer input target: ${JSON.stringify(snapshot.message.model.bot.target)}`);
  }
}

await verifyOffererChannels();
await verifyAnswererChannels();
await verifySignaling();
verifyHostAuthoritativeRoom();

console.log("P2P adapter and host-authoritative direct room signaled, opened channels, routed data, and emitted authoritative state.");
