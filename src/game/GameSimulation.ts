import * as THREE from "three";

import { arena, physics } from "../config";
import { colors } from "../rendering/colors";
import type { Ball, GameState, Paddle, ServerDirection } from "../types";
import { applyArenaBounds, clampTransverseVelocity, cornerFactor, smoothRamp } from "./physics";

export type SimulationEffects = {
  makePulse: (z: number, color: THREE.ColorRepresentation, maxScale?: number, duration?: number) => void;
  clearTrail: () => void;
};

export class GameSimulation {
  readonly state: GameState = {
    playerScore: 0,
    botScore: 0,
    rally: 0,
    serving: true,
    server: 1,
    winner: "",
    lastScorer: "",
  };

  constructor(
    readonly player: Paddle,
    readonly bot: Paddle,
    readonly ball: Ball,
    private readonly effects: SimulationEffects,
  ) {}

  restartMatch() {
    this.state.playerScore = 0;
    this.state.botScore = 0;
    this.state.winner = "";
    this.state.server = 1;
    this.resetBall();
  }

  resetBall() {
    this.state.rally = 0;
    this.state.serving = true;
    const server = this.getServingPaddle();
    this.ball.pos.set(server.pos.x, server.pos.y, this.getServeBallZ());
    this.ball.vel.set(0, 0, 0);
    this.ball.spin.set(0, 0);
    this.ball.spinAge = 0;
    this.effects.clearTrail();
  }

  serve() {
    if (this.state.winner) return;
    this.state.serving = false;
    const dir = this.state.server;
    const server = this.getServingPaddle();
    this.ball.pos.set(server.pos.x, server.pos.y, this.getServeBallZ());
    this.launchBall(dir, new THREE.Vector2(0, 0), server.recentSwipe, this.ball.baseSpeed + 0.15);
    this.effects.makePulse(dir === 1 ? this.player.z : this.bot.z, dir === 1 ? colors.cyan : colors.amber, 6.2, 0.72);
  }

  updateFixed(dt: number, pointerActive: boolean, now: number) {
    this.updatePlayer(dt, pointerActive);
    this.updateBot(dt, now);
    this.updateBall(dt);
  }

  getServingPaddle() {
    return this.state.server === 1 ? this.player : this.bot;
  }

  getServeBallZ() {
    const server = this.getServingPaddle();
    return server.z + this.state.server * physics.serveBallOffset;
  }

  getPaddleLimit(paddle = this.player): [number, number] {
    return [arena.width / 2 - paddle.size / 2 - 0.08, arena.height / 2 - paddle.size / 2 - 0.08];
  }

  private scorePoint(playerWon: boolean) {
    if (playerWon) {
      this.state.playerScore += 1;
      this.state.lastScorer = "YOU SCORED";
      this.state.server = -1;
      this.effects.makePulse(this.bot.z, colors.cyan, 9.6, 0.95);
    } else {
      this.state.botScore += 1;
      this.state.lastScorer = "BOT SCORED";
      this.state.server = 1;
      this.effects.makePulse(this.player.z, colors.amber, 9.6, 0.95);
    }

    if (this.state.playerScore >= 7 || this.state.botScore >= 7) {
      this.state.winner = this.state.playerScore > this.state.botScore ? "MATCH WON" : "MATCH LOST";
      this.state.serving = true;
      const server = this.getServingPaddle();
      this.ball.pos.set(server.pos.x, server.pos.y, this.getServeBallZ());
      this.ball.vel.set(0, 0, 0);
      this.ball.spin.set(0, 0);
      this.ball.spinAge = 0;
      return;
    }

    this.resetBall();
  }

