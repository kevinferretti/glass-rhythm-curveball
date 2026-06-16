import { physics } from "../config";
import { matchRuleLabel } from "../game/matchRules";
import type { PlayerIndex, ServerDirection } from "../game/state";
import { lengthVec2, lengthVec3 } from "../game/vector";
import type { HudElements } from "../dom";
import type { Ball, GameState } from "../types";

type HudUpdateOptions = {
  localPlayer?: PlayerIndex;
  opponentLabel?: string;
  statusOverride?: string;
  matchPoint?: boolean;
  matchSummary?: {
    totalHits: number;
    longestRally: number;
    durationSeconds: number;
    copied: boolean;
  };
  onlineMenu?: {
    isOnline: boolean;
    modeLabel: string;
    status: string;
    roomCode: string;
    canCopyInvite: boolean;
    inviteCopied: boolean;
    canLeave: boolean;
    canRematch: boolean;
    rematchPending: boolean;
  };
  rankedLeaderboard?: {
    isOpen: boolean;
    statusLabel: string;
    updatedLabel: string;
    viewerProfileId?: string;
    entries: Array<{
      rank: number;
      profileId: string;
      rating: number;
      tierLabel: string;
      wins: number;
      losses: number;
    }>;
  };
  connectionRoute?: {
    label: string;
    detail: string;
    directFailure: boolean;
    retryAvailable: boolean;
    serverModeAvailable: boolean;
  };
  serveHintOverride?: {
    kicker: string;
    action: string;
  };
  ladder?: {
    modeLabel: string;
    rankLabel: string;
    progressLabel: string;
    detailLabel: string;
    meterValue: number;
    isPaused: boolean;
  };
};

export class HudPresenter {
  private previousLocalScore: number | undefined;
  private previousRemoteScore: number | undefined;
  private leaderboardSignature = "";

  constructor(private readonly elements: HudElements) {}

  update(state: GameState, ball: Ball, options: HudUpdateOptions = {}) {
    const localPlayer = options.localPlayer ?? 0;
    const localScore = localPlayer === 0 ? state.playerScore : state.botScore;
    const remoteScore = localPlayer === 0 ? state.botScore : state.playerScore;

    this.elements.playerLabel.textContent = "YOU";
    this.elements.botLabel.textContent = options.opponentLabel ?? "BOT";
    this.elements.playerScore.textContent = `${localScore}`;
    this.elements.botScore.textContent = `${remoteScore}`;
    this.elements.rallyText.textContent = localizeWinner(state.winner, localPlayer) || `RALLY ${state.rally}`;
    this.elements.statusText.textContent = options.statusOverride ?? (options.matchPoint ? "MATCH POINT" : localizeLastScorer(state.lastScorer, localPlayer)) ?? matchRuleLabel();
    this.elements.spinMeter.value = Math.min(Math.max(lengthVec2(ball.spin) / physics.maxSpin, 0), 1);
    this.elements.paceMeter.value = Math.min(Math.max((lengthVec3(ball.vel) - 8.6) / 7.4, 0), 1);
    this.elements.serveHint.classList.toggle("is-hidden", !options.serveHintOverride && !state.serving && !state.winner);
    this.updateLadder(options.ladder);
    this.updateOnlineMenu(options.onlineMenu);
    this.updateRankedLeaderboard(options.rankedLeaderboard);
    this.updateConnectionRoute(options.connectionRoute);
    this.updateMatchSummary(state, localPlayer, options.matchSummary, options.onlineMenu);
    this.updateScorePulse(localScore, remoteScore);

    if (options.serveHintOverride) {
      this.elements.serveHintKicker.textContent = options.serveHintOverride.kicker;
      this.elements.serveHintAction.textContent = options.serveHintOverride.action;
    } else if (state.winner) {
      this.elements.serveHintKicker.textContent = localizeWinner(state.winner, localPlayer);
      this.elements.serveHintAction.textContent = "CLICK TO RESTART";
    } else if (state.serving) {
      this.elements.serveHintKicker.textContent = localizeLastScorer(state.lastScorer, localPlayer) ?? "MOVE THE SQUARE PADDLE";
      this.elements.serveHintAction.textContent = localPlayerServes(state.server, localPlayer) ? "CLICK TO SERVE" : "OPPONENT SERVING";
    }
  }

