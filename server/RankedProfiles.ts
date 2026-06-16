import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { PlayerIndex } from "../src/game/state";
import type { RankedLeaderboardEntry, RankedMatchResult, RankedProfileSnapshot } from "../src/multiplayer/protocol";

type RankedTier = {
  id: string;
  label: string;
  minRating: number;
};

type StoredRankedProfile = {
  version: 1;
  token: string;
  profileId: string;
  rating: number;
  wins: number;
  losses: number;
  streak: number;
  bestRating: number;
  createdAt: string;
  updatedAt: string;
};

type StoredRankedProfilesFile = {
  version: 1;
  profiles: StoredRankedProfile[];
};

export type RankedProfileIdentity = {
  token: string;
  profile: RankedProfileSnapshot;
};

const schemaVersion = 1;
const initialRating = 1000;
const kFactor = 32;
const tiers: RankedTier[] = [
  { id: "bronze", label: "Bronze Circuit", minRating: 0 },
  { id: "silver", label: "Silver Circuit", minRating: 1050 },
  { id: "gold", label: "Gold Circuit", minRating: 1150 },
  { id: "prism", label: "Prism Circuit", minRating: 1300 },
  { id: "apex", label: "Apex Circuit", minRating: 1500 },
];

export class RankedProfileStore {
  private profilesByToken = new Map<string, StoredRankedProfile>();
  private loaded = false;
  private saveChain = Promise.resolve();

  constructor(private readonly path: string) {}

  async identify(profileToken: string | undefined): Promise<RankedProfileIdentity> {
    await this.load();
    const existing = profileToken ? this.profilesByToken.get(profileToken) : undefined;
    if (existing) {
      return { token: existing.token, profile: this.toSnapshot(existing) };
    }

    const created = this.createProfile();
    this.profilesByToken.set(created.token, created);
    await this.save();
    return { token: created.token, profile: this.toSnapshot(created) };
  }

  async snapshot(profileToken: string): Promise<RankedProfileSnapshot | undefined> {
    await this.load();
    const profile = this.profilesByToken.get(profileToken);
    return profile ? this.toSnapshot(profile) : undefined;
  }

  async leaderboard(limit = 10): Promise<RankedLeaderboardEntry[]> {
    await this.load();
    const safeLimit = sanitizeInteger(limit, 10, 1, 50);
    return [...this.profilesByToken.values()]
      .sort(compareRankedProfiles)
      .slice(0, safeLimit)
      .map((profile, index) => ({
        rank: index + 1,
        ...this.toSnapshot(profile),
      }));
  }

  async recordMatch(
    matchId: string,
    profileTokens: [string, string],
    winner: PlayerIndex,
    reason: "score" | "forfeit",
  ): Promise<[RankedMatchResult, RankedMatchResult] | undefined> {
    await this.load();
    const left = this.profilesByToken.get(profileTokens[0]);
    const right = this.profilesByToken.get(profileTokens[1]);
    if (!left || !right) return undefined;

    if (left.token === right.token) {
      const unchanged: [RankedMatchResult, RankedMatchResult] = [
        this.resultFor(left, right, 0, winner === 0 ? "win" : "loss", reason),
        this.resultFor(right, left, 0, winner === 1 ? "win" : "loss", reason),
      ];
      return unchanged;
    }

    const beforeLeftRating = left.rating;
    const beforeRightRating = right.rating;
    const leftScore = winner === 0 ? 1 : 0;
    const rightScore = winner === 1 ? 1 : 0;
    const leftDelta = eloDelta(beforeLeftRating, beforeRightRating, leftScore);
    const rightDelta = eloDelta(beforeRightRating, beforeLeftRating, rightScore);

    this.applyResult(left, leftDelta, leftScore === 1);
    this.applyResult(right, rightDelta, rightScore === 1);
    await this.save();

    return [
      this.resultFor(left, { ...right, rating: beforeRightRating }, leftDelta, winner === 0 ? "win" : "loss", reason),
      this.resultFor(right, { ...left, rating: beforeLeftRating }, rightDelta, winner === 1 ? "win" : "loss", reason),
    ];
  }

  private createProfile(): StoredRankedProfile {
    const now = new Date().toISOString();
    return {
      version: schemaVersion,
      token: `ranked_token_${randomBytes(24).toString("base64url")}`,
      profileId: `ranked_${randomBytes(10).toString("base64url")}`,
      rating: initialRating,
      wins: 0,
      losses: 0,
      streak: 0,
      bestRating: initialRating,
      createdAt: now,
      updatedAt: now,
    };
  }

