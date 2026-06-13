import {
  makeEnvelope,
  protocolVersion,
  type NetworkEnvelope,
  type P2PSignal,
  type TransportChannel,
} from "./protocol";

export type PeerConnectionRole = "offerer" | "answerer";
export type PeerConnectionStatus = "new" | "connecting" | "connected" | "disconnected" | "failed" | "closed";
export type PeerDataChannelState = RTCDataChannelState | "missing";

export const peerDataChannelLabels = {
  reliable: "reliable",
  unreliableSequenced: "unreliableSequenced",
} as const satisfies Record<TransportChannel, TransportChannel>;

export const peerDataChannelOptions = {
  reliable: { ordered: true },
  unreliableSequenced: { ordered: false, maxRetransmits: 0 },
} as const satisfies Record<TransportChannel, RTCDataChannelInit>;

type PeerConnectionLike = Pick<
  RTCPeerConnection,
  | "addEventListener"
  | "addIceCandidate"
  | "close"
  | "connectionState"
  | "createAnswer"
  | "createDataChannel"
  | "createOffer"
  | "localDescription"
  | "remoteDescription"
  | "setLocalDescription"
  | "setRemoteDescription"
> & {
  getStats?: RTCPeerConnection["getStats"];
};

type CandidatePairStatsLike = {
  type?: string;
  currentRoundTripTime?: number;
  nominated?: boolean;
  selected?: boolean;
  state?: string;
};

type StatsReportLike = {
  forEach(callback: (entry: CandidatePairStatsLike) => void): void;
};

export type PeerConnectionAdapterOptions<TInboundMessage = unknown> = {
  role: PeerConnectionRole;
  configuration?: RTCConfiguration;
  peerConnection?: PeerConnectionLike;
  onSignal?: (signal: P2PSignal) => void;
  onMessage?: (channel: TransportChannel, envelope: NetworkEnvelope<TInboundMessage>) => void;
  onPeerReady?: (ready: boolean) => void;
  onChannelOpen?: (channel: TransportChannel) => void;
  onChannelClose?: (channel: TransportChannel) => void;
  onStatusChange?: (status: PeerConnectionStatus) => void;
  onError?: (error: Error) => void;
};

const orderedChannels: readonly TransportChannel[] = ["reliable", "unreliableSequenced"];

function isTransportChannel(value: string): value is TransportChannel {
  return value === "reliable" || value === "unreliableSequenced";
}

function serializeIceCandidate(candidate: RTCIceCandidate): P2PSignal | undefined {
  const json = typeof candidate.toJSON === "function" ? candidate.toJSON() : candidate;
  const usernameFragment = (json as RTCIceCandidateInit & { usernameFragment?: string | null }).usernameFragment;
  const candidateText = json.candidate || candidate.candidate;
  if (!candidateText) return undefined;
  return {
    kind: "iceCandidate",
    candidate: candidateText,
    sdpMid: json.sdpMid ?? null,
    sdpMLineIndex: json.sdpMLineIndex ?? null,
    usernameFragment: usernameFragment ?? null,
  };
}

function signalToIceCandidateInit(signal: Extract<P2PSignal, { kind: "iceCandidate" }>): RTCIceCandidateInit {
  return {
    candidate: signal.candidate,
    sdpMid: signal.sdpMid ?? null,
    sdpMLineIndex: signal.sdpMLineIndex ?? null,
    usernameFragment: signal.usernameFragment ?? null,
  } as RTCIceCandidateInit;
}

export function selectedCandidatePairRttMs(stats: StatsReportLike): number | undefined {
  let selectedRttMs: number | undefined;
  let fallbackRttMs: number | undefined;

  stats.forEach((entry) => {
    if (entry.type !== "candidate-pair" || typeof entry.currentRoundTripTime !== "number") return;

    const rttMs = Math.round(entry.currentRoundTripTime * 1000);
    if (entry.selected || (entry.nominated && entry.state === "succeeded")) {
      selectedRttMs = rttMs;
      return;
    }

    if (fallbackRttMs === undefined && entry.state === "succeeded") {
      fallbackRttMs = rttMs;
    }
  });

  return selectedRttMs ?? fallbackRttMs;
}

export class PeerConnectionAdapter<TInboundMessage = unknown, TOutboundMessage = unknown> {
  private readonly connection: PeerConnectionLike;
  private readonly channels = new Map<TransportChannel, RTCDataChannel>();
  private readonly inboundUnreliableSequences = new Map<TransportChannel, number>();
  private sequence = 0;
  private localReady = false;
  private remoteReady = false;

  constructor(private readonly options: PeerConnectionAdapterOptions<TInboundMessage>) {
    this.connection = options.peerConnection ?? new RTCPeerConnection(options.configuration);
    this.installConnectionHandlers();

    if (options.role === "offerer") {
      this.createLocalChannels();
    }
  }

  get status(): PeerConnectionStatus {
    return this.connection.connectionState;
  }

  get isReady() {
    return this.localReady && this.remoteReady;
  }

  get isLocallyReady() {
    return this.localReady;
  }

  get isRemoteReady() {
    return this.remoteReady;
  }

  getDataChannelState(channel: TransportChannel): PeerDataChannelState {
    return this.channels.get(channel)?.readyState ?? "missing";
  }