  private updateLadder(ladder: HudUpdateOptions["ladder"]) {
    this.elements.ladderPanel.classList.toggle("is-hidden", !ladder);
    this.elements.ladderPanel.classList.toggle("is-paused", Boolean(ladder?.isPaused));
    if (!ladder) return;

    this.elements.ladderMode.textContent = ladder.modeLabel;
    this.elements.ladderRank.textContent = ladder.rankLabel;
    this.elements.ladderMeter.value = Math.min(Math.max(ladder.meterValue, 0), 1);
    this.elements.ladderProgress.textContent = ladder.progressLabel;
    this.elements.ladderDetail.textContent = ladder.detailLabel;
  }

  private updateConnectionRoute(route: HudUpdateOptions["connectionRoute"]) {
    this.elements.connectionPanel.classList.toggle("is-hidden", !route);
    this.elements.connectionPanel.classList.toggle("has-direct-failure", Boolean(route?.directFailure));
    this.elements.retryDirectButton.hidden = !route?.retryAvailable;
    this.elements.serverRouteButton.hidden = !route?.serverModeAvailable;

    if (!route) {
      this.elements.routeLabel.textContent = "";
      this.elements.routeDetail.textContent = "";
      return;
    }

    this.elements.routeLabel.textContent = route.label;
    this.elements.routeDetail.textContent = route.detail || "CONNECTED";
  }

  private updateOnlineMenu(menu: HudUpdateOptions["onlineMenu"]) {
    const resolved = menu ?? {
      isOnline: false,
      modeLabel: "LOCAL PRACTICE",
      status: "PRACTICE BOT",
      roomCode: "",
      canCopyInvite: false,
      inviteCopied: false,
      canLeave: false,
      canRematch: false,
      rematchPending: false,
    };

    this.elements.onlinePanel.classList.toggle("is-online", resolved.isOnline);
    this.elements.onlineModeLabel.textContent = resolved.modeLabel;
    this.elements.onlineRoomCode.textContent = resolved.roomCode || resolved.status;
    this.elements.onlineSetupControls.classList.toggle("is-hidden", resolved.isOnline);
    this.elements.onlineRoomControls.classList.toggle("is-hidden", !resolved.isOnline);
    this.elements.copyInviteButton.hidden = !resolved.canCopyInvite;
    this.elements.copyInviteButton.textContent = resolved.inviteCopied ? "INVITE COPIED" : "COPY INVITE";
    this.elements.roomLeaderboardButton.hidden = !resolved.isOnline;
    this.elements.leaveRoomButton.hidden = !resolved.canLeave;
  }

  private updateRankedLeaderboard(leaderboard: HudUpdateOptions["rankedLeaderboard"]) {
    const visible = Boolean(leaderboard?.isOpen);
    this.elements.leaderboardPanel.classList.toggle("is-hidden", !visible);
    if (!visible || !leaderboard) {
      this.elements.leaderboardStatus.textContent = "";
      this.elements.leaderboardEmpty.hidden = true;
      this.updateLeaderboardRows("", [], undefined);
      return;
    }

    this.elements.leaderboardStatus.textContent = leaderboard.updatedLabel
      ? `${leaderboard.statusLabel} · ${leaderboard.updatedLabel}`
      : leaderboard.statusLabel;
    this.elements.leaderboardEmpty.hidden = leaderboard.entries.length > 0;
    this.updateLeaderboardRows(leaderboardSignature(leaderboard), leaderboard.entries, leaderboard.viewerProfileId);
  }

  private updateLeaderboardRows(
    signature: string,
    entries: NonNullable<HudUpdateOptions["rankedLeaderboard"]>["entries"],
    viewerProfileId: string | undefined,
  ) {
    if (signature === this.leaderboardSignature) return;
    this.leaderboardSignature = signature;
    this.elements.leaderboardList.replaceChildren(
      ...entries.map((entry) => {
        const row = document.createElement("li");
        row.className = "leaderboard-panel__row";
        row.classList.toggle("is-you", entry.profileId === viewerProfileId);

        const rank = document.createElement("span");
        rank.className = "leaderboard-panel__rank";
        rank.textContent = `#${entry.rank}`;

        const profile = document.createElement("strong");
        profile.className = "leaderboard-panel__profile";
        profile.textContent = entry.profileId === viewerProfileId ? "YOU" : shortProfileId(entry.profileId);

        const rating = document.createElement("span");
        rating.className = "leaderboard-panel__rating";
        rating.textContent = `${entry.rating}`;

        const tier = document.createElement("span");
        tier.className = "leaderboard-panel__tier";
        tier.textContent = entry.tierLabel.toUpperCase();

        const record = document.createElement("span");
        record.className = "leaderboard-panel__record";
        record.textContent = `${entry.wins}-${entry.losses}`;

        row.append(rank, profile, rating, tier, record);
        return row;
      }),
    );
  }

