import { arena, physics } from "../src/config";
import { GameSimulation } from "../src/game/GameSimulation";
import { matchWinner, nextPointCanWin } from "../src/game/matchRules";
import { applyArenaBounds, cornerFactor, smoothRamp } from "../src/game/physics";
import type { PlayerInput } from "../src/game/state";
import { lengthVec2, lengthVec3, setVec2, setVec3, vec2, vec3 } from "../src/game/vector";

const fixedDt = 1 / 120;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function approxEqual(left: number, right: number, epsilon = 0.0001) {
  return Math.abs(left - right) <= epsilon;
}

function stillInput(targetX = 0, targetY = 0): PlayerInput {
  return {
    targetX,
    targetY,
    pointerActive: true,
    actionPressed: false,
  };
}

function verifyRampHelpers() {
  assert(smoothRamp(-1, 0, 10) === 0, "smoothRamp should clamp below its lower bound.");
  assert(smoothRamp(12, 0, 10) === 1, "smoothRamp should clamp above its upper bound.");
  assert(approxEqual(smoothRamp(5, 0, 10), 0.5), "smoothRamp midpoint should be symmetric.");
  assert(cornerFactor(0.5, 0.95, 0.7) === 0, "cornerFactor should stay off until both axes are near a corner.");
  assert(cornerFactor(0.92, 0.92, 0.7) > 0.7, "cornerFactor should rise when both axes are in the corner band.");
}

function verifyArenaBounds() {
  const pos = vec3(arena.width, arena.height, 1.25);
  const vel = vec3(12, 9, 0);
  const spin = vec2(2, -3);
  const pulses: Array<{ axis: "x" | "y"; x: number; y: number; z: number }> = [];
  const limitX = arena.width / 2 - 0.2;
  const limitY = arena.height / 2 - 0.2;

  applyArenaBounds(pos, vel, spin, limitX, limitY, (axis, x, y, z) => {
    pulses.push({ axis, x, y, z });
  });

  assert(approxEqual(pos.x, limitX), `x wall clamp failed: ${pos.x}`);
  assert(approxEqual(pos.y, limitY), `y wall clamp failed: ${pos.y}`);
  assert(vel.x < 0 && vel.y < 0, `wall bounce should reverse outward velocity: ${JSON.stringify(vel)}`);
  assert(lengthVec3(vel) <= Math.hypot(physics.maxTransverseSpeed, 0.001), `transverse velocity was not clamped: ${lengthVec3(vel)}`);
  assert(spin.x < 0 && spin.y > 0, `wall bounce should invert struck-axis spin: ${JSON.stringify(spin)}`);
  assert(pulses.length === 2, `expected both wall impact pulses, saw ${JSON.stringify(pulses)}`);
  assert(pulses[0].axis === "x" && approxEqual(pulses[0].x, limitX), `x impact pulse was not at the wall: ${JSON.stringify(pulses[0])}`);
  assert(pulses[1].axis === "y" && approxEqual(pulses[1].y, limitY), `y impact pulse was not at the wall: ${JSON.stringify(pulses[1])}`);
}

function verifyServeSpinBreaksOppositeRecentSwipe() {
  const simulation = new GameSimulation();
  simulation.resetBall();
  setVec2(simulation.player.recentSwipe, physics.fullSwipeForSpin, 0);
  const events = simulation.updateFixed(fixedDt, [{ ...stillInput(), actionPressed: true }, stillInput()], 0);

  assert(events.some((event) => event.type === "serve" && event.player === 0), `serve event missing: ${JSON.stringify(events)}`);
  assert(simulation.ball.vel.z > physics.minForwardSpeed, `serve should launch forward: ${JSON.stringify(simulation.ball.vel)}`);
  assert(simulation.ball.vel.x > 0, `serve launch nudge should follow recentSwipe before curve takes over: ${JSON.stringify(simulation.ball.vel)}`);
  assert(simulation.ball.spin.x < -physics.maxSpin * 0.92, `serve curve should break opposite recentSwipe: ${JSON.stringify(simulation.ball.spin)}`);
}

function verifyGentleSwipeBuysReadableCurve() {
  const simulation = new GameSimulation();
  simulation.resetBall();
  setVec2(simulation.player.recentSwipe, 4, 0);
  simulation.updateFixed(fixedDt, [{ ...stillInput(), actionPressed: true }, stillInput()], 0);

  assert(simulation.ball.spin.x < -physics.maxSpin * 0.15, `gentle swipe should buy readable curve: ${JSON.stringify(simulation.ball.spin)}`);
  assert(simulation.ball.spin.x > -physics.maxSpin * 0.45, `gentle swipe should not feel like a full flick: ${JSON.stringify(simulation.ball.spin)}`);
  assert(Math.abs(simulation.ball.lateSpin.x) < 0.001, `gentle swipe should not buy late snap: ${JSON.stringify(simulation.ball.lateSpin)}`);
}

