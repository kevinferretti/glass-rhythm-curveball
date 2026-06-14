import { arena, gameplay, paddles, physics } from "../config";
import {
  cloneBallSnapshot,
  copyGameModelInto,
  createInitialGameModel,
  type GameModel,
  type PaddleState,
  type PlayerIndex,
  type PlayerInput,
  type ServerDirection,
  type SimulationEvent,
} from "./state";
import {
  addScaledVec3,
  clamp,
  clampLengthVec2,
  cloneVec2,
  cloneVec3,
  copyVec2,
  lengthSqVec2,
  lengthVec2,
  lengthVec3,
  lerp,
  multiplyVec2,
  normalizeVec2,
  setLengthVec2,
  setVec2,
  setVec3,
  subVec2,
  vec2,
} from "./vector";
import { matchWinner } from "./matchRules";
import { applyArenaBounds, clampTransverseVelocity, cornerFactor, lateCurveEnvelope, smoothRamp } from "./physics";

const botTickSeconds = 1 / 120;

type BotPredictionCache = {
  shotId: number;
  player: PlayerIndex;
  target: ReturnType<typeof vec2>;
};

export class GameSimulation {
  readonly model: GameModel;
  private shotId = 0;
  private botPredictionCache?: BotPredictionCache;
  private botPredictionCacheHits = 0;
  private botPredictionCacheMisses = 0;

  constructor(model: GameModel = createInitialGameModel()) {
    this.model = model;
  }

  get state() {
    return this.model.state;
  }

  get player() {
    return this.model.player;
  }

  get bot() {
    return this.model.bot;
  }

  get ball() {
    return this.model.ball;
  }

  applyModelSnapshot(snapshot: GameModel) {
    copyGameModelInto(this.model, snapshot);
    this.invalidateBotPrediction();
  }

  restartMatch() {
    const events: SimulationEvent[] = [];
    this.state.playerScore = 0;
    this.state.botScore = 0;
    this.state.winner = "";
    this.state.lastScorer = "";
    this.state.server = 1;
    this.resetBallInto(events);
    return events;
  }

  resetBall() {
    const events: SimulationEvent[] = [];
    this.resetBallInto(events);
    return events;
  }

  serve() {
    const events: SimulationEvent[] = [];
    this.serveInto(events);
    return events;
  }

  updateFixed(dt: number, inputs: readonly [PlayerInput, PlayerInput], tick: number) {
    const events: SimulationEvent[] = [];
    this.updatePaddle(this.player, inputs[0], dt);
    this.updatePaddle(this.bot, inputs[1], dt);
    this.handleActions(inputs, events);
    this.updateBall(dt, events);
    return events;
  }

  createBotInput(tick: number, player: PlayerIndex = 1): PlayerInput {
    const predicted = this.cachedPredictBallAtPaddleWall(player);
    const profile = gameplay.botProfiles.striker;
    const calmTime = tick * botTickSeconds;
    const phase = 0;
    const calmTarget = vec2(Math.sin(calmTime * 0.42 + phase) * 0.48, Math.cos(calmTime * 0.37 + phase) * 0.48);
    const incoming = player === 0 ? this.ball.vel.z < 0 : this.ball.vel.z > 0;
    const pressure = clamp(this.state.rally / 10, 0, 1);
    const opponent = player === 0 ? this.bot : this.player;
    const targetPaddle = player === 0 ? this.player : this.bot;
    const returnCentering = lerp(0.88, 0.64, pressure);
    const disguise = vec2(
      Math.sin(calmTime * 1.7) * profile.disguise * 0.9 * pressure,
      Math.cos(calmTime * 1.34) * profile.disguise * 0.9 * pressure,
    );
    const awayFromOpponent = vec2(-opponent.pos.x, -opponent.pos.y);
    if (lengthSqVec2(awayFromOpponent) < 0.01) {
      setVec2(awayFromOpponent, Math.sin(calmTime * 0.91), Math.cos(calmTime * 0.83));
    }
    normalizeVec2(awayFromOpponent);
    const distanceToPaddle = Math.max(Math.abs(this.ball.pos.z - targetPaddle.z) - this.ball.radius, 0);
    const timeToPaddle = distanceToPaddle / Math.max(Math.abs(this.ball.vel.z), 0.001);
    const sweepProgress = 1 - smoothRamp(timeToPaddle, 0.04, 0.34);
    const sweepAmount = profile.spinIntent * lerp(0.76, 1.16, pressure);
    const sweepOffset = (sweepProgress * 2 - 1) * sweepAmount;
    const target = incoming
      ? vec2(
          predicted.x * returnCentering - awayFromOpponent.x * sweepOffset + disguise.x,
          predicted.y * returnCentering - awayFromOpponent.y * sweepOffset + disguise.y,
        )
      : calmTarget;
    const [limitX, limitY] = this.getPaddleLimit(targetPaddle);
    const maxSpeed = lerp(9.8, 15.4, pressure) * profile.reaction;
    return {
      targetX: clamp(target.x, -limitX, limitX),
      targetY: clamp(target.y, -limitY, limitY),
      pointerActive: true,
      actionPressed: false,
      maxSpeed,
      maxAcceleration: gameplay.botPaddle.maxAcceleration,
      contactAimScale: gameplay.botPaddle.contactAimScale,
    };
  }

