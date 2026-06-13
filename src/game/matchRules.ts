import { gameplay } from "../config";
import type { PlayerIndex } from "./state";

export type MatchRules = {
  targetScore: number;
  winBy: number;
};

export const defaultMatchRules: MatchRules = gameplay.match;

export function matchWinner(playerScore: number, botScore: number, rules: MatchRules = defaultMatchRules): PlayerIndex | undefined {
  const leadingScore = Math.max(playerScore, botScore);
  const lead = Math.abs(playerScore - botScore);
  if (leadingScore < rules.targetScore || lead < rules.winBy) return undefined;
  return playerScore > botScore ? 0 : 1;
}

export function nextPointCanWin(score: number, opponentScore: number, rules: MatchRules = defaultMatchRules) {
  return matchWinner(score + 1, opponentScore, rules) !== undefined;
}

export function matchRuleLabel(rules: MatchRules = defaultMatchRules) {
  return rules.winBy > 1 ? `FIRST TO ${rules.targetScore}, WIN BY ${rules.winBy}` : `FIRST TO ${rules.targetScore}`;
}