function verifyRallySpinBreaksOppositeRecentSwipe() {
  const simulation = new GameSimulation();
  simulation.state.serving = false;
  simulation.state.server = 1;
  setVec3(simulation.ball.pos, 0, 0, simulation.player.z + simulation.ball.radius * 0.45);
  setVec3(simulation.ball.vel, 0, 0, -physics.minForwardSpeed);
  setVec2(simulation.player.recentSwipe, 0, physics.fullSwipeForSpin);

  const events = simulation.updateFixed(fixedDt, [stillInput(), stillInput()], 4);
  assert(events.some((event) => event.type === "paddleHit" && event.player === 0), `paddleHit event missing: ${JSON.stringify(events)}`);
  assert(simulation.ball.vel.z > physics.minForwardSpeed, `rally hit should reverse toward the bot: ${JSON.stringify(simulation.ball.vel)}`);
  assert(simulation.ball.vel.y > 0, `rally launch nudge should follow recentSwipe before curve takes over: ${JSON.stringify(simulation.ball.vel)}`);
  assert(simulation.ball.spin.y < -physics.maxSpin * 0.92, `rally curve should break opposite recentSwipe: ${JSON.stringify(simulation.ball.spin)}`);
}

function verifyPaddleHitPositionAddsAimLaunch() {
  const simulation = new GameSimulation();
  simulation.state.serving = false;
  simulation.state.server = 1;
  setVec3(simulation.ball.pos, simulation.player.pos.x + 0.42, simulation.player.pos.y - 0.36, simulation.player.z + simulation.ball.radius * 0.45);
  setVec3(simulation.ball.vel, 0, 0, -physics.minForwardSpeed);
  setVec2(simulation.player.recentSwipe, 0, 0);

  const events = simulation.updateFixed(fixedDt, [stillInput(), stillInput()], 4);
  assert(events.some((event) => event.type === "paddleHit" && event.player === 0), `off-center paddleHit event missing: ${JSON.stringify(events)}`);
  assert(simulation.ball.vel.x > 0.45, `off-center hit should add positive x aim: ${JSON.stringify(simulation.ball.vel)}`);
  assert(simulation.ball.vel.y < -0.3, `off-center hit should add negative y aim: ${JSON.stringify(simulation.ball.vel)}`);
  assert(approxEqual(simulation.ball.spin.x, 0), `off-center no-swipe hit should not add x spin: ${JSON.stringify(simulation.ball.spin)}`);
  assert(approxEqual(simulation.ball.spin.y, 0), `off-center no-swipe hit should not add y spin: ${JSON.stringify(simulation.ball.spin)}`);
  assert(simulation.ball.vel.z > physics.minForwardSpeed, `off-center hit should still reverse forward: ${JSON.stringify(simulation.ball.vel)}`);
}

function verifyScoreEventCarriesBackWallImpact() {
  const simulation = new GameSimulation();
  simulation.state.serving = false;
  simulation.state.server = 1;
  setVec3(simulation.ball.pos, simulation.player.pos.x + 1.35, simulation.player.pos.y + 0.24, simulation.player.z + simulation.ball.radius * 0.45);
  setVec3(simulation.ball.vel, 1.2, -0.6, -physics.minForwardSpeed);

  const events = simulation.updateFixed(fixedDt, [stillInput(), stillInput()], 8);
  const score = events.find((event) => event.type === "score");
  assert(score?.type === "score", `score event missing after missed paddle: ${JSON.stringify(events)}`);
  assert(score.scorer === 1, `near-wall miss should score for player 1: ${JSON.stringify(score)}`);
  assert(approxEqual(score.impact.z, -arena.wallZ + simulation.ball.radius), `score impact should land on near goal wall: ${JSON.stringify(score.impact)}`);
  assert(Math.abs(score.impact.x) <= arena.width / 2 - simulation.ball.radius, `score impact x escaped ball bounds: ${JSON.stringify(score.impact)}`);
  assert(Math.abs(score.impact.y) <= arena.height / 2 - simulation.ball.radius, `score impact y escaped ball bounds: ${JSON.stringify(score.impact)}`);
}