  getServingPaddle() {
    return this.state.server === 1 ? this.player : this.bot;
  }

  getServingPlayerIndex(): PlayerIndex {
    return this.state.server === 1 ? 0 : 1;
  }

  getServeBallZ() {
    const server = this.getServingPaddle();
    return server.z + this.state.server * physics.serveBallOffset;
  }

  getBotPredictionDebugState() {
    return {
      shotId: this.shotId,
      cachedShotId: this.botPredictionCache?.shotId,
      cachedPlayer: this.botPredictionCache?.player,
      cacheHits: this.botPredictionCacheHits,
      cacheMisses: this.botPredictionCacheMisses,
    };
  }

  getPaddleLimit(paddle = this.player): [number, number] {
    return [arena.width / 2 - paddle.size / 2 - 0.08, arena.height / 2 - paddle.size / 2 - 0.08];
  }

  private handleActions(inputs: readonly [PlayerInput, PlayerInput], events: SimulationEvent[]) {
    const anyAction = inputs.some((input) => input.actionPressed);
    if (this.state.winner) {
      if (anyAction) {
        this.state.playerScore = 0;
        this.state.botScore = 0;
        this.state.winner = "";
        this.state.lastScorer = "";
        this.state.server = 1;
        this.resetBallInto(events);
      }
      return;
    }

    if (!this.state.serving) return;

    const servingIndex = this.getServingPlayerIndex();
    if (inputs[servingIndex].actionPressed) {
      this.serveInto(events);
    }
  }

  private resetBallInto(events: SimulationEvent[]) {
    this.advanceShot();
    this.state.rally = 0;
    this.state.serving = true;
    this.positionBallForServe();
    setVec3(this.ball.vel, 0, 0, 0);
    setVec2(this.ball.spin, 0, 0);
    setVec2(this.ball.lateSpin, 0, 0);
    this.ball.spinAge = 0;
    events.push({ type: "trailCleared" }, { type: "ballReset", server: this.state.server, ball: cloneBallSnapshot(this.ball) });
  }

  private serveInto(events: SimulationEvent[]) {
    if (this.state.winner || !this.state.serving) return;
    this.state.serving = false;
    const dir = this.state.server;
    const server = this.getServingPaddle();
    this.positionBallForServe();
    this.launchBall(dir, server.recentSwipe, this.ball.baseSpeed + 0.15);
    this.advanceShot();
    events.push({
      type: "serve",
      player: this.getServingPlayerIndex(),
      direction: dir,
      ball: cloneBallSnapshot(this.ball),
    });
  }

  private positionBallForServe() {
    const server = this.getServingPaddle();
    setVec3(this.ball.pos, server.pos.x, server.pos.y, this.getServeBallZ());
  }

  private scorePoint(playerWon: boolean, events: SimulationEvent[], impact: { x: number; y: number; z: number }) {
    if (playerWon) {
      this.state.playerScore += 1;
      this.state.lastScorer = "YOU SCORED";
      this.state.server = -1;
    } else {
      this.state.botScore += 1;
      this.state.lastScorer = "BOT SCORED";
      this.state.server = 1;
    }

    const scorer: PlayerIndex = playerWon ? 0 : 1;
    events.push({ type: "score", scorer, playerScore: this.state.playerScore, botScore: this.state.botScore, impact });

    const winner = matchWinner(this.state.playerScore, this.state.botScore);
    if (winner !== undefined) {
      this.state.winner = winner === 0 ? "MATCH WON" : "MATCH LOST";
      this.state.serving = true;
      this.positionBallForServe();
      setVec3(this.ball.vel, 0, 0, 0);
      setVec2(this.ball.spin, 0, 0);
      setVec2(this.ball.lateSpin, 0, 0);
      this.ball.spinAge = 0;
      events.push({ type: "matchEnd", winner });
      return;
    }

    this.resetBallInto(events);
  }

