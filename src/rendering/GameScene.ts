import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

import { arena, cameraRig, physics } from "../config";
import type { Ball, GameState, Paddle, Pulse, ScreenBounds } from "../types";
import { colors } from "./colors";

type VisualContext = {
  state: Pick<GameState, "serving" | "winner">;
  ball: Ball;
  player: Paddle;
  bot: Paddle;
};

function makeLineMaterial(color: THREE.ColorRepresentation, opacity: number) {
  return new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

export class GameScene {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;
  readonly bloomPass: UnrealBloomPass;
  readonly rails = new THREE.Group();
  readonly pulses: Pulse[] = [];
  readonly player: Paddle;
  readonly bot: Paddle;
  readonly ball: Ball;

  private readonly keyLight: THREE.PointLight;
  private readonly farLight: THREE.PointLight;
  private readonly trailPoints: THREE.Vector3[] = [];
  private readonly trailGeometry: THREE.BufferGeometry;
  private readonly trailMaterial: THREE.LineBasicMaterial;
  private readonly waveGeometry: THREE.BufferGeometry;
  private readonly waveMaterial: THREE.LineBasicMaterial;
  private readonly depthFrameMaterial: THREE.LineBasicMaterial;
  private readonly depthFrame: THREE.LineSegments;
  private readonly depthColor = new THREE.Color();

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
    this.player = this.makePaddle(colors.cyan, -arena.wallZ + 0.08, 2.05);
    this.bot = this.makePaddle(colors.amber, arena.wallZ - 0.08, 2.05);

    this.ball = {
      mesh: new THREE.Mesh(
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
      ),
      radius: 0.2,
      pos: new THREE.Vector3(0, 0, -4.5),
      vel: new THREE.Vector3(0, 0, 0),
      spin: new THREE.Vector2(0, 0),
      spinAge: 0,
      baseSpeed: 10.4,
    };
    this.scene.add(this.ball.mesh);

    this.trailGeometry = new THREE.BufferGeometry().setFromPoints([this.ball.pos.clone(), this.ball.pos.clone()]);
    this.trailMaterial = makeLineMaterial("#6bf2ff", 0.75);
    this.scene.add(new THREE.Line(this.trailGeometry, this.trailMaterial));

    this.waveGeometry = new THREE.BufferGeometry().setFromPoints([this.ball.pos.clone(), this.ball.pos.clone()]);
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

  render() {
    this.composer.render();
  }

  clearTrail() {
    this.trailPoints.length = 0;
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

  updateVisuals(dt: number, context: VisualContext, now: number) {
    this.updatePaddleMesh(context.player);
    this.updatePaddleMesh(context.bot);
    context.ball.mesh.position.copy(context.ball.pos);
    const nearAmount = this.getBallNearAmount(context.ball, context.player, context.bot);
    this.updateReadabilityCues(nearAmount, context, now);
    const spinAmount = THREE.MathUtils.clamp(context.ball.spin.length() / physics.maxSpin, 0, 1);
    const paceAmount = THREE.MathUtils.clamp((context.ball.vel.length() - 8.8) / 6.8, 0, 1);
    const ballMaterial = context.ball.mesh.material;
    ballMaterial.emissiveIntensity = THREE.MathUtils.lerp(1.7, 4.6, Math.max(spinAmount, paceAmount, nearAmount * 0.82));

    this.trailMaterial.opacity = THREE.MathUtils.lerp(0.42, 0.9, Math.max(paceAmount, nearAmount * 0.6));
    this.waveMaterial.opacity = THREE.MathUtils.lerp(0.22, 0.66, spinAmount);
    this.waveMaterial.color.copy(colors.amber).lerp(this.depthColor, 0.62 + spinAmount * 0.22);

    this.rails.rotation.z = Math.sin(now * 0.00018) * 0.006;
    this.keyLight.intensity = THREE.MathUtils.lerp(this.keyLight.intensity, 2.5 + spinAmount * 0.9, 1 - Math.exp(-2.8 * dt));
    this.farLight.intensity = THREE.MathUtils.lerp(this.farLight.intensity, 2.1 + paceAmount * 0.7, 1 - Math.exp(-2.8 * dt));
    this.camera.position.x = THREE.MathUtils.lerp(this.camera.position.x, context.player.pos.x * 0.055, 1 - Math.exp(-2.5 * dt));
    this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, context.player.pos.y * 0.055, 1 - Math.exp(-2.5 * dt));
    this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, cameraRig.z, 1 - Math.exp(-2.5 * dt));
    this.camera.lookAt(context.player.pos.x * 0.05, context.player.pos.y * 0.05, 1.6);

    this.updateTrail(context.ball, now);
    this.updatePulses(dt);
  }

  nearGoalScreenBounds() {
    const halfWidth = arena.width / 2;
    const halfHeight = arena.height / 2;
    return this.screenBoundsFor([
      new THREE.Vector3(-halfWidth, -halfHeight, this.player.z),
      new THREE.Vector3(halfWidth, -halfHeight, this.player.z),
      new THREE.Vector3(halfWidth, halfHeight, this.player.z),
      new THREE.Vector3(-halfWidth, halfHeight, this.player.z),
    ]);
  }

  paddleScreenBoundsAt(x: number, y: number) {
    const half = this.player.size / 2;
    return this.screenBoundsFor([
      new THREE.Vector3(x - half, y - half, this.player.z),
      new THREE.Vector3(x + half, y - half, this.player.z),
      new THREE.Vector3(x + half, y + half, this.player.z),
      new THREE.Vector3(x - half, y + half, this.player.z),
    ]);
  }

  private getFramedCameraZ() {
    const halfFovTan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const distanceForHeight = arena.height / (2 * halfFovTan * cameraRig.targetHeightFill);
    const distanceForWidth = arena.width / (2 * halfFovTan * this.camera.aspect * cameraRig.targetWidthFill);
    return -arena.wallZ - Math.max(distanceForHeight, distanceForWidth);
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

  private makePaddle(color: THREE.ColorRepresentation, z: number, size: number): Paddle {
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
      pos: new THREE.Vector2(0, 0),
      prev: new THREE.Vector2(0, 0),
      vel: new THREE.Vector2(0, 0),
      recentSwipe: new THREE.Vector2(0, 0),
      target: new THREE.Vector2(0, 0),
      size,
      z,
    };
  }

  private updatePaddleMesh(paddle: Paddle) {
    paddle.group.position.x = paddle.pos.x;
    paddle.group.position.y = paddle.pos.y;
    const speedGlow = THREE.MathUtils.clamp(paddle.vel.length() / 26, 0, 1);
    paddle.fill.material.opacity = THREE.MathUtils.lerp(0.24, 0.46, speedGlow);
    paddle.rim.scale.setScalar(THREE.MathUtils.lerp(1, 1.035, speedGlow));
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

  private updateTrail(ball: Ball, now: number) {
    this.trailPoints.unshift(ball.pos.clone());
    if (this.trailPoints.length > 38) {
      this.trailPoints.pop();
    }
    this.trailGeometry.setFromPoints(this.trailPoints);

    const spinTrailAmount = THREE.MathUtils.clamp(ball.spin.length() / physics.maxSpin, 0, 1);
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

  private getBallNearAmount(ball: Ball, player: Paddle, bot: Paddle) {
    return THREE.MathUtils.clamp(1 - (ball.pos.z - player.z) / (bot.z - player.z), 0, 1);
  }

  private setDepthColor(nearAmount: number, target: THREE.Color) {
    if (nearAmount < 0.5) {
      target.copy(colors.amber).lerp(colors.pearl, nearAmount * 2);
    } else {
      target.copy(colors.pearl).lerp(colors.cyan, (nearAmount - 0.5) * 2);
    }
  }

  private getIncomingStrikeTiming(context: VisualContext) {
    if (context.state.serving || context.state.winner || context.ball.vel.z >= -0.01) {
      return 0;
    }

    const distance = Math.max(context.ball.pos.z - context.player.z - context.ball.radius, 0);
    const timeToWall = distance / Math.max(-context.ball.vel.z, 0.001);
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

    const ballMaterial = context.ball.mesh.material;
    ballMaterial.color.copy(this.depthColor);
    ballMaterial.emissive.copy(this.depthColor);

    this.trailMaterial.color.copy(this.depthColor);

    const rimMaterial = context.player.rim.material as THREE.LineBasicMaterial;
    const closePulse = timingPulse * (0.84 + Math.sin(now * 0.04) * 0.16);
    rimMaterial.color.copy(colors.cyan).lerp(colors.pearl, closePulse);
    rimMaterial.opacity = THREE.MathUtils.lerp(0.88, 1, closePulse);
    context.player.rim.scale.setScalar(Math.max(context.player.rim.scale.x, 1 + closePulse * 0.1));

    context.player.fill.material.opacity = Math.max(context.player.fill.material.opacity, 0.28 + closePulse * 0.2);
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