  private launchBall(outgoingDirection: ServerDirection, offset: THREE.Vector2, swipe: THREE.Vector2, basePace: number) {
    const rawSwipe = swipe.clone();
    const rawSwipeSpeed = rawSwipe.length();
    const swipeSpeed = Math.min(rawSwipeSpeed, physics.maxSwipeForSpin);
    const spinPower = smoothRamp(swipeSpeed, physics.minSwipeForSpin, physics.fullSwipeForSpin);
    const spinDirection = rawSwipeSpeed > 0.001 ? rawSwipe.normalize() : new THREE.Vector2(0, 0);
    const cornerAim = cornerFactor(offset.x, offset.y, physics.cornerAimSofteningStart);
    const aimOffset = offset.clone().multiplyScalar(1 - cornerAim * physics.cornerAimDamping);
    const launch = aimOffset
      .clone()
      .multiplyScalar(physics.aimStrength)
      .add(spinDirection.clone().multiplyScalar(spinPower * physics.swipeLaunchInfluence));
    launch.clampLength(0, physics.maxTransverseSpeed);

    const pace = THREE.MathUtils.clamp(basePace + spinPower * 0.9, physics.minForwardSpeed, physics.maxPace);

    this.ball.vel.x = launch.x;
    this.ball.vel.y = launch.y;
    this.ball.vel.z = outgoingDirection * Math.max(physics.minForwardSpeed, Math.sqrt(Math.max(pace * pace - launch.lengthSq(), physics.minForwardSpeed ** 2)));
    this.ball.spin.copy(spinDirection).multiplyScalar(spinPower * physics.maxSpin);
    this.ball.spinAge = 0;
  }

  private hitPaddle(paddle: Paddle, outgoingDirection: ServerDirection) {
    const half = paddle.size / 2 + this.ball.radius * 0.72;
    const dx = this.ball.pos.x - paddle.pos.x;
    const dy = this.ball.pos.y - paddle.pos.y;
    if (Math.abs(dx) > half || Math.abs(dy) > half) {
      this.scorePoint(outgoingDirection === -1);
      return;
    }

    const offset = new THREE.Vector2(dx / half, dy / half);
    this.launchBall(outgoingDirection, offset, paddle.vel, this.ball.vel.length() + 0.34 + this.state.rally * 0.055);
    this.state.rally += 1;
  }

  private updateBall(dt: number) {
    if (this.state.serving || this.state.winner) {
      const server = this.getServingPaddle();
      const serveZ = this.getServeBallZ();
      this.ball.pos.x += (server.pos.x - this.ball.pos.x) * 0.16;
      this.ball.pos.y += (server.pos.y - this.ball.pos.y) * 0.16;
      this.ball.pos.z += (serveZ - this.ball.pos.z) * 0.08;
      this.ball.spin.set(0, 0);
      this.ball.spinAge = 0;
      return;
    }

    const earlyCurve = 1 + (physics.curveEarlyBoost - 1) * (1 - smoothRamp(this.ball.spinAge, 0, physics.curveEarlyWindow));
    this.ball.vel.x += this.ball.spin.x * physics.curveStrength * earlyCurve * dt;
    this.ball.vel.y += this.ball.spin.y * physics.curveStrength * earlyCurve * dt;
    this.ball.spin.multiplyScalar(Math.exp(-physics.spinDecayRate * dt));
    this.ball.spinAge += dt;

    clampTransverseVelocity(this.ball.vel);

    this.ball.pos.addScaledVector(this.ball.vel, dt);

    const limitX = arena.width / 2 - this.ball.radius;
    const limitY = arena.height / 2 - this.ball.radius;
    applyArenaBounds(this.ball.pos, this.ball.vel, this.ball.spin, limitX, limitY, (axis, z) => {
      this.effects.makePulse(z, axis === "x" ? colors.cyanDim : colors.amberDim, 4.4, 0.42);
    });

    if (this.ball.vel.z < 0 && this.ball.pos.z - this.ball.radius <= this.player.z) {
      this.ball.pos.z = this.player.z + this.ball.radius;
      this.hitPaddle(this.player, 1);
    } else if (this.ball.vel.z > 0 && this.ball.pos.z + this.ball.radius >= this.bot.z) {
      this.ball.pos.z = this.bot.z - this.ball.radius;
      this.hitPaddle(this.bot, -1);
    }
  }

