import { arena, physics } from "../src/config";
import { GameSimulation } from "../src/game/GameSimulation";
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

function verifyServeSpinUsesRecentSwipe() {
  const simulation = new GameSimulation();
  simulation.resetBall();
  setVec2(simulation.player.recentSwipe, physics.fullSwipeForSpin, 0);
  const events = simulation.updateFixed(fixedDt, [{ ...stillInput(), actionPressed: true }, stillInput()], 0);

  assert(events.some((event) => event.type === "serve" && event.player === 0), `serve event missing: ${JSON.stringify(events)}`);
  assert(simulation.ball.vel.z > physics.minForwardSpeed, `serve should launch forward: ${JSON.stringify(simulation.ball.vel)}`);
  assert(simulation.ball.spin.x > physics.maxSpin * 0.92, `serve spin did not use recentSwipe: ${JSON.stringify(simulation.ball.spin)}`);
}

function verifyRallySpinUsesRecentSwipe() {
  const simulation = new GameSimulation();
  simulation.state.serving = false;
  simulation.state.server = 1;
  setVec3(simulation.ball.pos, 0, 0, simulation.player.z + simulation.ball.radius * 0.45);
  setVec3(simulation.ball.vel, 0, 0, -physics.minForwardSpeed);
  setVec2(simulation.player.recentSwipe, 0, physics.fullSwipeForSpin);

  const events = simulation.updateFixed(fixedDt, [stillInput(), stillInput()], 4);
  assert(events.some((event) => event.type === "paddleHit" && event.player === 0), `paddleHit event missing: ${JSON.stringify(events)}`);
  assert(simulation.ball.vel.z > physics.minForwardSpeed, `rally hit should reverse toward the bot: ${JSON.stringify(simulation.ball.vel)}`);
  assert(simulation.ball.spin.y > physics.maxSpin * 0.92, `rally hit spin did not use recentSwipe: ${JSON.stringify(simulation.ball.spin)}`);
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
  const repeatedInput = first.createBotInput(65, 1);
  const afterRepeat = first.getBotPredictionDebugState();
  assert(approxEqual(firstInput.targetX, repeatedInput.targetX), `cached bot prediction changed x: ${JSON.stringify({ firstInput, repeatedInput })}`);
  assert(approxEqual(firstInput.targetY, repeatedInput.targetY), `cached bot prediction changed y: ${JSON.stringify({ firstInput, repeatedInput })}`);
  assert(afterRepeat.cacheHits === beforeRepeat.cacheHits + 1, `bot prediction did not reuse the shot cache: ${JSON.stringify({ beforeRepeat, afterRepeat })}`);
}

verifyRampHelpers();
verifyArenaBounds();
verifyServeSpinUsesRecentSwipe();
verifyRallySpinUsesRecentSwipe();
verifyPredictionIsDeterministicAndBounded();

console.log("Physics helpers and shared launch/prediction behavior passed focused verification.");
