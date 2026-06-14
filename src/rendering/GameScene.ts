import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

import { arena, cameraRig, paddles, physics, renderQuality } from "../config";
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
const trailPositionComponents = maxTrailPoints * 3;
const fogDensity = 0.034;
const bloomBaseStrength = 0.32;
const bloomPeakStrength = 0.52;
const bloomRadius = 0.3;
const bloomThreshold = 0.24;
const atmosphereOpacity = 0.16;

type TrailPoint = {
  x: number;
  y: number;
  z: number;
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

function makeRibbonIndices(pointCount: number) {
  const indices: number[] = [];
  for (let i = 0; i < pointCount - 1; i += 1) {
    const leftA = i * 2;
    const rightA = leftA + 1;
    const leftB = leftA + 2;
    const rightB = leftA + 3;
    indices.push(leftA, rightA, leftB, rightA, rightB, leftB);
  }
  return indices;
}

function makeDynamicLineGeometry(positions: Float32Array) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setDrawRange(0, 0);
  return geometry;
}

function setTrailPoint(point: TrailPoint, source: Vec3) {
  point.x = source.x;
  point.y = source.y;
  point.z = source.z;
}

function makeEnvironmentTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Unable to create environment texture canvas.");
  }

  const vertical = context.createLinearGradient(0, 0, 0, canvas.height);
  vertical.addColorStop(0, "#061922");
  vertical.addColorStop(0.45, "#061014");
  vertical.addColorStop(0.72, "#07191d");
  vertical.addColorStop(1, "#171114");
  context.fillStyle = vertical;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const cyanGlow = context.createRadialGradient(canvas.width * 0.26, canvas.height * 0.42, 0, canvas.width * 0.26, canvas.height * 0.42, 210);
  cyanGlow.addColorStop(0, "rgba(107, 242, 255, 0.36)");
  cyanGlow.addColorStop(0.42, "rgba(107, 242, 255, 0.09)");
  cyanGlow.addColorStop(1, "rgba(107, 242, 255, 0)");
  context.fillStyle = cyanGlow;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const amberGlow = context.createRadialGradient(canvas.width * 0.76, canvas.height * 0.58, 0, canvas.width * 0.76, canvas.height * 0.58, 190);
  amberGlow.addColorStop(0, "rgba(255, 207, 122, 0.28)");
  amberGlow.addColorStop(0.44, "rgba(255, 207, 122, 0.07)");
  amberGlow.addColorStop(1, "rgba(255, 207, 122, 0)");
  context.fillStyle = amberGlow;
  context.fillRect(0, 0, canvas.width, canvas.height);

  context.globalCompositeOperation = "lighter";
  for (let i = 0; i < 16; i += 1) {
    const x = ((i * 73) % canvas.width) + 12;
    context.strokeStyle = i % 2 === 0 ? "rgba(107, 242, 255, 0.045)" : "rgba(255, 207, 122, 0.035)";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(x, canvas.height * 0.12);
    context.lineTo((x + 128) % canvas.width, canvas.height * 0.88);
    context.stroke();
  }
  context.globalCompositeOperation = "source-over";

  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeRadialTexture(inner: string, outer: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Unable to create radial texture canvas.");
  }
  const gradient = context.createRadialGradient(128, 128, 0, 128, 128, 128);
  gradient.addColorStop(0, inner);
  gradient.addColorStop(1, outer);
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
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
  private readonly environmentTexture: THREE.CanvasTexture;
  private readonly playerPaddle: PaddleVisual;
  private readonly botPaddle: PaddleVisual;
  private readonly ballMesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshPhysicalMaterial>;
  private readonly trailPoints: TrailPoint[] = Array.from({ length: maxTrailPoints }, () => ({ x: 0, y: 0, z: 0 }));
  private trailPointCount = 0;
  private readonly trailGeometry: THREE.BufferGeometry;
  private readonly trailMaterial: THREE.LineBasicMaterial;
  private readonly trailPositions = new Float32Array(trailPositionComponents);
  private readonly trailRibbonGeometry: THREE.BufferGeometry;
  private readonly trailRibbonMaterial: THREE.MeshBasicMaterial;
  private readonly trailRibbonPositions = new Float32Array(maxTrailPoints * 2 * 3);
  private readonly waveGeometry: THREE.BufferGeometry;
  private readonly waveMaterial: THREE.LineBasicMaterial;
  private readonly wavePositions = new Float32Array(trailPositionComponents);
  private readonly depthFrameMaterial: THREE.LineBasicMaterial;
  private readonly depthFrame: THREE.LineSegments;
  private readonly depthColor = new THREE.Color();
  private readonly impactHoldPosition = new THREE.Vector3();
  private cameraHomeZ = 0;
  private pixelRatioCap = 1;
  private currentPixelRatio = 1;
  private slowFrameCount = 0;
  private fastFrameCount = 0;
  private impactHoldTimer = 0;
  private impactHoldDuration = 0.034;
  private cameraPunch = 0;
  private ballSquash = 0;
  private scoreFlash = 0;
  private localPlayer: PlayerIndex = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.scene.fog = new THREE.FogExp2("#061014", fogDensity);
    this.environmentTexture = makeEnvironmentTexture();
    this.scene.background = this.environmentTexture;
    this.scene.environment = this.environmentTexture;
    this.scene.add(this.rails);

    this.camera = new THREE.PerspectiveCamera(57, window.innerWidth / window.innerHeight, 0.1, 80);
    this.camera.lookAt(0, 0, 0);
    this.cameraHomeZ = this.getFramedCameraZ();
    this.camera.position.set(0, 0, this.cameraHomeZ);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: new URLSearchParams(window.location.search).has("verify"),
    });
    this.pixelRatioCap = this.getPixelRatioCap(window.innerWidth, window.innerHeight);
    this.currentPixelRatio = this.pixelRatioCap;
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.03;

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), bloomBaseStrength, bloomRadius, bloomThreshold);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    const ambient = new THREE.AmbientLight("#b8faff", 0.34);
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
        transmission: 0.24,
        thickness: 0.36,
        ior: 1.38,
        clearcoat: 1,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.9,
      }),
    );
    this.scene.add(this.ballMesh);

    const initialBallPoint = new THREE.Vector3(0, 0, -arena.wallZ + paddles.wallInset + physics.serveBallOffset);
    for (let i = 0; i < maxTrailPoints; i += 1) {
      this.trailPoints[i].x = initialBallPoint.x;
      this.trailPoints[i].y = initialBallPoint.y;
      this.trailPoints[i].z = initialBallPoint.z;
    }
    this.trailGeometry = makeDynamicLineGeometry(this.trailPositions);
    this.trailMaterial = makeLineMaterial("#6bf2ff", 0.75);
    const trailLine = new THREE.Line(this.trailGeometry, this.trailMaterial);
    trailLine.frustumCulled = false;
    this.scene.add(trailLine);

    this.trailRibbonGeometry = new THREE.BufferGeometry();
    this.trailRibbonGeometry.setAttribute("position", new THREE.BufferAttribute(this.trailRibbonPositions, 3));
    this.trailRibbonGeometry.setIndex(makeRibbonIndices(maxTrailPoints));
    this.trailRibbonGeometry.setDrawRange(0, 0);
    this.trailRibbonMaterial = new THREE.MeshBasicMaterial({
      color: "#6bf2ff",
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const trailRibbon = new THREE.Mesh(this.trailRibbonGeometry, this.trailRibbonMaterial);
    trailRibbon.frustumCulled = false;
    this.scene.add(trailRibbon);

    this.waveGeometry = makeDynamicLineGeometry(this.wavePositions);
    this.waveMaterial = makeLineMaterial("#ffcf7a", 0.48);
    const waveLine = new THREE.Line(this.waveGeometry, this.waveMaterial);
    waveLine.frustumCulled = false;
    this.scene.add(waveLine);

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
    this.cameraHomeZ = this.getFramedCameraZ();
    this.pixelRatioCap = this.getPixelRatioCap(width, height);
    this.setPixelRatio(Math.min(this.currentPixelRatio, this.pixelRatioCap));
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
  }

  setLocalPlayer(player: PlayerIndex) {
    this.localPlayer = player;
    this.cameraHomeZ = this.getFramedCameraZ();
    this.camera.position.z = this.cameraHomeZ;
    this.camera.lookAt(0, 0, player === 0 ? 1.6 : -1.6);
  }

  getDebugState() {
    return {
      localPlayer: this.localPlayer,
      cameraZ: this.camera.position.z,
      cameraHomeZ: this.cameraHomeZ,
      pixelRatio: this.currentPixelRatio,
      pixelRatioCap: this.pixelRatioCap,
    };
  }

  render() {
    this.composer.render();
  }

  clearTrail() {
    this.trailPointCount = 0;
    this.trailGeometry.setDrawRange(0, 0);
    this.waveGeometry.setDrawRange(0, 0);
    this.trailRibbonGeometry.setDrawRange(0, 0);
  }

  applySimulationEvents(events: readonly SimulationEvent[]) {
    for (const event of events) {
      if (event.type === "trailCleared") {
        this.clearTrail();
      } else if (event.type === "pulse") {
        this.makePulse(event.z, simulationColor(event.color), event.maxScale, event.duration);
      } else if (event.type === "wallBounce") {
        this.makeWallImpactPulse(event.x, event.y, event.z, event.axis, event.axis === "x" ? colors.cyanDim : colors.amberDim);
        this.registerImpact(event.x, event.y, event.z, 0.22, 0.024);
        this.vibrate(5);
      } else if (event.type === "serve") {
        this.registerImpact(event.ball.pos.x, event.ball.pos.y, event.ball.pos.z, 0.28, 0.026);
      } else if (event.type === "paddleHit") {
        this.makePulse(event.ball.pos.z, event.player === 0 ? colors.cyan : colors.amber, 4.7, 0.34);
        this.registerImpact(event.ball.pos.x, event.ball.pos.y, event.ball.pos.z, event.player === this.localPlayer ? 0.48 : 0.34, 0.038);
        if (event.player === this.localPlayer) {
          this.vibrate(12);
        }
      } else if (event.type === "score") {
        this.cameraPunch = Math.max(this.cameraPunch, 0.48);
        this.scoreFlash = Math.max(this.scoreFlash, 1);
        this.vibrate(32);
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

  makeWallImpactPulse(x: number, y: number, z: number, axis: "x" | "y", color: THREE.ColorRepresentation) {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.84,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.235, 72), material);
    mesh.position.set(x, y, z);
    if (axis === "x") {
      mesh.rotation.y = Math.PI / 2;
    } else {
      mesh.rotation.x = Math.PI / 2;
    }
    this.scene.add(mesh);
    this.pulses.push({ mesh, age: 0, duration: 0.36, maxScale: 2.4, material });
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
    const displayedBall =
      this.impactHoldTimer > 0
        ? {
            ...visualBall,
            pos: {
              x: THREE.MathUtils.lerp(visualBall.pos.x, this.impactHoldPosition.x, this.impactHoldTimer / this.impactHoldDuration),
              y: THREE.MathUtils.lerp(visualBall.pos.y, this.impactHoldPosition.y, this.impactHoldTimer / this.impactHoldDuration),
              z: THREE.MathUtils.lerp(visualBall.pos.z, this.impactHoldPosition.z, this.impactHoldTimer / this.impactHoldDuration),
            },
          }
        : visualBall;
    const visualContext: VisualContext =
      displayedBall === context.ball
        ? context
        : {
            state: context.state,
            ball: displayedBall,
            player: context.player,
            bot: context.bot,
          };

    this.impactHoldTimer = Math.max(0, this.impactHoldTimer - dt);
    this.cameraPunch = THREE.MathUtils.lerp(this.cameraPunch, 0, 1 - Math.exp(-8.4 * dt));
    this.ballSquash = THREE.MathUtils.lerp(this.ballSquash, 0, 1 - Math.exp(-12 * dt));
    this.scoreFlash = THREE.MathUtils.lerp(this.scoreFlash, 0, 1 - Math.exp(-3.8 * dt));

    this.updatePaddleMesh(this.playerPaddle, context.player);
    this.updatePaddleMesh(this.botPaddle, context.bot);
    this.ballMesh.position.set(displayedBall.pos.x, displayedBall.pos.y, displayedBall.pos.z);
    const localPaddle = this.getLocalPaddle(context);
    const remotePaddle = this.getRemotePaddle(context);
    const nearAmount = this.getBallNearAmount(displayedBall, localPaddle, remotePaddle);
    this.updateReadabilityCues(nearAmount, visualContext, now);
    const spinAmount = THREE.MathUtils.clamp(lengthVec2(context.ball.spin) / physics.maxSpin, 0, 1);
    const paceAmount = THREE.MathUtils.clamp((lengthVec3(context.ball.vel) - 8.8) / 6.8, 0, 1);
    const ballMaterial = this.ballMesh.material;
    ballMaterial.emissiveIntensity = THREE.MathUtils.lerp(1.7, 4.6, Math.max(spinAmount, paceAmount, nearAmount * 0.82));
    const squash = this.ballSquash;
    this.ballMesh.scale.set(1 + squash * 0.24, 1 + squash * 0.2, 1 + paceAmount * 0.2 - squash * 0.16);

    this.trailMaterial.opacity = THREE.MathUtils.lerp(0.42, 0.9, Math.max(paceAmount, nearAmount * 0.6));
    this.trailRibbonMaterial.opacity = THREE.MathUtils.lerp(0.08, 0.24, Math.max(paceAmount, spinAmount, nearAmount * 0.5));
    this.trailRibbonMaterial.color.copy(this.depthColor).lerp(colors.pearl, 0.18);
    this.waveMaterial.opacity = THREE.MathUtils.lerp(0.22, 0.66, spinAmount);
    this.waveMaterial.color.copy(colors.amber).lerp(this.depthColor, 0.62 + spinAmount * 0.22);

    this.rails.rotation.z = Math.sin(now * 0.00018) * 0.006;
    this.keyLight.intensity = THREE.MathUtils.lerp(this.keyLight.intensity, 2.5 + spinAmount * 0.9, 1 - Math.exp(-2.8 * dt));
    this.farLight.intensity = THREE.MathUtils.lerp(this.farLight.intensity, 2.1 + paceAmount * 0.7, 1 - Math.exp(-2.8 * dt));
    this.bloomPass.strength = THREE.MathUtils.lerp(bloomBaseStrength, bloomPeakStrength, Math.max(this.scoreFlash, paceAmount * 0.46));
    this.camera.position.x = THREE.MathUtils.lerp(this.camera.position.x, localPaddle.pos.x * 0.055, 1 - Math.exp(-2.5 * dt));
    this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, localPaddle.pos.y * 0.055, 1 - Math.exp(-2.5 * dt));
    const side = this.localPlayer === 0 ? -1 : 1;
    this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, this.cameraHomeZ - side * this.cameraPunch, 1 - Math.exp(-2.5 * dt));
    this.camera.lookAt(localPaddle.pos.x * 0.05, localPaddle.pos.y * 0.05, this.localPlayer === 0 ? 1.6 : -1.6);

    this.updateTrail(displayedBall, now);
    this.updatePulses(dt);
    this.updateAdaptiveQuality(dt);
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

  private getPixelRatioCap(width: number, height: number) {
    const devicePixelRatio = window.devicePixelRatio || 1;
    const mobileLikeViewport = Math.min(width, height) <= 700 || navigator.maxTouchPoints > 0;
    const maxPixelRatio = mobileLikeViewport ? renderQuality.mobileMaxPixelRatio : renderQuality.desktopMaxPixelRatio;
    return THREE.MathUtils.clamp(Math.min(devicePixelRatio, maxPixelRatio), renderQuality.minPixelRatio, maxPixelRatio);
  }

  private setPixelRatio(pixelRatio: number) {
    const nextPixelRatio = THREE.MathUtils.clamp(pixelRatio, renderQuality.minPixelRatio, this.pixelRatioCap);
    if (Math.abs(nextPixelRatio - this.currentPixelRatio) < 0.01) return;
    this.currentPixelRatio = nextPixelRatio;
    this.renderer.setPixelRatio(nextPixelRatio);
    this.composer.setPixelRatio(nextPixelRatio);
  }

  private updateAdaptiveQuality(dt: number) {
    if (dt > renderQuality.slowFrameSeconds && this.currentPixelRatio > renderQuality.minPixelRatio) {
      this.slowFrameCount += 1;
      this.fastFrameCount = 0;
    } else if (dt < renderQuality.recoverFrameSeconds && this.currentPixelRatio < this.pixelRatioCap) {
      this.fastFrameCount += 1;
      this.slowFrameCount = 0;
    } else {
      this.slowFrameCount = 0;
      this.fastFrameCount = 0;
    }

    if (this.slowFrameCount >= renderQuality.slowFrameCountForStepDown) {
      this.slowFrameCount = 0;
      this.setPixelRatio(this.currentPixelRatio - renderQuality.pixelRatioStep);
    } else if (this.fastFrameCount >= renderQuality.fastFrameCountForStepUp) {
      this.fastFrameCount = 0;
      this.setPixelRatio(this.currentPixelRatio + renderQuality.pixelRatioStep);
    }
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
    this.buildAtmosphere();

    const wallMaterial = new THREE.MeshPhysicalMaterial({
      color: "#9fffff",
      roughness: 0.2,
      metalness: 0,
      transmission: 0.08,
      thickness: 0.42,
      envMapIntensity: 1.45,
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
      envMapIntensity: 1.3,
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

  private buildAtmosphere() {
    const nearTexture = makeRadialTexture("rgba(107, 242, 255, 0.16)", "rgba(6, 16, 20, 0)");
    const farTexture = makeRadialTexture("rgba(255, 207, 122, 0.13)", "rgba(6, 16, 20, 0)");
    const makePlane = (z: number, texture: THREE.CanvasTexture) => {
      const material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: atmosphereOpacity,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(arena.width * 1.65, arena.height * 1.65), material);
      mesh.position.z = z;
      mesh.renderOrder = -100;
      this.scene.add(mesh);
    };

    makePlane(-arena.wallZ - 0.08, nearTexture);
    makePlane(arena.wallZ + 0.08, farTexture);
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
      envMapIntensity: 1.72,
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
    for (let i = Math.min(this.trailPointCount, maxTrailPoints - 1); i > 0; i -= 1) {
      this.trailPoints[i].x = this.trailPoints[i - 1].x;
      this.trailPoints[i].y = this.trailPoints[i - 1].y;
      this.trailPoints[i].z = this.trailPoints[i - 1].z;
    }
    setTrailPoint(this.trailPoints[0], ball.pos);
    this.trailPointCount = Math.min(this.trailPointCount + 1, maxTrailPoints);
    this.updateTrailLine();
    this.updateTrailRibbon(ball);

    const spinTrailAmount = THREE.MathUtils.clamp(lengthVec2(ball.spin) / physics.maxSpin, 0, 1);
    let normalX = -ball.vel.y;
    let normalY = ball.vel.x;
    const normalLength = Math.hypot(normalX, normalY);
    if (normalLength < 0.001) {
      normalX = 0;
      normalY = 1;
    } else {
      normalX /= normalLength;
      normalY /= normalLength;
    }

    for (let i = 0; i < this.trailPointCount; i += 1) {
      const point = this.trailPoints[i];
      const t = i / Math.max(this.trailPointCount - 1, 1);
      const waveOffset = Math.sin(t * Math.PI * 7 + now * 0.013) * (0.035 + spinTrailAmount * 0.12) * (1 - t);
      const offset = i * 3;
      this.wavePositions[offset] = point.x + normalX * waveOffset;
      this.wavePositions[offset + 1] = point.y + normalY * waveOffset;
      this.wavePositions[offset + 2] = point.z;
    }

    this.waveGeometry.setDrawRange(0, this.trailPointCount);
    const wavePositionAttribute = this.waveGeometry.getAttribute("position");
    wavePositionAttribute.needsUpdate = true;
  }

  private updateTrailRibbon(ball: BallState) {
    let normalX = -ball.vel.y;
    let normalY = ball.vel.x;
    const normalLength = Math.hypot(normalX, normalY);
    if (normalLength < 0.001) {
      normalX = 0;
      normalY = 1;
    } else {
      normalX /= normalLength;
      normalY /= normalLength;
    }

    for (let i = 0; i < maxTrailPoints; i += 1) {
      const point = i < this.trailPointCount ? this.trailPoints[i] : undefined;
      const t = i / Math.max(maxTrailPoints - 1, 1);
      const width = (0.18 + THREE.MathUtils.clamp(lengthVec2(ball.spin) / physics.maxSpin, 0, 1) * 0.08) * (1 - t) + 0.018;
      const leftOffset = i * 6;
      const rightOffset = leftOffset + 3;
      if (!point) {
        this.trailRibbonPositions.fill(0, leftOffset, rightOffset + 3);
        continue;
      }

      this.trailRibbonPositions[leftOffset] = point.x + normalX * width;
      this.trailRibbonPositions[leftOffset + 1] = point.y + normalY * width;
      this.trailRibbonPositions[leftOffset + 2] = point.z;
      this.trailRibbonPositions[rightOffset] = point.x - normalX * width;
      this.trailRibbonPositions[rightOffset + 1] = point.y - normalY * width;
      this.trailRibbonPositions[rightOffset + 2] = point.z;
    }

    const visibleSegments = Math.max(this.trailPointCount - 1, 0);
    this.trailRibbonGeometry.setDrawRange(0, visibleSegments * 6);
    const positionAttribute = this.trailRibbonGeometry.getAttribute("position");
    positionAttribute.needsUpdate = true;
  }

  private updateTrailLine() {
    for (let i = 0; i < this.trailPointCount; i += 1) {
      const point = this.trailPoints[i];
      const offset = i * 3;
      this.trailPositions[offset] = point.x;
      this.trailPositions[offset + 1] = point.y;
      this.trailPositions[offset + 2] = point.z;
    }

    this.trailGeometry.setDrawRange(0, this.trailPointCount);
    const positionAttribute = this.trailGeometry.getAttribute("position");
    positionAttribute.needsUpdate = true;
  }

  private registerImpact(x: number, y: number, z: number, strength: number, holdDuration: number) {
    this.impactHoldPosition.set(x, y, z);
    this.impactHoldDuration = holdDuration;
    this.impactHoldTimer = Math.max(this.impactHoldTimer, holdDuration);
    this.cameraPunch = Math.max(this.cameraPunch, strength);
    this.ballSquash = Math.max(this.ballSquash, strength);
  }

  private vibrate(duration: number) {
    if (document.hidden) return;
    navigator.vibrate?.(duration);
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
