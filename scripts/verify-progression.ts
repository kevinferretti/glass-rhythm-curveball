import { gameplay } from "../src/config";
import { RankedLadder } from "../src/progression/RankedLadder";

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length() {
    return this.values.size;
  }

  clear() {
    this.values.clear();
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  key(index: number) {
    return Array.from(this.values.keys())[index] ?? null;
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const storage = new MemoryStorage();
const ladder = new RankedLadder(storage);
const initial = ladder.getHudState(false);

assert(initial.rankLabel === "BRONZE CIRCUIT", `expected initial bronze rank, saw ${initial.rankLabel}`);
assert(initial.meterValue === 0, `expected no initial progress, saw ${initial.meterValue}`);

ladder.recordMatchResult(true);
assert(ladder.snapshot.tierIndex === 0, "one win should not promote out of bronze.");
assert(ladder.snapshot.progressWins === 1, `one win should add one progress point: ${JSON.stringify(ladder.snapshot)}`);

ladder.recordMatchResult(false);
assert(ladder.snapshot.progressWins === 0, `loss should remove one progress point without demotion: ${JSON.stringify(ladder.snapshot)}`);

for (let win = 0; win < gameplay.rankedLadder.tiers[0].requiredWins; win += 1) {
  ladder.recordMatchResult(true);
}

assert(ladder.snapshot.tierIndex === 1, `bronze required wins should promote to silver: ${JSON.stringify(ladder.snapshot)}`);
assert(ladder.snapshot.lastPromotion === true, "promotion should be reflected in HUD detail.");

const restored = new RankedLadder(storage);
assert(restored.snapshot.tierIndex === ladder.snapshot.tierIndex, "ladder tier should persist through storage.");
assert(restored.getBotProfile().reaction > 0, "ranked bot profile should be valid after restore.");

console.log("Ranked ladder progression and persistence passed focused verification.");