  private updateMatchSummary(
    state: GameState,
    localPlayer: PlayerIndex,
    summary: HudUpdateOptions["matchSummary"],
    onlineMenu: HudUpdateOptions["onlineMenu"],
  ) {
    const visible = Boolean(state.winner && summary);
    this.elements.matchPanel.classList.toggle("is-hidden", !visible);

    if (!visible || !summary) {
      this.elements.matchPanelKicker.textContent = "";
      this.elements.matchPanelTitle.textContent = "";
      this.elements.matchPanelStats.textContent = "";
      this.elements.copyResultButton.textContent = "COPY RESULT";
      this.elements.rematchButton.hidden = true;
      this.elements.rematchButton.textContent = "REMATCH";
      return;
    }

    const localScore = localPlayer === 0 ? state.playerScore : state.botScore;
    const remoteScore = localPlayer === 0 ? state.botScore : state.playerScore;
    this.elements.matchPanelKicker.textContent = localizeWinner(state.winner, localPlayer);
    this.elements.matchPanelTitle.textContent = `${localScore}-${remoteScore}`;
    this.elements.matchPanelStats.textContent = `${summary.totalHits} HITS · LONGEST ${summary.longestRally} · ${formatDuration(summary.durationSeconds)}`;
    this.elements.copyResultButton.textContent = summary.copied ? "COPIED" : "COPY RESULT";
    this.elements.rematchButton.hidden = Boolean(onlineMenu && !onlineMenu.canRematch);
    this.elements.rematchButton.textContent = onlineMenu?.rematchPending ? "WAITING" : "REMATCH";
  }

  private updateScorePulse(localScore: number, remoteScore: number) {
    if (this.previousLocalScore !== undefined && localScore > this.previousLocalScore) {
      pulseClass(this.elements.playerTag);
      pulseClass(this.elements.matchCore);
    }
    if (this.previousRemoteScore !== undefined && remoteScore > this.previousRemoteScore) {
      pulseClass(this.elements.botTag);
      pulseClass(this.elements.matchCore);
    }

    this.previousLocalScore = localScore;
    this.previousRemoteScore = remoteScore;
  }
}

function pulseClass(element: HTMLElement) {
  element.classList.remove("is-score-pulse");
  void element.offsetWidth;
  element.classList.add("is-score-pulse");
  window.setTimeout(() => element.classList.remove("is-score-pulse"), 520);
}

function localPlayerServes(server: ServerDirection, localPlayer: PlayerIndex) {
  return (server === 1 ? 0 : 1) === localPlayer;
}

function localizeWinner(winner: string, localPlayer: PlayerIndex) {
  if (!winner) return "";
  if (localPlayer === 0) return winner;
  if (winner === "MATCH WON") return "MATCH LOST";
  if (winner === "MATCH LOST") return "MATCH WON";
  return winner;
}

function localizeLastScorer(lastScorer: string, localPlayer: PlayerIndex) {
  if (!lastScorer) return undefined;
  if (localPlayer === 0) return lastScorer;
  if (lastScorer === "YOU SCORED") return "OPP SCORED";
  if (lastScorer === "BOT SCORED") return "YOU SCORED";
  return lastScorer;
}

function formatDuration(seconds: number) {
  const safeSeconds = Math.max(Math.floor(seconds), 0);
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds % 60;
  return `${minutes}:${remainder.toString().padStart(2, "0")}`;
}

function leaderboardSignature(leaderboard: NonNullable<HudUpdateOptions["rankedLeaderboard"]>) {
  return `${leaderboard.viewerProfileId ?? ""}|${leaderboard.entries
    .map((entry) => `${entry.rank}:${entry.profileId}:${entry.rating}:${entry.tierLabel}:${entry.wins}:${entry.losses}`)
    .join("|")}`;
}

function shortProfileId(profileId: string) {
  return profileId.replace(/^ranked_/, "").slice(0, 6).toUpperCase();
}