  private applyResult(profile: StoredRankedProfile, ratingDelta: number, won: boolean) {
    profile.rating = Math.max(0, profile.rating + ratingDelta);
    profile.bestRating = Math.max(profile.bestRating, profile.rating);
    profile.updatedAt = new Date().toISOString();
    if (won) {
      profile.wins += 1;
      profile.streak += 1;
    } else {
      profile.losses += 1;
      profile.streak = 0;
    }
  }

  private resultFor(
    profile: StoredRankedProfile,
    opponent: StoredRankedProfile,
    ratingDelta: number,
    outcome: "win" | "loss",
    reason: "score" | "forfeit",
  ): RankedMatchResult {
    return {
      profile: this.toSnapshot(profile),
      ratingDelta,
      outcome,
      reason,
      opponent: {
        profileId: opponent.profileId,
        rating: opponent.rating,
        tierLabel: rankedTierForRating(opponent.rating).label,
      },
    };
  }

  private toSnapshot(profile: StoredRankedProfile): RankedProfileSnapshot {
    const tier = rankedTierForRating(profile.rating);
    return {
      profileId: profile.profileId,
      rating: profile.rating,
      tierId: tier.id,
      tierLabel: tier.label,
      wins: profile.wins,
      losses: profile.losses,
      streak: profile.streak,
      bestRating: profile.bestRating,
      updatedAt: profile.updatedAt,
    };
  }

  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredRankedProfilesFile>;
      if (parsed.version !== schemaVersion || !Array.isArray(parsed.profiles)) return;
      for (const profile of parsed.profiles) {
        const sanitized = sanitizeStoredProfile(profile);
        if (sanitized) {
          this.profilesByToken.set(sanitized.token, sanitized);
        }
      }
    } catch {
      // Missing or corrupt profile storage starts fresh; the next save rewrites it.
    }
  }

  private save() {
    const nextSave = this.saveChain.then(async () => {
      const payload: StoredRankedProfilesFile = {
        version: schemaVersion,
        profiles: [...this.profilesByToken.values()].sort((left, right) => left.profileId.localeCompare(right.profileId)),
      };
      await mkdir(dirname(this.path), { recursive: true });
      const temporaryPath = `${this.path}.tmp`;
      await writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      await rename(temporaryPath, this.path);
    });
    this.saveChain = nextSave.catch(() => undefined);
    return nextSave;
  }
}

function sanitizeStoredProfile(profile: unknown): StoredRankedProfile | undefined {
  if (!profile || typeof profile !== "object") return undefined;
  const candidate = profile as Partial<StoredRankedProfile>;
  if (
    candidate.version !== schemaVersion ||
    typeof candidate.token !== "string" ||
    typeof candidate.profileId !== "string" ||
    !candidate.token.startsWith("ranked_token_") ||
    !candidate.profileId.startsWith("ranked_")
  ) {
    return undefined;
  }

  const now = new Date().toISOString();
  const rating = sanitizeInteger(candidate.rating, initialRating, 0, 10_000);
  return {
    version: schemaVersion,
    token: candidate.token,
    profileId: candidate.profileId,
    rating,
    wins: sanitizeInteger(candidate.wins, 0, 0, Number.MAX_SAFE_INTEGER),
    losses: sanitizeInteger(candidate.losses, 0, 0, Number.MAX_SAFE_INTEGER),
    streak: sanitizeInteger(candidate.streak, 0, 0, Number.MAX_SAFE_INTEGER),
    bestRating: sanitizeInteger(candidate.bestRating, rating, rating, 10_000),
    createdAt: typeof candidate.createdAt === "string" ? candidate.createdAt : now,
    updatedAt: typeof candidate.updatedAt === "string" ? candidate.updatedAt : now,
  };
}

function sanitizeInteger(value: unknown, fallback: number, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), min), max);
}

function eloDelta(playerRating: number, opponentRating: number, score: 0 | 1) {
  const expected = 1 / (1 + 10 ** ((opponentRating - playerRating) / 400));
  return Math.round(kFactor * (score - expected));
}

function rankedTierForRating(rating: number) {
  let current = tiers[0];
  for (const tier of tiers) {
    if (rating >= tier.minRating) {
      current = tier;
    }
  }
  return current;
}

function compareRankedProfiles(left: StoredRankedProfile, right: StoredRankedProfile) {
  if (right.rating !== left.rating) return right.rating - left.rating;
  if (right.wins !== left.wins) return right.wins - left.wins;
  if (left.losses !== right.losses) return left.losses - right.losses;
  return left.profileId.localeCompare(right.profileId);
}
