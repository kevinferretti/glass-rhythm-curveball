import { GameSimulation } from "../src/game/GameSimulation";
import type { PlayerInput, SimulationEvent } from "../src/game/state";

const fixedDt = 1 / 120;
const defaultMatchCount = 120;
const matchCount = readPositiveInteger(process.env.BALANCE_MATCHES, defaultMatchCount);
const minAverageRallyHits = 4.5;
const maxAverageRallyHits = 10.5;

type RallyStats = {
  count: number;
  average: number;
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  max: number;
  buckets: Record<string, number>;
};

function readPositiveInteger(raw: string | undefined, fallback: number) {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function percentile(sorted: readonly number[], quantile: number) {
  if (sorted.length === 0) return 0;
  return sorted[Math.floor((sorted.length - 1) * quantile)];
}

function summarizeRallies(rallies: readonly number[]): RallyStats {
  const sorted = [...rallies].sort((left, right) => left - right);
  const average = sorted.reduce((sum, value) => sum + value, 0) / Math.max(sorted.length, 1);
  const buckets = {
    "0": 0,
    "1-2": 0,
    "3-5": 0,
    "6-10": 0,
    "11+": 0,
  };

  for (const rally of sorted) {
    if (rally === 0) {
      buckets["0"] += 1;
    } else if (rally <= 2) {
      buckets["1-2"] += 1;
    } else if (rally <= 5) {
      buckets["3-5"] += 1;
    } else if (rally <= 10) {
      buckets["6-10"] += 1;
    } else {
      buckets["11+"] += 1;
    }
  }

  return {
    count: sorted.length,
    average,
    p50: percentile(sorted, 0.5),
    p75: percentile(sorted, 0.75),
    p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95),
    max: sorted.at(-1) ?? 0,
    buckets,
  };
}

function advancePointCounters(events: readonly SimulationEvent[], counters: { currentRally: number; rallies: number[] }) {
  for (const event of events) {
    if (event.type === "paddleHit") {
      counters.currentRally += 1;
    } else if (event.type === "score") {
      counters.rallies.push(counters.currentRally);
      counters.currentRally = 0;
    }
  }
}

function runBotMatchProbe(targetMatches: number) {
  const simulation = new GameSimulation();
  const counters = { currentRally: 0, rallies: [] as number[] };
  const wins = [0, 0];
  let matches = 0;
  let tick = 0;
  const maxTicks = targetMatches * 120 * 60 * 3;

  while (matches < targetMatches && tick < maxTicks) {
    const playerInput = simulation.createBotInput(tick, 0);
    const botInput = simulation.createBotInput(tick, 1);

    if (simulation.state.winner) {
      playerInput.actionPressed = true;
      botInput.actionPressed = true;
    } else if (simulation.state.serving) {
      const servingPlayer = simulation.getServingPlayerIndex();
      if (servingPlayer === 0) {
        playerInput.actionPressed = true;
      } else {
        botInput.actionPressed = true;
      }
    }

    const events = simulation.updateFixed(fixedDt, [playerInput, botInput], tick);
    advancePointCounters(events, counters);

    for (const event of events) {
      if (event.type === "matchEnd") {
        wins[event.winner] += 1;
        matches += 1;
      }
    }

    tick += 1;
  }

  if (matches < targetMatches) {
    throw new Error(`Bot-vs-bot probe only completed ${matches}/${targetMatches} matches before the ${maxTicks}-tick guard.`);
  }

  return {
    matches,
    points: counters.rallies.length,
    wins,
    ticks: tick,
    stats: summarizeRallies(counters.rallies),
  };
}

function createPerfectTrackingInput(simulation: GameSimulation): PlayerInput {
  return {
    targetX: simulation.ball.pos.x,
    targetY: simulation.ball.pos.y,
    pointerActive: true,
    actionPressed: false,
  };
}

function runPerfectTrackingProbe(seconds: number) {
  const simulation = new GameSimulation();
  const counters = { currentRally: 0, rallies: [] as number[] };
  const scores = [0, 0];
  const maxTicks = Math.round(seconds / fixedDt);

  for (let tick = 0; tick < maxTicks; tick += 1) {
    const playerInput = createPerfectTrackingInput(simulation);
    const botInput = simulation.createBotInput(tick, 1);

    if (simulation.state.winner) {
      playerInput.actionPressed = true;
      botInput.actionPressed = true;
    } else if (simulation.state.serving) {
      const servingPlayer = simulation.getServingPlayerIndex();
      if (servingPlayer === 0) {
        playerInput.actionPressed = true;
      } else {
        botInput.actionPressed = true;
      }
    }

    const events = simulation.updateFixed(fixedDt, [playerInput, botInput], tick);
    advancePointCounters(events, counters);

    for (const event of events) {
      if (event.type === "score") {
        scores[event.scorer] += 1;
      }
    }
  }

  return {
    seconds,
    scores,
    rallies: counters.rallies,
    activeRally: counters.currentRally,
    stateRally: simulation.state.rally,
  };
}

function assertBalance(stats: RallyStats, matches: number, wins: readonly number[]) {
  if (stats.average < minAverageRallyHits || stats.average > maxAverageRallyHits) {
    throw new Error(
      `Average rally length ${stats.average.toFixed(2)} was outside the ${minAverageRallyHits}-${maxAverageRallyHits} hit target band.`,
    );
  }
  if (stats.p95 > 18) {
    throw new Error(`95th percentile rally length ${stats.p95} was too long; misses are not frequent enough.`);
  }
  if (stats.max > 30) {
    throw new Error(`Longest rally ${stats.max} was too long; balance may be drifting toward infinite defense.`);
  }

  const winShare = wins[0] / Math.max(matches, 1);
  if (winShare < 0.35 || winShare > 0.65) {
    throw new Error(`Bot mirror win share ${winShare.toFixed(2)} was too one-sided.`);
  }
}

function assertPerfectTrackingProbe(result: ReturnType<typeof runPerfectTrackingProbe>) {
  const scoreCount = result.scores[0] + result.scores[1];
  if (scoreCount === 0) {
    throw new Error(`Perfect-tracking probe stayed 0-0 for ${result.seconds} seconds with active rally ${result.activeRally}.`);
  }
}

const botProbe = runBotMatchProbe(matchCount);
assertBalance(botProbe.stats, botProbe.matches, botProbe.wins);

const perfectTracking = runPerfectTrackingProbe(30);
assertPerfectTrackingProbe(perfectTracking);

console.log(
  [
    `Bot balance: ${botProbe.matches} matches, ${botProbe.points} points, avg rally ${botProbe.stats.average.toFixed(2)} hits.`,
    `Distribution: p50 ${botProbe.stats.p50}, p75 ${botProbe.stats.p75}, p90 ${botProbe.stats.p90}, p95 ${botProbe.stats.p95}, max ${botProbe.stats.max}.`,
    `Buckets: ${JSON.stringify(botProbe.stats.buckets)}. Wins: P0 ${botProbe.wins[0]}, P1 ${botProbe.wins[1]}.`,
    `Perfect tracking: ${perfectTracking.seconds}s score ${perfectTracking.scores[0]}-${perfectTracking.scores[1]}, completed rallies ${JSON.stringify(perfectTracking.rallies)}, active rally ${perfectTracking.activeRally}.`,
    `Set BALANCE_MATCHES=1000 for the deeper audit run.`,
  ].join("\n"),
);