  async getSelectedCandidatePairRttMs() {
    if (!this.connection.getStats) return undefined;
    const stats = await this.connection.getStats();
    return selectedCandidatePairRttMs(stats as unknown as StatsReportLike);
  }

  async createOffer() {
    if (this.options.role !== "offerer") {
      throw new Error("Only the offerer can create a P2P offer.");
    }

    const offer = await this.connection.createOffer();
    await this.connection.setLocalDescription(offer);
    const localDescription = this.connection.localDescription ?? offer;
    if (!localDescription.sdp) throw new Error("Created P2P offer without SDP.");
    this.options.onSignal?.({ kind: "offer", sdp: localDescription.sdp });
  }

  async acceptSignal(signal: P2PSignal) {
    if (signal.kind === "offer") {
      await this.acceptOffer(signal.sdp);
      return;
    }

    if (signal.kind === "answer") {
      await this.connection.setRemoteDescription({ type: "answer", sdp: signal.sdp });
      return;
    }

    if (signal.kind === "iceCandidate") {
      await this.connection.addIceCandidate(signalToIceCandidateInit(signal));
      return;
    }

    this.remoteReady = signal.ready;
    this.options.onPeerReady?.(signal.ready);
  }

  sendMessage(channel: TransportChannel, message: TOutboundMessage) {
    const envelope = makeEnvelope(channel, this.sequence, message);
    this.sequence += 1;
    this.sendEnvelope(envelope);
  }

  sendEnvelope(envelope: NetworkEnvelope<TOutboundMessage>) {
    const channel = this.channels.get(envelope.channel);
    if (!channel) throw new Error(`P2P ${envelope.channel} data channel has not been created.`);
    if (channel.readyState !== "open") {
      throw new Error(`P2P ${envelope.channel} data channel is ${channel.readyState}.`);
    }
    channel.send(JSON.stringify(envelope));
  }

  close() {
    for (const channel of this.channels.values()) {
      if (channel.readyState !== "closed") channel.close();
    }
    this.connection.close();
  }

  private async acceptOffer(sdp: string) {
    if (this.options.role !== "answerer") {
      throw new Error("Only the answerer can accept a P2P offer.");
    }

    await this.connection.setRemoteDescription({ type: "offer", sdp });
    const answer = await this.connection.createAnswer();
    await this.connection.setLocalDescription(answer);
    const localDescription = this.connection.localDescription ?? answer;
    if (!localDescription.sdp) throw new Error("Created P2P answer without SDP.");
    this.options.onSignal?.({ kind: "answer", sdp: localDescription.sdp });
  }

  private installConnectionHandlers() {
    this.connection.addEventListener("icecandidate", (event) => {
      const candidate = (event as RTCPeerConnectionIceEvent).candidate;
      const signal = candidate ? serializeIceCandidate(candidate) : undefined;
      if (signal) this.options.onSignal?.(signal);
    });

    this.connection.addEventListener("connectionstatechange", () => {
      this.options.onStatusChange?.(this.connection.connectionState);
    });

    this.connection.addEventListener("datachannel", (event) => {
      const channel = (event as RTCDataChannelEvent).channel;
      this.attachRemoteChannel(channel);
    });
  }

  private createLocalChannels() {
    for (const label of orderedChannels) {
      const channel = this.connection.createDataChannel(label, peerDataChannelOptions[label]);
      this.attachChannel(label, channel);
    }
  }

  private attachRemoteChannel(channel: RTCDataChannel) {
    if (!isTransportChannel(channel.label)) {
      channel.close();
      return;
    }
    this.attachChannel(channel.label, channel);
  }

  private attachChannel(channelName: TransportChannel, channel: RTCDataChannel) {
    this.channels.set(channelName, channel);

    channel.addEventListener("open", () => {
      this.options.onChannelOpen?.(channelName);
      this.updateLocalReady();
    });

    channel.addEventListener("close", () => {
      this.options.onChannelClose?.(channelName);
      this.updateLocalReady();
    });

    channel.addEventListener("error", () => {
      this.options.onError?.(new Error(`P2P ${channelName} data channel error.`));
    });

    channel.addEventListener("message", (event) => {
      this.handleDataMessage(channelName, event as MessageEvent);
    });

    if (channel.readyState === "open") {
      this.options.onChannelOpen?.(channelName);
      this.updateLocalReady();
    }
  }

  private updateLocalReady() {
    const ready = orderedChannels.every((channel) => this.channels.get(channel)?.readyState === "open");
    if (ready === this.localReady) return;

    this.localReady = ready;
    this.options.onSignal?.({ kind: "peerReady", ready });
  }

  private handleDataMessage(channel: TransportChannel, event: MessageEvent) {
    if (typeof event.data !== "string") return;

    let envelope: NetworkEnvelope<TInboundMessage>;
    try {
      envelope = JSON.parse(event.data) as NetworkEnvelope<TInboundMessage>;
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error : new Error("Invalid P2P data channel message."));
      return;
    }

    if (envelope.protocolVersion !== protocolVersion || envelope.channel !== channel) return;

    if (channel === "unreliableSequenced") {
      const lastSequence = this.inboundUnreliableSequences.get(channel) ?? -1;
      if (envelope.sequence <= lastSequence) return;
      this.inboundUnreliableSequences.set(channel, envelope.sequence);
    }

    this.options.onMessage?.(channel, envelope);
  }
}
