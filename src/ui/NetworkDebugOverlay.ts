import type { NetworkDebugSnapshot } from "../multiplayer/OnlineGameClient";

type DebugRow = {
  key: string;
  label: string;
};

const rows: DebugRow[] = [
  { key: "status", label: "STATUS" },
  { key: "room", label: "ROOM" },
  { key: "route", label: "ROUTE" },
  { key: "p2p", label: "P2P" },
  { key: "rtt", label: "RTT" },
  { key: "p2pRtt", label: "P2P RTT" },
  { key: "rttJitter", label: "RTT JITTER" },
  { key: "p2pJitter", label: "P2P JITTER" },
  { key: "paddleJitter", label: "PADDLE JITTER" },
  { key: "interpolation", label: "INTERP DELAY" },
  { key: "predictedTick", label: "PREDICTED TICK" },
  { key: "remoteSamples", label: "REMOTE SAMPLES" },
  { key: "correction", label: "CORRECTION" },
  { key: "correctionMax", label: "CORRECTION MAX" },
  { key: "reconnects", label: "RECONNECTS" },
  { key: "heldSnapshots", label: "HELD SNAPSHOTS" },
  { key: "stalePackets", label: "STALE PACKETS" },
  { key: "dedupedEvents", label: "DEDUPED EVENTS" },
];

export class NetworkDebugOverlay {
  private readonly root = document.createElement("aside");
  private readonly valueNodes = new Map<string, HTMLElement>();

  constructor(parent: HTMLElement = document.body) {
    this.root.className = "network-debug-overlay";
    this.root.setAttribute("aria-label", "Network debug");

    const title = document.createElement("div");
    title.className = "network-debug-overlay__title";
    title.textContent = "NETWORK DEBUG";
    this.root.append(title);

    const grid = document.createElement("dl");
    grid.className = "network-debug-overlay__grid";
    for (const row of rows) {
      const term = document.createElement("dt");
      term.textContent = row.label;
      const value = document.createElement("dd");
      value.textContent = "-";
      this.valueNodes.set(row.key, value);
      grid.append(term, value);
    }
    this.root.append(grid);
    parent.append(this.root);
  }

  update(snapshot?: NetworkDebugSnapshot) {
    this.root.classList.toggle("is-offline", !snapshot);

    if (!snapshot) {
      this.set("status", "OFFLINE MODE");
      for (const row of rows) {
        if (row.key !== "status") this.set(row.key, "-");
      }
      return;
    }

    this.set("status", snapshot.ready ? "READY" : snapshot.status || (snapshot.connected ? "CONNECTED" : "DISCONNECTED"));
    this.set("room", snapshot.roomCode || "-");
    this.set("route", snapshot.transportRoute);
    this.set("p2p", snapshot.p2pFailure ? `${snapshot.p2pStatus} / FAILED` : snapshot.p2pStatus);
    this.set("rtt", `${snapshot.rttMs} ms`);
    this.set("p2pRtt", snapshot.p2pRttMs ? `${snapshot.p2pRttMs} ms` : "-");
    this.set("rttJitter", `${snapshot.rttJitterMs} ms`);
    this.set("p2pJitter", snapshot.p2pPacketJitterMs ? `${snapshot.p2pPacketJitterMs} ms` : "-");
    this.set("paddleJitter", `${snapshot.paddleJitterMs} ms`);
    this.set("interpolation", `${snapshot.interpolationDelayMs} ms / ${snapshot.interpolationDelayTicks} ticks`);
    this.set("predictedTick", `${snapshot.predictedTick}`);
    this.set("remoteSamples", `${snapshot.remoteSamples}`);
    this.set("correction", `${snapshot.lastCorrectionDistance.toFixed(3)} u / ${snapshot.correctionSamples} samples`);
    this.set("correctionMax", `${snapshot.maxCorrectionDistance.toFixed(3)} u / ${snapshot.hardCorrections} hard`);
    this.set("reconnects", `${snapshot.reconnectAttempts}`);
    this.set("heldSnapshots", `${snapshot.heldSnapshots}`);
    this.set(
      "stalePackets",
      `${snapshot.ignoredStalePackets} total (${snapshot.ignoredStaleSequences} seq, ${snapshot.ignoredStaleSnapshots} snap, ${snapshot.ignoredStaleEvents} event)`,
    );
    this.set("dedupedEvents", `${snapshot.duplicatePredictedEvents} (${snapshot.blendedCorrections} blends)`);
  }

  private set(key: string, value: string) {
    const node = this.valueNodes.get(key);
    if (node) node.textContent = value;
  }
}

export function shouldShowNetworkDebugOverlay(location: Location) {
  const params = new URLSearchParams(location.search);
  const value = params.get("netdebug");
  return params.has("netdebug") && value !== "0" && value !== "false";
}