function verifyLateBreakingSpin() {
  const simulation = new GameSimulation();
  simulation.resetBall();
  setVec2(simulation.player.recentSwipe, physics.lateSpinFullSwipe, 0);
  simulation.updateFixed(fixedDt, [{ ...stillInput(), actionPressed: true }, stillInput()], 0);
  assert(simulation.ball.lateSpin.x < -physics.maxLateSpin * 0.92, `fast serve did not buy opposite-breaking late spin: ${JSON.stringify(simulation.ball.lateSpin)}`);

  for (let tick = 1; tick < Math.round((physics.lateCurveDelay * 0.75) / fixedDt); tick += 1) {
    simulation.updateFixed(fixedDt, [stillInput(), stillInput()], tick);
  }
  const beforeLateSnapVelX = simulation.ball.vel.x;
  for (let tick = 60; tick < 60 + Math.round(physics.lateCurveWindow / fixedDt); tick += 1) {
    simulation.updateFixed(fixedDt, [stillInput(), stillInput()], tick);
  }
  assert(simulation.ball.vel.x < beforeLateSnapVelX - 0.08, `late spin did not add an opposite-breaking delayed transverse snap: ${JSON.stringify(simulation.ball.vel)}`);
}

function verifyMatchRules() {
  assert(matchWinner(7, 6) === 0, "default casual rules should still end at first to 7.");
  assert(matchWinner(7, 6, { targetScore: 7, winBy: 2 }) === undefined, "win-by-2 should not end at 7-6.");
  assert(matchWinner(8, 6, { targetScore: 7, winBy: 2 }) === 0, "win-by-2 should end at 8-6.");
  assert(nextPointCanWin(6, 5, { targetScore: 7, winBy: 2 }) === true, "6-5 should be match point because 7-5 wins by two.");
  assert(nextPointCanWin(6, 6, { targetScore: 7, winBy: 2 }) === false, "6-6 should not be match point under win-by-2.");
  assert(nextPointCanWin(7, 6, { targetScore: 7, winBy: 2 }) === true, "8-6 should be a win-by-2 match point.");
}

function verifyPredictionIsDeterministicAndBounded() {
  const first = new GameSimulation();
  const second = new GameSimulation();
  first.state.serving = false;
  second.state.serving = false;
  setVec3(first.ball.pos, 1.1, -0.7, 0);
  setVec3(second.ball.pos, 1.1, -0.7, 0);
  setVec3(first.ball.vel, 2.6, -1.4, 12.2);
  setVec3(second.ball.vel, 2.6, -1.4, 12.2);
  setVec2(first.ball.spin, 1.9, -1.1);
  setVec2(second.ball.spin, 1.9, -1.1);

  const firstInput = first.createBotInput(64, 1);
  const secondInput = second.createBotInput(64, 1);
  const [limitX, limitY] = first.getPaddleLimit(first.bot);

  assert(approxEqual(firstInput.targetX, secondInput.targetX), `bot prediction x was nondeterministic: ${JSON.stringify({ firstInput, secondInput })}`);
  assert(approxEqual(firstInput.targetY, secondInput.targetY), `bot prediction y was nondeterministic: ${JSON.stringify({ firstInput, secondInput })}`);
  assert(Math.abs(firstInput.targetX) <= limitX && Math.abs(firstInput.targetY) <= limitY, `bot target escaped paddle bounds: ${JSON.stringify(firstInput)}`);
  assert(lengthVec2({ x: firstInput.targetX, y: firstInput.targetY }) > 0.01, "bot prediction should react to an incoming off-center ball.");

  const beforeRepeat = first.getBotPredictionDebugState();
  first.createBotInput(65, 1);
  const afterRepeat = first.getBotPredictionDebugState();
  assert(afterRepeat.cacheHits === beforeRepeat.cacheHits + 1, `bot prediction did not reuse the shot cache: ${JSON.stringify({ beforeRepeat, afterRepeat })}`);
}

verifyRampHelpers();
verifyArenaBounds();
verifyServeSpinBreaksOppositeRecentSwipe();
verifyGentleSwipeBuysReadableCurve();
verifyRallySpinBreaksOppositeRecentSwipe();
verifyPaddleHitPositionAddsAimLaunch();
verifyScoreEventCarriesBackWallImpact();
verifyLateBreakingSpin();
verifyMatchRules();
verifyPredictionIsDeterministicAndBounded();

console.log("Physics helpers and shared launch/prediction behavior passed focused verification.");
