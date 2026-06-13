import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

import { arena, cameraRig, paddles, physics } from "../config";
import type { BallState, GameState, PaddleState, PlayerIndex, SimulationEvent, SimulationPulseColor } from "../game/state";
import { lengthVec2, lengthVec3, type Vec3 } from "../game/vector";
import type { Pulse, ScreenBounds } from "../types";
import { colors } from "./colors";

type VisualContext = {
  state: Pick<GameState, "serving" | "winner">;
  ball: BallState;
  player: PaddleState;
  bot: PaddleState;
};

type VisualAdjustments = {
  ballOffset?: Vec3;
};

type PaddleVisual = {
  group: THREE.Group;
  fill: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshPhysicalMaterial>;
  rim: THREE.LineSegments<THREE.EdgesGeometry<THREE.PlaneGeometry>, THREE.LineBasicMaterial>;
};

const maxTrailPoints = 38;

function makeLineMaterial(color: THREE.ColorRepresentation, opacity: number) {
  return new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

function toThreeVector3(value: Vec3) {
  return new THREE.Vector3(value.x, value.y, value.z);
}

function simulationColor(color: SimulationPulseColor): THREE.ColorRepresentation {
  if (color === "cyan") return colors.cyan;
  if (color === "amber") return colors.amber;
  if (color === "cyanDim") return colors.cyanDim;
  return colors.amberDim;
}

export class GameScene {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;
  readonly bloomPass: UnrealBloomPass;
  readonly rails = new THREE.Group();
  readonly pulses: Pulse[] = [];

  private readonly keyLight: THREE.PointLight;
  private readonly farLight: THREE.PointLight;
  private readonly playerPaddle: PaddleVisual;
  private readonly botPaddle: PaddleVisual;
  private readonly ballMesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshPhysicalMaterial>;
  private readonly trailPoints: THREE.Vector3[] = [];
  private readonly trailGeometry: THREE.BufferGeometry;
  private readonly trailMaterial: THREE.LineBasicMaterial;
  private readonly waveGeometry: THREE.BufferGeometry;
  private readonly waveMaterial: THREE.LineBasicMaterial;
  private readonly depthFrameMaterial: THREE.LineBasicMaterial;
  private readonly depthFrame: THREE.LineSegments;
  private readonly depthColor = new THREE.Color();
  private localPlayer: PlayerIndex = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.scene.fog = new THREE.FogExp2("#061014", 0.045);
    this.scene.add(this.rails);

    this.camera = new THREE.PerspectiveCamera(57, window.innerWidth / window.innerHeight, 0.1, 80);
    this.camera.lookAt(0, 0, 0);
    cameraRig.z = this.getFramedCameraZ();
    this.camera.position.set(0, 0, cameraRig.z);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: new URLSearchParams(window.location.search).has("verify"),
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.56, 0.54, 0.16);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    const ambient = new THREE.AmbientLight("#b8faff", 0.45);
    this.scene.add(ambient);

    this.keyLight = new THREE.PointLight("#9df6ff", 2.8, 34, 1.5);
    this.keyLight.position.set(0, 2.8, -8.5);
    this.scene.add(this.keyLight);

    this.farLight = new THREE.PointLight("#ffcf7a", 2.2, 34, 1.7);
    this.farLight.position.set(0, -2.5, 8.5);
    this.scene.add(this.farLight);

    this.buildArena();
    this.playerPaddle = this.makePaddle(colors.cyan, -arena.wallZ + paddles.wallInset, paddles.size);
    this.botPaddle = this.makePaddle(colors.amber, arena.wallZ - paddles.wallInset, paddles.size);

    this.ballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 34, 18),
      new THREE.MeshPhysicalMaterial({
        color: "#f4ffff",
        emissive: "#baffff",
        emissiveIntensity: 2.4,
        roughness: 0.08,
        metalness: 0,
        clearcoat: 1,
        clearcoatRoughness: 0.08,
      }),
    );
    this.scene.add(this.ballMesh);

    const initialBallPoint = new THREE.Vector3(0, 0, -arena.wallZ + paddles.wallInset + physics.serveBallOffset);
    const initialTrailPoints = Array.from({ length: maxTrailPoints }, () => initialBallPoint.clone());
    this.trailGeometry = new THREE.BufferGeometry().setFromPoints(initialTrailPoints);
    this.trailMaterial = makeLineMaterial("#6bf2ff", 0.75);
    this.scene.add(new THREE.Line(this.trailGeometry, this.trailMaterial));

    this.waveGeometry = new THREE.BufferGeometry().setFromPoints(initialTrailPoints);
    this.waveMaterial = makeLineMaterial("#ffcf7a", 0.48);
    this.scene.add(new THREE.Line(this.waveGeometry, this.waveMaterial));

    this.depthFrameMaterial = makeLineMaterial("#eaffff", 0.48);
    const depthFrameInset = 0.08;
    const depthFrameHalfWidth = arena.width / 2 - depthFrameInset;
    const depthFrameHalfHeight = arena.height / 2 - depthFrameInset;
    const depthFrameGeometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-depthFrameHalfWidth, -depthFrameHalfHeight, 0),
      new THREE.Vector3(depthFrameHalfWidth, -depthFrameHalfHeight, 0),
      new THREE.Vector3(depthFrameHalfWidth, -depthFrameHalfHeight, 0),
      new THREE.Vector3(depthFrameHalfWidth, depthFrameHalfHeight, 0),
      new THREE.Vector3(depthFrameHalfWidth, depthFrameHalfHeight, 0),
      new THREE.Vector3(-depthFrameHalfWidth, depthFrameHalfHeight, 0),
      new THREE.Vector3(-depthFrameHalfWidth, depthFrameHalfHeight, 0),
      new THREE.Vector3(-depthFrameHalfWidth, -depthFrameHalfHeight, 0),
    ]);
    this.depthFrame = new THREE.LineSegments(depthFrameGeometry, this.depthFrameMaterial);
    this.scene.add(this.depthFrame);
  }

  resize(width: number, height: number) {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    cameraRig.z = this.getFramedCameraZ();
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
  }

  setLocalPlayer(player: PlayerIndex) {
    this.localPlayer = player;
    cameraRig.z = this.getFramedCameraZ();
    this.camera.position.z = cameraRig.z;
    this.camera.lookAt(0, 0, player === 0 ? 1.6 : -1.6);
  }

  render() {
    this.composer.render();
  }

  clearTrail() {
    this.trailPoints.length = 0;
  }

  applySimulationEvents(events: readonly SimulationEvent[]) {
    for (const event of events) {
      if (event.type === "trailCleared") {
        this.clearTrail();
      } else if (event.type === "pulse") {
        this.makePulse(event.z, simulationColor(event.color), event.maxScale, event.duration);
      } else if (event.type === "wallBounce") {
        this.makePulse(event.z, event.axis === "x" ? colors.cyanDim : colors.amberDim, 4.4, 0.42);
      }
    }
  }

  makePulse(z: number, color: THREE.ColorRepresentation, maxScale = 8.7, duration = 0.78) {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.39, 0.405, 96), material);
    mesh.position.z = z;
    this.scene.add(mesh);
    this.pulses.push({ mesh, age: 0, duration, maxScale, material });
  }

  updateVisuals(dt: number, context: VisualContext, now: number, adjustments: VisualAdjustments = {}) {
    const visualBall = adjustments.ballOffset
      ? {
          ...context.ball,
          pos: {
            x: context.ball.pos.x + adjustments.ballOffset.x,
            y: context.ball.pos.y + adjustments.ballOffset.y,
            z: context.ball.pos.z + adjustments.ballOffset.z,
          },
        }
      : context.ball;
    const visualContext: VisualContext =
      visualBall === context.ball
        ? context
        : {
            state: context.state,
            ball: visualBall,
            player: context.player,
            bot: context.bot,
          };

    this.updatePaddleMesh(this.playerPaddle, context.player);
    this.updatePaddleMesh(this.botPaddle, context.bot);
    this.ballMesh.position.set(visualBall.pos.x, visualBall.pos.y, visualBall.pos.z);
    const localPaddle = this.getLocalPaddle(context);
    const remotePaddle = this.getRemotePaddle(context);
    const nearAmount = this.getBallNearAmount(visualBall, localPaddle, remotePaddle);
    this.updateReadabilityCues(nearAmount, visualContext, now);
    const spinAmount = THREE.MathUtils.clamp(lengthVec2(context.ball.spin) / physics.maxSpin, 0, 1);
    const paceAmount = THREE.MathUtils.clamp((lengthVec3(context.ball.vel) - 8.8) / 6.8, 0, 1);
    const ballMaterial = this.ballMesh.material;
    ballMaterial.emissiveIntensity = THREE.MathUtils.lerp(1.7, 4.6, Math.max(spinAmount, paceAmount, nearAmount * 0.82));

    this.trailMaterial.opacity = THREE.MathUtils.lerp(0.42, 0.9, Math.max(paceAmount, nearAmount * 0.6));
    this.waveMaterial.opacity = THREE.MathUtils.lerp(0.22, 0.66, spinAmount);
    this.waveMaterial.color.copy(colors.amber).lerp(this.depthColor, 0.62 + spinAmount * 0.22);

    this.rails.rotation.z = Math.sin(now * 0.00018) * 0.006;
    this.keyLight.intensity = THREE.MathUtils.lerp(this.keyLight.intensity, 2.5 + spinAmount * 0.9, 1 - Math.exp(-2.8 * dt));
    this.farLight.intensity = THREE.MathUtils.lerp(this.farLight.intensity, 2.1 + paceAmount * 0.7, 1 - Math.exp(-2.8 * dt));
    this.camera.position.x = THREE.MathUtils.lerp(this.camera.position.x, localPaddle.pos.x * 0.055, 1 - Math.exp(-2.5 * dt));
    this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, localPaddle.pos.y * 0.055, 1 - Math.exp(-2.5 * dt));
    this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, cameraRig.z, 1 - Math.exp(-2.5 * dt));
    this.camera.lookAt(localPaddle.pos.x * 0.05, localPaddle.pos.y * 0.05, this.localPlayer === 0 ? 1.6 : -1.6);

    this.updateTrail(visualBall, now);
    this.updatePulses(dt);
  }

  nearGoalScreenBounds(player: PaddleState) {
    const halfWidth = arena.width / 2;
    const halfHeight = arena.height / 2;
    return this.screenBoundsFor([
      new THREE.Vector3(-halfWidth, -halfHeight, player.z),
      new THREE.Vector3(halfWidth, -halfHeight, player.z),
      new THREE.Vector3(halfWidth, halfHeight, player.z),
      new THREE.Vector3(-halfWidth, halfHeight, player.z),
    ]);
  }

  paddleScreenBoundsAt(x: number, y: number, player: PaddleState) {
    const half = player.size / 2;
    return this.screenBoundsFor([
      new THREE.Vector3(x - half, y - half, player.z),
      new THREE.Vector3(x + half, y - half, player.z),
      new THREE.Vector3(x + half, y + half, player.z),
      new THREE.Vector3(x - half, y + half, player.z),
    ]);
  }

  private getFramedCameraZ() {
    const halfFovTan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const distanceForHeight = arena.height / (2 * halfFovTan * cameraRig.targetHeightFill);
    const distanceForWidth = arena.width / (2 * halfFovTan * this.camera.aspect * cameraRig.targetWidthFill);
    const side = this.localPlayer === 0 ? -1 : 1;
    return side * (arena.wallZ + Math.max(distanceForHeight, distanceForWidth));
  }

  private makeRectFrame(z: number, color: THREE.ColorRepresentation, opacity = 0.38) {
    const hw = arena.width / 2;
    const hh = arena.height / 2;
    const points = [
      new THREE.Vector3(-hw, -hh, z),
      new THREE.Vector3(hw, -hh, z),
      new THREE.Vector3(hw, hh, z),
      new THREE.Vector3(-hw, hh, z),
      new THREE.Vector3(-hw, -hh, z),
    ];
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const line = new THREE.Line(geometry, makeLineMaterial(color, opacity));
    this.rails.add(line);
  }

  private makeRail(start: THREE.Vector3, end: THREE.Vector3, color: THREE.ColorRepresentation, opacity = 0.28) {
    const geometry = new THREE.BufferGeometry().setFromPoints([start, end]);
    const line = new THREE.Line(geometry, makeLineMaterial(color, opacity));
    this.rails.add(line);
  }

  private buildArena() {
    const wallMaterial = new THREE.MeshPhysicalMaterial({
      color: "#9fffff",
      roughness: 0.2,
      metalness: 0,
      transmission: 0.08,
      thickness: 0.42,
      transparent: true,
      opacity: 0.08,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const sideWall = new THREE.PlaneGeometry(arena.depth, arena.height);
    const topWall = new THREE.PlaneGeometry(arena.width, arena.depth);
    const goalWall = new THREE.PlaneGeometry(arena.width, arena.height);

    const left = new THREE.Mesh(sideWall, wallMaterial);
    left.position.set(-arena.width / 2, 0, 0);
    left.rotation.y = Math.PI / 2;
    this.scene.add(left);

    const right = new THREE.Mesh(sideWall, wallMaterial.clone());
    right.position.set(arena.width / 2, 0, 0);
    right.rotation.y = -Math.PI / 2;
    this.scene.add(right);

    const top = new THREE.Mesh(topWall, wallMaterial.clone());
    top.position.set(0, arena.height / 2, 0);
    top.rotation.x = Math.PI / 2;
    this.scene.add(top);

    const bottom = new THREE.Mesh(topWall, wallMaterial.clone());
    bottom.position.set(0, -arena.height / 2, 0);
    bottom.rotation.x = -Math.PI / 2;
    this.scene.add(bottom);

    const farGoalMaterial = new THREE.MeshPhysicalMaterial({
      color: "#ffe0a0",
      roughness: 0.34,
      transmission: 0.1,
      thickness: 0.32,
      transparent: true,
      opacity: 0.075,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const nearGoal = new THREE.Mesh(goalWall, farGoalMaterial.clone());
    nearGoal.position.z = -arena.wallZ;
    this.scene.add(nearGoal);

    const farGoal = new THREE.Mesh(goalWall, farGoalMaterial);
    farGoal.position.z = arena.wallZ;
    this.scene.add(farGoal);

    for (let i = 0; i <= 14; i += 1) {
      const z = THREE.MathUtils.lerp(-arena.wallZ, arena.wallZ, i / 14);
      const color = i % 2 === 0 ? "#6bf2ff" : "#ffcf7a";
      this.makeRectFrame(z, color, i === 0 || i === 14 ? 0.58 : 0.2);
    }

    const hw = arena.width / 2;
    const hh = arena.height / 2;
    const dz = arena.wallZ;
    const corners = [
      [new THREE.Vector3(-hw, -hh, -dz), new THREE.Vector3(-hw, -hh, dz)],
      [new THREE.Vector3(hw, -hh, -dz), new THREE.Vector3(hw, -hh, dz)],
      [new THREE.Vector3(hw, hh, -dz), new THREE.Vector3(hw, hh, dz)],
      [new THREE.Vector3(-hw, hh, -dz), new THREE.Vector3(-hw, hh, dz)],
    ];
    corners.forEach(([start, end], index) => {
      this.makeRail(start, end, index % 2 === 0 ? "#6bf2ff" : "#ffcf7a", 0.42);
    });

    for (let i = 1; i < 4; i += 1) {
      const t = i / 4;
      const x = THREE.MathUtils.lerp(-hw, hw, t);
      const y = THREE.MathUtils.lerp(-hh, hh, t);
      this.makeRail(new THREE.Vector3(x, -hh, -dz), new THREE.Vector3(x, -hh, dz), "#6bf2ff", 0.12);
      this.makeRail(new THREE.Vector3(x, hh, -dz), new THREE.Vector3(x, hh, dz), "#6bf2ff", 0.12);
      this.makeRail(new THREE.Vector3(-hw, y, -dz), new THREE.Vector3(-hw, y, dz), "#ffcf7a", 0.12);
      this.makeRail(new THREE.Vector3(hw, y, -dz), new THREE.Vector3(hw, y, dz), "#ffcf7a", 0.12);
    }
  }

  private makePaddle(color: THREE.ColorRepresentation, z: number, size: number): PaddleVisual {
    const group = new THREE.Group();
    group.position.z = z;

    const fillMaterial = new THREE.MeshPhysicalMaterial({
      color,
      roughness: 0.13,
      metalness: 0,
      transmission: 0.38,
      thickness: 0.22,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    const fill = new THREE.Mesh(new THREE.PlaneGeometry(size, size), fillMaterial);
    group.add(fill);

    const edge = new THREE.EdgesGeometry(new THREE.PlaneGeometry(size, size));
    const rim = new THREE.LineSegments(edge, makeLineMaterial(color, 0.92));
    rim.position.z = 0.012;
    group.add(rim);

    const crossMaterial = makeLineMaterial(color, 0.28);
    const crossGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-size / 2, 0, 0.016),
      new THREE.Vector3(size / 2, 0, 0.016),
      new THREE.Vector3(0, -size / 2, 0.016),
      new THREE.Vector3(0, size / 2, 0.016),
    ]);
    group.add(new THREE.LineSegments(crossGeo, crossMaterial));

    this.scene.add(group);
    return {
      group,
      fill,
      rim,
    };
  }

  private updatePaddleMesh(visual: PaddleVisual, paddle: PaddleState) {
    visual.group.position.x = paddle.pos.x;
    visual.group.position.y = paddle.pos.y;
    const speedGlow = THREE.MathUtils.clamp(lengthVec2(paddle.vel) / 26, 0, 1);
    visual.fill.material.opacity = THREE.MathUtils.lerp(0.24, 0.46, speedGlow);
    visual.rim.scale.setScalar(THREE.MathUtils.lerp(1, 1.035, speedGlow));
  }

  private updatePulses(dt: number) {
    for (let i = this.pulses.length - 1; i >= 0; i -= 1) {
      const pulse = this.pulses[i];
      pulse.age += dt;
      const t = THREE.MathUtils.clamp(pulse.age / pulse.duration, 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      pulse.mesh.scale.setScalar(THREE.MathUtils.lerp(0.2, pulse.maxScale, eased));
      pulse.material.opacity = (1 - t) * 0.54;
      if (t >= 1) {
        this.scene.remove(pulse.mesh);
        pulse.mesh.geometry.dispose();
        pulse.material.dispose();
        this.pulses.splice(i, 1);
      }
    }
  }

  private updateTrail(ball: BallState, now: number) {
    this.trailPoints.unshift(toThreeVector3(ball.pos));
    if (this.trailPoints.length > maxTrailPoints) {
      this.trailPoints.pop();
    }
    this.trailGeometry.setFromPoints(this.trailPoints);

    const spinTrailAmount = THREE.MathUtils.clamp(lengthVec2(ball.spin) / physics.maxSpin, 0, 1);
    const wavePoints = this.trailPoints.map((point, index) => {
      const t = index / Math.max(this.trailPoints.length - 1, 1);
      const normal = new THREE.Vector3(-ball.vel.y, ball.vel.x, 0);
      if (normal.lengthSq() < 0.001) {
        normal.set(0, 1, 0);
      }
      normal.normalize();
      return point.clone().addScaledVector(normal, Math.sin(t * Math.PI * 7 + now * 0.013) * (0.035 + spinTrailAmount * 0.12) * (1 - t));
    });
    this.waveGeometry.setFromPoints(wavePoints);
  }

  private getBallNearAmount(ball: BallState, player: PaddleState, bot: PaddleState) {
    const depth = bot.z - player.z;
    if (Math.abs(depth) < 0.0001) return 0;
    return THREE.MathUtils.clamp(1 - (ball.pos.z - player.z) / depth, 0, 1);
  }

  private setDepthColor(nearAmount: number, target: THREE.Color) {
    const localColor = this.localPlayer === 0 ? colors.cyan : colors.amber;
    const remoteColor = this.localPlayer === 0 ? colors.amber : colors.cyan;
    if (nearAmount < 0.5) {
      target.copy(remoteColor).lerp(colors.pearl, nearAmount * 2);
    } else {
      target.copy(colors.pearl).lerp(localColor, (nearAmount - 0.5) * 2);
    }
  }

  private getIncomingStrikeTiming(context: VisualContext) {
    const localPaddle = this.getLocalPaddle(context);
    const remotePaddle = this.getRemotePaddle(context);
    const incoming = localPaddle.z < remotePaddle.z ? context.ball.vel.z < -0.01 : context.ball.vel.z > 0.01;
    if (context.state.serving || context.state.winner || !incoming) {
      return 0;
    }

    const distance = Math.max(Math.abs(context.ball.pos.z - localPaddle.z) - context.ball.radius, 0);
    const timeToWall = distance / Math.max(Math.abs(context.ball.vel.z), 0.001);
    return THREE.MathUtils.clamp(1 - timeToWall / 0.68, 0, 1);
  }

  private updateReadabilityCues(nearAmount: number, context: VisualContext, now: number) {
    this.setDepthColor(nearAmount, this.depthColor);
    const timingPulse = this.getIncomingStrikeTiming(context);
    const breathingPulse = 0.9 + Math.sin(now * 0.032) * 0.1;
    this.depthFrame.position.z = context.ball.pos.z;
    this.depthFrame.scale.setScalar(1 + timingPulse * 0.018);
    this.depthFrameMaterial.color.copy(this.depthColor);
    this.depthFrameMaterial.opacity = THREE.MathUtils.lerp(0.2, 0.78, Math.max(nearAmount * 0.65, timingPulse)) * breathingPulse;

    const ballMaterial = this.ballMesh.material;
    ballMaterial.color.copy(this.depthColor);
    ballMaterial.emissive.copy(this.depthColor);

    this.trailMaterial.color.copy(this.depthColor);

    const localVisual = this.getLocalPaddleVisual();
    const localColor = this.localPlayer === 0 ? colors.cyan : colors.amber;
    const rimMaterial = localVisual.rim.material as THREE.LineBasicMaterial;
    const closePulse = timingPulse * (0.84 + Math.sin(now * 0.04) * 0.16);
    rimMaterial.color.copy(localColor).lerp(colors.pearl, closePulse);
    rimMaterial.opacity = THREE.MathUtils.lerp(0.88, 1, closePulse);
    localVisual.rim.scale.setScalar(Math.max(localVisual.rim.scale.x, 1 + closePulse * 0.1));

    localVisual.fill.material.opacity = Math.max(localVisual.fill.material.opacity, 0.28 + closePulse * 0.2);
  }

  private getLocalPaddle(context: VisualContext) {
    return this.localPlayer === 0 ? context.player : context.bot;
  }

  private getRemotePaddle(context: VisualContext) {
    return this.localPlayer === 0 ? context.bot : context.player;
  }

  private getLocalPaddleVisual() {
    return this.localPlayer === 0 ? this.playerPaddle : this.botPaddle;
  }

  private screenBoundsFor(points: THREE.Vector3[]): ScreenBounds {
    this.camera.updateMatrixWorld();
    const screenPoints = points.map((point) => {
      const projected = point.clone().project(this.camera);
      return {
        x: (projected.x * 0.5 + 0.5) * window.innerWidth,
        y: (-projected.y * 0.5 + 0.5) * window.innerHeight,
      };
    });
    const xs = screenPoints.map((point) => point.x);
    const ys = screenPoints.map((point) => point.y);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    return {
      left,
      right,
      top,
      bottom,
      width: right - left,
      height: bottom - top,
    };
  }
}