  private launchBall(
    outgoingDirection: ServerDirection,
    swipe: { x: number; y: number },
    basePace: number,
    aim = vec2(0, 0),
  ) {
    const rawSwipe = cloneVec2(swipe);
    const rawSwipeSpeed = lengthVec2(rawSwipe);
    const swipeSpeed = Math.min(rawSwipeSpeed, physics.maxSwipeForSpin);
    const spinPower = smoothRamp(swipeSpeed, physics.minSwipeForSpin, physics.fullSwipeForSpin);
    const lateSpinPower = smoothRamp(swipeSpeed, physics.lateSpinStartSwipe, physics.lateSpinFullSwipe);
    const swipeDirection = rawSwipeSpeed > 0.001 ? normalizeVec2(rawSwipe) : vec2(0, 0);
    const curveDirection = vec2(-swipeDirection.x, -swipeDirection.y);
    const launch = vec2(
      aim.x + swipeDirection.x * spinPower * physics.swipeLaunchInfluence,
      aim.y + swipeDirection.y * spinPower * physics.swipeLaunchInfluence,
    );
    clampLengthVec2(launch, 0, physics.maxTransverseSpeed);

    const pace = clamp(basePace + spinPower * 0.9, physics.minForwardSpeed, physics.maxPace);
    const launchLengthSq = lengthSqVec2(launch);

    this.ball.vel.x = launch.x;
    this.ball.vel.y = launch.y;
    this.ball.vel.z = outgoingDirection * Math.max(physics.minForwardSpeed, Math.sqrt(Math.max(pace * pace - launchLengthSq, physics.minForwardSpeed ** 2)));
    setVec2(this.ball.spin, curveDirection.x * spinPower * physics.maxSpin, curveDirection.y * spinPower * physics.maxSpin);
    setVec2(this.ball.lateSpin, curveDirection.x * lateSpinPower * physics.maxLateSpin, curveDirection.y * lateSpinPower * physics.maxLateSpin);
    this.ball.spinAge = 0;
  }

  private hitPaddle(paddle: PaddleState, player: PlayerIndex, outgoingDirection: ServerDirection, events: SimulationEvent[]) {
    const half = paddle.size / 2 + this.ball.radius * 0.72;
    const dx = this.ball.pos.x - paddle.pos.x;
    const dy = this.ball.pos.y - paddle.pos.y;
    if (Math.abs(dx) > half || Math.abs(dy) > half) {
      this.scorePoint(outgoingDirection === -1, events, this.getScoreImpact(paddle));
      return;
    }

    const contactAim = this.getPaddleContactAim(dx, dy, half, paddle.contactAimScale);
    this.launchBall(outgoingDirection, paddle.recentSwipe, lengthVec3(this.ball.vel) + 0.34 + this.state.rally * 0.055, contactAim);
    this.advanceShot();
    this.state.rally += 1;
    events.push({ type: "paddleHit", player, direction: outgoingDirection, ball: cloneBallSnapshot(this.ball) });
  }

  private updateBall(dt: number, events: SimulationEvent[]) {
    if (this.state.serving || this.state.winner) {
      const server = this.getServingPaddle();
      const serveZ = this.getServeBallZ();
      this.ball.pos.x += (server.pos.x - this.ball.pos.x) * 0.16;
      this.ball.pos.y += (server.pos.y - this.ball.pos.y) * 0.16;
      this.ball.pos.z += (serveZ - this.ball.pos.z) * 0.08;
      setVec2(this.ball.spin, 0, 0);
      setVec2(this.ball.lateSpin, 0, 0);
      this.ball.spinAge = 0;
      return;
    }

    const earlyCurve = 1 + (physics.curveEarlyBoost - 1) * (1 - smoothRamp(this.ball.spinAge, 0, physics.curveEarlyWindow));
    const lateCurve = lateCurveEnvelope(this.ball.spinAge);
    this.ball.vel.x += this.ball.spin.x * physics.curveStrength * earlyCurve * dt;
    this.ball.vel.y += this.ball.spin.y * physics.curveStrength * earlyCurve * dt;
    this.ball.vel.x += this.ball.lateSpin.x * physics.lateCurveStrength * lateCurve * dt;
    this.ball.vel.y += this.ball.lateSpin.y * physics.lateCurveStrength * lateCurve * dt;
    multiplyVec2(this.ball.spin, Math.exp(-physics.spinDecayRate * dt));
    multiplyVec2(this.ball.lateSpin, Math.exp(-physics.lateSpinDecayRate * dt));
    this.ball.spinAge += dt;

    clampTransverseVelocity(this.ball.vel);
    addScaledVec3(this.ball.pos, this.ball.vel, dt);

    const limitX = arena.width / 2 - this.ball.radius;
    const limitY = arena.height / 2 - this.ball.radius;
    applyArenaBounds(
      this.ball.pos,
      this.ball.vel,
      this.ball.spin,
      limitX,
      limitY,
      (axis, x, y, z) => {
        events.push({ type: "wallBounce", axis, x, y, z });
      },
      this.ball.lateSpin,
    );

    if (this.ball.vel.z < 0 && this.ball.pos.z - this.ball.radius <= this.player.z) {
      this.ball.pos.z = this.player.z + this.ball.radius;
      this.hitPaddle(this.player, 0, 1, events);
    } else if (this.ball.vel.z > 0 && this.ball.pos.z + this.ball.radius >= this.bot.z) {
      this.ball.pos.z = this.bot.z - this.ball.radius;
      this.hitPaddle(this.bot, 1, -1, events);
    }
  }

