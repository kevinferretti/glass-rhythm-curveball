import { gameplay, type BotProfile, type RankedLadderTier } from "../config";

type RankedResult = "win" | "loss";

type StoredRankedLadder = {
  version: 1;
  tierIndex: number;
  progressWins: number;
  totalWins: number;
  totalLosses: number;
  winStreak: number;
  bestTierIndex: number;
  lastResult?: RankedResult;
  lastPromotion?: boolean;
};

export type RankedLadderHudState = {
  modeLabel: string;
  rankLabel: string;
  progressLabel: string;
  detailLabel: string;
  meterValue: number;
  isPaused: boolean;
  isMaxRank: boolean;
};

const schemaVersion = 1;

function defaultRecord(): StoredRankedLadder {
  return {
    version: schemaVersion,
    tierIndex: 0,
    progressWins: 0,
    totalWins: 0,
    totalLosses: 0,
    winStreak: 0,
    bestTierIndex: 0,
  };
}

export class RankedLadder {
  private record: StoredRankedLadder;

  constructor(private readonly storage: Storage | undefined = getBrowserStorage()) {
    this.record = this.readRecord();
  }

  get tier() {
    return this.tiers[this.record.tierIndex];
  }

  get snapshot() {
    return { ...this.record };
  }

  getHudState(isPaused: boolean): RankedLadderHudState {
    const tier = this.tier;
    const isMaxRank = this.isMaxRank();
    const nextTier = this.tiers[Math.min(this.record.tierIndex + 1, this.tiers.length - 1)];
    const progressLabel = isMaxRank
      ? `${this.record.totalWins} CAREER WINS`
      : `${this.record.progressWins}/${tier.requiredWins} WINS TO ${nextTier.shortLabel}`;
    const detailLabel = this.record.lastPromotion
      ? "PROMOTED"
      : this.record.lastResult === "win"
        ? `STREAK ${this.record.winStreak}`
        : this.record.lastResult === "loss"
          ? "PROGRESS LOST"
          : "STARTING RANK";

    return {
      modeLabel: isPaused ? "LADDER PAUSED" : "RANKED LADDER",
      rankLabel: tier.label.toUpperCase(),
      progressLabel,
      detailLabel,
      meterValue: isMaxRank ? 1 : tier.requiredWins > 0 ? this.record.progressWins / tier.requiredWins : 1,
      isPaused,
      isMaxRank,
    };
  }

  getBotProfile(): BotProfile {
    const tier = this.tier;
    const base = gameplay.botProfiles[tier.botProfile];
    return {
      aggression: clampProfileValue(base.aggression),
      reaction: Math.max(base.reaction * tier.reactionScale, 0.1),
      spinIntent: clampProfileValue(base.spinIntent * tier.spinScale),
      disguise: clampProfileValue(base.disguise + tier.disguiseBonus),
    };
  }

  recordMatchResult(localPlayerWon: boolean) {
    const beforeTier = this.record.tierIndex;
    this.record.lastResult = localPlayerWon ? "win" : "loss";
    this.record.lastPromotion = false;

    if (localPlayerWon) {
      this.record.totalWins += 1;
      this.record.winStreak += 1;
      this.advanceProgress();
    } else {
      this.record.totalLosses += 1;
      this.record.winStreak = 0;
      if (!this.isMaxRank()) {
        this.record.progressWins = Math.max(this.record.progressWins - 1, 0);
      }
    }

    this.record.bestTierIndex = Math.max(this.record.bestTierIndex, this.record.tierIndex);
    this.record.lastPromotion = this.record.tierIndex > beforeTier;
    this.writeRecord();
    return this.getHudState(false);
  }

  private get tiers(): readonly RankedLadderTier[] {
    return gameplay.rankedLadder.tiers;
  }

  private isMaxRank() {
    return this.record.tierIndex >= this.tiers.length - 1;
  }

  private advanceProgress() {
    while (!this.isMaxRank()) {
      const tier = this.tier;
      this.record.progressWins += 1;
      if (this.record.progressWins < tier.requiredWins) return;
      this.record.tierIndex += 1;
      this.record.progressWins = 0;
    }
  }

  private readRecord(): StoredRankedLadder {
    if (!this.storage) return defaultRecord();
    try {
      const raw = this.storage.getItem(gameplay.rankedLadder.storageKey);
      if (!raw) return defaultRecord();
      const parsed = JSON.parse(raw) as Partial<StoredRankedLadder>;
      return sanitizeRecord(parsed);
    } catch {
      return defaultRecord();
    }
  }

  private writeRecord() {
    if (!this.storage) return;
    try {
      this.storage.setItem(gameplay.rankedLadder.storageKey, JSON.stringify(this.record));
    } catch {
      // Ranking is local progression only; storage failure should not break play.
    }
  }
}

function sanitizeRecord(parsed: Partial<StoredRankedLadder>): StoredRankedLadder {
  const fallback = defaultRecord();
  const lastTierIndex = gameplay.rankedLadder.tiers.length - 1;
  const tierIndex = clampInteger(parsed.tierIndex, 0, lastTierIndex, fallback.tierIndex);
  const tier = gameplay.rankedLadder.tiers[tierIndex];
  const maxProgress = tier.requiredWins > 0 ? tier.requiredWins - 1 : Number.MAX_SAFE_INTEGER;

  return {
    version: schemaVersion,
    tierIndex,
    progressWins: clampInteger(parsed.progressWins, 0, maxProgress, fallback.progressWins),
    totalWins: clampInteger(parsed.totalWins, 0, Number.MAX_SAFE_INTEGER, fallback.totalWins),
    totalLosses: clampInteger(parsed.totalLosses, 0, Number.MAX_SAFE_INTEGER, fallback.totalLosses),
    winStreak: clampInteger(parsed.winStreak, 0, Number.MAX_SAFE_INTEGER, fallback.winStreak),
    bestTierIndex: clampInteger(parsed.bestTierIndex, tierIndex, lastTierIndex, tierIndex),
    lastResult: parsed.lastResult === "win" || parsed.lastResult === "loss" ? parsed.lastResult : undefined,
    lastPromotion: Boolean(parsed.lastPromotion),
  };
}

function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  if (!Number.isFinite(value) || typeof value !== "number") return fallback;
  return Math.min(Math.max(Math.floor(value), min), max);
}

function clampProfileValue(value: number) {
  return Math.min(Math.max(value, 0), 1.4);
}

function getBrowserStorage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