  private updatePlayer(dt: number, pointerActive: boolean) {
    this.player.prev.copy(this.player.pos);
    if (pointerActive) {
      this.player.pos.copy(this.player.target);
    } else {
      const follow = 7;
      this.player.pos.x += (this.player.target.x - this.player.pos.x) * (1 - Math.exp(-follow * dt));
      this.player.pos.y += (this.player.target.y - this.player.pos.y) * (1 - Math.exp(-follow * dt));
    }
    this.clampPaddle(this.player);
    this.player.vel.copy(this.player.pos).sub(this.player.prev).divideScalar(Math.max(dt, 0.0001));
    this.updateRecentSwipe(this.player, dt);
  }

  private updateBot(dt: number, now: number) {
    this.bot.prev.copy(this.bot.pos);
    const predicted = this.predictBallAtBotWall();
    const calmTarget = new THREE.Vector2(Math.sin(now * 0.00042) * 0.55, Math.cos(now * 0.00037) * 0.55);
    const target = this.ball.vel.z > 0 ? predicted.multiplyScalar(0.84) : calmTarget;
    const maxSpeed = THREE.MathUtils.lerp(7.8, 12.6, THREE.MathUtils.clamp(this.state.rally / 12, 0, 1));
    const diff = target.sub(this.bot.pos);
    if (diff.length() > maxSpeed * dt) {
      diff.setLength(maxSpeed * dt);
    }
    this.bot.pos.add(diff);
    this.clampPaddle(this.bot);
    this.bot.vel.copy(this.bot.pos).sub(this.bot.prev).divideScalar(Math.max(dt, 0.0001));
    this.updateRecentSwipe(this.bot, dt);
  }

  private clampPaddle(paddle: Paddle) {
    const [limitX, limitY] = this.getPaddleLimit(paddle);
    paddle.pos.x = THREE.MathUtils.clamp(paddle.pos.x, -limitX, limitX);
    paddle.pos.y = THREE.MathUtils.clamp(paddle.pos.y, -limitY, limitY);
  }

  private updateRecentSwipe(paddle: Paddle, dt: number) {
    const currentSpeed = paddle.vel.length();
    const recentSpeed = paddle.recentSwipe.length();
    if (currentSpeed > recentSpeed || currentSpeed > physics.minSwipeForSpin) {
      paddle.recentSwipe.copy(paddle.vel);
    } else {
      paddle.recentSwipe.multiplyScalar(Math.exp(-physics.recentSwipeDecayRate * dt));
    }

    if (paddle.recentSwipe.lengthSq() < 0.01) {
      paddle.recentSwipe.set(0, 0);
    }
  }

  private predictBallAtBotWall() {
    if (this.ball.vel.z <= 0.01) {
      return new THREE.Vector2(0, 0);
    }

    const pos = this.ball.pos.clone();
    const vel = this.ball.vel.clone();
    const spin = this.ball.spin.clone();
    const limitX = arena.width / 2 - this.ball.radius;
    const limitY = arena.height / 2 - this.ball.radius;
    let spinAge = this.ball.spinAge;
    const step = 1 / 120;

    for (let i = 0; i < 320; i += 1) {
      const earlyCurve = 1 + (physics.curveEarlyBoost - 1) * (1 - smoothRamp(spinAge, 0, physics.curveEarlyWindow));
      vel.x += spin.x * physics.curveStrength * earlyCurve * step;
      vel.y += spin.y * physics.curveStrength * earlyCurve * step;
      spin.multiplyScalar(Math.exp(-physics.spinDecayRate * step));
      spinAge += step;

      clampTransverseVelocity(vel);

      pos.addScaledVector(vel, step);
      applyArenaBounds(pos, vel, spin, limitX, limitY);

      if (pos.z + this.ball.radius >= this.bot.z) {
        return new THREE.Vector2(pos.x, pos.y);
      }
    }

    return new THREE.Vector2(pos.x, pos.y);
  }
}