  private getPaddleContactAim(dx: number, dy: number, half: number, contactAimScale: number) {
    const contactX = clamp(dx / half, -1, 1);
    const contactY = clamp(dy / half, -1, 1);
    const cornerSoftening = cornerFactor(contactX, contactY, physics.cornerAimSofteningStart);
    const aimScale = physics.aimStrength * contactAimScale * lerp(1, physics.cornerAimDamping, cornerSoftening);
    return vec2(contactX * aimScale, contactY * aimScale);
  }

  private getScoreImpact(paddle: PaddleState) {
    const goalZ = paddle.z < 0 ? -arena.wallZ + this.ball.radius : arena.wallZ - this.ball.radius;
    const travelSeconds = Math.abs(this.ball.vel.z) > 0.001 ? Math.max(0, (goalZ - this.ball.pos.z) / this.ball.vel.z) : 0;
    const limitX = arena.width / 2 - this.ball.radius;
    const limitY = arena.height / 2 - this.ball.radius;
    return {
      x: clamp(this.ball.pos.x + this.ball.vel.x * travelSeconds, -limitX, limitX),
      y: clamp(this.ball.pos.y + this.ball.vel.y * travelSeconds, -limitY, limitY),
      z: goalZ,
    };
  }

  private updatePaddle(paddle: PaddleState, input: PlayerInput, dt: number) {
    copyVec2(paddle.prev, paddle.pos);
    const [limitX, limitY] = this.getPaddleLimit(paddle);
    setVec2(paddle.target, clamp(input.targetX, -limitX, limitX), clamp(input.targetY, -limitY, limitY));
    paddle.contactAimScale = Number.isFinite(input.contactAimScale) ? clamp(input.contactAimScale ?? 1, 0, 1) : 1;

    const diff = subVec2(vec2(), paddle.target, paddle.pos);
    const distance = lengthVec2(diff);

    const responseRate = Number.isFinite(input.responseRate) ? Math.max(input.responseRate ?? 0, 0) : undefined;
    const hasBoundedResponse = input.maxSpeed !== undefined || input.maxAcceleration !== undefined;
    if (!hasBoundedResponse || responseRate !== undefined) {
      const followRate = responseRate ?? paddles.responseRate;
      if (input.pointerActive && distance > 0.0001 && followRate > 0) {
        const follow = 1 - Math.exp(-followRate * dt);
        paddle.pos.x += diff.x * follow;
        paddle.pos.y += diff.y * follow;
      }
      this.clampPaddle(paddle);
      setVec2(paddle.vel, (paddle.pos.x - paddle.prev.x) / Math.max(dt, 0.0001), (paddle.pos.y - paddle.prev.y) / Math.max(dt, 0.0001));
      this.updateRecentSwipe(paddle, dt);
      return;
    }

    const maxSpeed = Math.max(input.maxSpeed ?? 0, 0);
    const maxAcceleration = Math.max(input.maxAcceleration ?? Number.POSITIVE_INFINITY, 0);
    const desiredVelocity = vec2();

    if (input.pointerActive && distance > 0.0001 && maxSpeed > 0) {
      setVec2(desiredVelocity, diff.x, diff.y);
      setLengthVec2(desiredVelocity, Math.min(maxSpeed, distance / Math.max(dt, 0.0001)));
    }

    const velocityDelta = subVec2(vec2(), desiredVelocity, paddle.vel);
    const maxVelocityDelta = maxAcceleration * dt;
    if (lengthVec2(velocityDelta) > maxVelocityDelta) {
      setLengthVec2(velocityDelta, maxVelocityDelta);
    }

    paddle.vel.x += velocityDelta.x;
    paddle.vel.y += velocityDelta.y;

    const step = vec2(paddle.vel.x * dt, paddle.vel.y * dt);
    const stepLength = lengthVec2(step);
    if (distance > 0.0001 && stepLength >= distance && step.x * diff.x + step.y * diff.y > 0) {
      copyVec2(paddle.pos, paddle.target);
    } else {
      paddle.pos.x += step.x;
      paddle.pos.y += step.y;
    }

    this.clampPaddle(paddle);
    setVec2(paddle.vel, (paddle.pos.x - paddle.prev.x) / Math.max(dt, 0.0001), (paddle.pos.y - paddle.prev.y) / Math.max(dt, 0.0001));
    this.updateRecentSwipe(paddle, dt);
  }

  private clampPaddle(paddle: PaddleState) {
    const [limitX, limitY] = this.getPaddleLimit(paddle);
    paddle.pos.x = clamp(paddle.pos.x, -limitX, limitX);
    paddle.pos.y = clamp(paddle.pos.y, -limitY, limitY);
  }

  private updateRecentSwipe(paddle: PaddleState, dt: number) {
    const currentSpeed = lengthVec2(paddle.vel);
    if (currentSpeed > physics.minSwipeForSpin) {
      const amount = 1 - Math.exp(-physics.recentSwipeAttackRate * dt);
      paddle.recentSwipe.x += (paddle.vel.x - paddle.recentSwipe.x) * amount;
      paddle.recentSwipe.y += (paddle.vel.y - paddle.recentSwipe.y) * amount;
    } else {
      multiplyVec2(paddle.recentSwipe, Math.exp(-physics.recentSwipeDecayRate * dt));
    }

    if (lengthSqVec2(paddle.recentSwipe) < 0.01) {
      setVec2(paddle.recentSwipe, 0, 0);
    }
  }

  private advanceShot() {
    this.shotId += 1;
    this.invalidateBotPrediction();
  }

  private invalidateBotPrediction() {
    this.botPredictionCache = undefined;
  }

  private cachedPredictBallAtPaddleWall(player: PlayerIndex) {
    const incoming = player === 0 ? this.ball.vel.z < -0.01 : this.ball.vel.z > 0.01;
    if (!incoming) {
      return vec2(0, 0);
    }

    if (this.botPredictionCache?.shotId === this.shotId && this.botPredictionCache.player === player) {
      this.botPredictionCacheHits += 1;
      return this.botPredictionCache.target;
    }

    this.botPredictionCacheMisses += 1;
    const target = this.predictBallAtPaddleWall(player);
    this.botPredictionCache = { shotId: this.shotId, player, target };
    return target;
  }

  private predictBallAtPaddleWall(player: PlayerIndex) {
    const targetPaddle = player === 0 ? this.player : this.bot;
    const pos = cloneVec3(this.ball.pos);
    const vel = cloneVec3(this.ball.vel);
    const spin = cloneVec2(this.ball.spin);
    const lateSpin = cloneVec2(this.ball.lateSpin);
    const limitX = arena.width / 2 - this.ball.radius;
    const limitY = arena.height / 2 - this.ball.radius;
    let spinAge = this.ball.spinAge;
    const step = 1 / 120;

    for (let i = 0; i < 320; i += 1) {
      const earlyCurve = 1 + (physics.curveEarlyBoost - 1) * (1 - smoothRamp(spinAge, 0, physics.curveEarlyWindow));
      const lateCurve = lateCurveEnvelope(spinAge);
      vel.x += spin.x * physics.curveStrength * earlyCurve * step;
      vel.y += spin.y * physics.curveStrength * earlyCurve * step;
      vel.x += lateSpin.x * physics.lateCurveStrength * lateCurve * step;
      vel.y += lateSpin.y * physics.lateCurveStrength * lateCurve * step;
      multiplyVec2(spin, Math.exp(-physics.spinDecayRate * step));
      multiplyVec2(lateSpin, Math.exp(-physics.lateSpinDecayRate * step));
      spinAge += step;

      clampTransverseVelocity(vel);
      addScaledVec3(pos, vel, step);
      applyArenaBounds(pos, vel, spin, limitX, limitY, undefined, lateSpin);

      if (player === 0 && pos.z - this.ball.radius <= targetPaddle.z) {
        return vec2(pos.x, pos.y);
      }
      if (player === 1 && pos.z + this.ball.radius >= targetPaddle.z) {
        return vec2(pos.x, pos.y);
      }
    }

    return vec2(pos.x, pos.y);
  }
}
