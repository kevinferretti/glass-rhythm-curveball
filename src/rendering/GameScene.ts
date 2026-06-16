import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

import { audioReactiveBandCount, createSilentAudioReactiveState, type AudioReactiveState } from "../audio/reactive";
import { arena, cameraRig, paddles, physics, renderQuality } from "../config";
import type { BallState, GameState, PaddleState, PlayerIndex, SimulationEvent } from "../game/state";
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
  audioReactive?: AudioReactiveState;
};

type PaddleVisual = {
  group: THREE.Group;
  fill: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshPhysicalMaterial>;
  rim: THREE.LineSegments<THREE.EdgesGeometry<THREE.PlaneGeometry>, THREE.LineBasicMaterial>;
  grid: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  cellLights: PaddleCellLight[];
  baseColor: THREE.Color;
  size: number;
};

type PaddleCellLight = {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  material: THREE.MeshBasicMaterial;
  timer: number;
  peakOpacity: number;
};

type ReactiveWallBar = {
  mesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  material: THREE.MeshBasicMaterial;
  baseColor: THREE.Color;
  side: -1 | 1;
  bandIndex: number;
  phase: number;
  value: number;
};

type SpectatorLightBand = {
  mesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  material: THREE.MeshBasicMaterial;
  baseColor: THREE.Color;
  z: number;
  phase: number;
  baseOpacity: number;
  value: number;
};

type ScoreZoneLight = {
  mesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  material: THREE.MeshBasicMaterial;
  baseColor: THREE.Color;
  side: -1 | 1;
  baseOpacity: number;
};

type VenueBackdropPanel = {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  material: THREE.MeshBasicMaterial;
  baseOpacity: number;
  pulseBias: number;
};

type SceneViewport = {
  left: number;
  top: number;
  width: number;
  height: number;
};

const maxTrailPoints = 38;
const trailPositionComponents = maxTrailPoints * 3;
const fogDensity = 0.022;
const bloomBaseStrength = 0.11;
const bloomPeakStrength = 0.24;
const bloomRadius = 0.18;
const bloomThreshold = 0.52;
const arenaDepthFrameCount = 8;
const arenaInnerFrameOpacity = 0.24;
const arenaCornerRailOpacity = 0.48;
const arenaRailThickness = 0.058;
const paddleGridDivisions = 4;
const paddleCellFlashDuration = 0.26;
const scoreHoldDuration = 1;
const scoreHoldFadeSeconds = 0.18;
const scoreHoldColor = new THREE.Color("#ff1828");
const reactiveWallInset = 0.07;
const reactiveWallDepthPadding = 0.78;
const reactiveWallMinHeight = 0.1;
const reactiveWallMaxHeight = 1.36;
const reactiveWallBottomMargin = 0.26;
const silentAudioReactiveState = createSilentAudioReactiveState();
const broadcastVenueFrameCount = 7;
const broadcastVenueFrameExpansion = 0.72;
const broadcastVenueFrameDepthInset = 0.46;
const spectatorBandCount = 12;
const spectatorBandDepthInset = 1.05;
const scoreZoneDepthOffset = 0.11;
const scoreZoneStripThickness = 0.18;
const venueBackdropSideOffset = 5.15;
const venueBackdropDeckOffset = 4.25;

type TrailPoint = {
  x: number;
  y: number;
  z: number;
};

type LineMaterialOptions = {
  additive?: boolean;
  depthWrite?: boolean;
};

function makeLineMaterial(color: THREE.ColorRepresentation, opacity: number, options: LineMaterialOptions = {}) {
  return new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: options.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    depthWrite: options.depthWrite ?? false,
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

  const cyanGlow = context.createRadialGradient(canvas.width * 0.26, canvas.height * 0.42, 0, canvas.width * 0.26, canvas.height * 0.42, 190);
  cyanGlow.addColorStop(0, "rgba(107, 242, 255, 0.14)");
  cyanGlow.addColorStop(0.5, "rgba(107, 242, 255, 0.035)");
  cyanGlow.addColorStop(1, "rgba(107, 242, 255, 0)");
  context.fillStyle = cyanGlow;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const amberGlow = context.createRadialGradient(canvas.width * 0.76, canvas.height * 0.58, 0, canvas.width * 0.76, canvas.height * 0.58, 170);
  amberGlow.addColorStop(0, "rgba(255, 207, 122, 0.12)");
  amberGlow.addColorStop(0.5, "rgba(255, 207, 122, 0.03)");
  amberGlow.addColorStop(1, "rgba(255, 207, 122, 0)");
  context.fillStyle = amberGlow;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export class GameScene {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;
  readonly bloomPass: UnrealBloomPass;
  readonly broadcastVenueGroup = new THREE.Group();
  readonly rails = new THREE.Group();
  readonly reactiveWallGroup = new THREE.Group();
  readonly pulses: Pulse[] = [];

  private readonly keyLight: THREE.PointLight;
  private readonly farLight: THREE.PointLight;
  private readonly environmentTexture: THREE.CanvasTexture;
  private readonly venueBackdropPanels: VenueBackdropPanel[] = [];
  private readonly spectatorLightBands: SpectatorLightBand[] = [];
  private readonly scoreZoneLights: ScoreZoneLight[] = [];
  private readonly reactiveWallBars: ReactiveWallBar[] = [];
  private readonly playerPaddle: PaddleVisual;
  private readonly botPaddle: PaddleVisual;
  private readonly ballMesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshPhysicalMaterial>;
  private readonly scoreHoldOverlay: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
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
  private readonly scoreHoldPosition = new THREE.Vector3();
  private cameraHomeZ = 0;
  private pixelRatioCap = 1;
  private currentPixelRatio = 1;
  private slowFrameCount = 0;
  private fastFrameCount = 0;
  private impactHoldTimer = 0;
  private impactHoldDuration = 0.034;
  private scoreHoldTimer = 0;
  private cameraPunch = 0;
  private ballSquash = 0;
  private scoreFlash = 0;
  private localPlayer: PlayerIndex = 0;
  private viewport: SceneViewport;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.viewport = this.measureViewport();
    this.scene.fog = new THREE.FogExp2("#061014", fogDensity);
    this.environmentTexture = makeEnvironmentTexture();
    this.scene.background = this.environmentTexture;
    this.scene.environment = this.environmentTexture;
    this.scene.add(this.broadcastVenueGroup);
    this.scene.add(this.rails);
    this.scene.add(this.reactiveWallGroup);

    this.camera = new THREE.PerspectiveCamera(57, this.viewport.width / this.viewport.height, 0.1, 80);
    this.camera.lookAt(0, 0, 0);
    this.cameraHomeZ = this.getFramedCameraZ();
    this.camera.position.set(0, 0, this.cameraHomeZ);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: new URLSearchParams(window.location.search).has("verify"),
    });
    this.pixelRatioCap = this.getPixelRatioCap(this.viewport.width, this.viewport.height);
    this.currentPixelRatio = this.pixelRatioCap;
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.setSize(this.viewport.width, this.viewport.height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.03;

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(this.viewport.width, this.viewport.height), bloomBaseStrength, bloomRadius, bloomThreshold);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    const ambient = new THREE.AmbientLight("#d8fdff", 0.26);
    this.scene.add(ambient);

    this.keyLight = new THREE.PointLight("#9df6ff", 2.1, 30, 1.7);
    this.keyLight.position.set(0, 2.8, -8.5);
    this.scene.add(this.keyLight);

    this.farLight = new THREE.PointLight("#ffcf7a", 1.7, 30, 1.8);
    this.farLight.position.set(0, -2.5, 8.5);
    this.scene.add(this.farLight);

    this.buildBroadcastVenue();
    this.buildArena();
    this.buildReactiveWallBars();
    this.playerPaddle = this.makePaddle(colors.cyan, -arena.wallZ + paddles.wallInset, paddles.size);
    this.botPaddle = this.makePaddle(colors.amber, arena.wallZ - paddles.wallInset, paddles.size);

    this.ballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 34, 18),
      new THREE.MeshPhysicalMaterial({
        color: "#f4ffff",
        emissive: "#8edfe7",
        emissiveIntensity: 0.76,
        roughness: 0.16,
        metalness: 0,
        transmission: 0.1,
        thickness: 0.24,
        ior: 1.38,
        clearcoat: 1,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.25,
      }),
    );
    this.scene.add(this.ballMesh);

    this.scoreHoldOverlay = new THREE.Mesh(
      new THREE.SphereGeometry(0.214, 34, 18),
      new THREE.MeshBasicMaterial({
        color: scoreHoldColor,
        transparent: true,
        opacity: 0,
        blending: THREE.NormalBlending,
        depthWrite: false,
      }),
    );
    this.scoreHoldOverlay.visible = false;
    this.scoreHoldOverlay.renderOrder = 3;
    this.scene.add(this.scoreHoldOverlay);

    const initialBallPoint = new THREE.Vector3(0, 0, -arena.wallZ + paddles.wallInset + physics.serveBallOffset);
    for (let i = 0; i < maxTrailPoints; i += 1) {
      this.trailPoints[i].x = initialBallPoint.x;
      this.trailPoints[i].y = initialBallPoint.y;
      this.trailPoints[i].z = initialBallPoint.z;
    }
    this.trailGeometry = makeDynamicLineGeometry(this.trailPositions);
    this.trailMaterial = makeLineMaterial("#6bf2ff", 0.52, { additive: true });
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
      opacity: 0.06,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const trailRibbon = new THREE.Mesh(this.trailRibbonGeometry, this.trailRibbonMaterial);
    trailRibbon.frustumCulled = false;
    this.scene.add(trailRibbon);

    this.waveGeometry = makeDynamicLineGeometry(this.wavePositions);
    this.waveMaterial = makeLineMaterial("#ffcf7a", 0.28, { additive: true });
    const waveLine = new THREE.Line(this.waveGeometry, this.waveMaterial);
    waveLine.frustumCulled = false;
    this.scene.add(waveLine);

    this.depthFrameMaterial = makeLineMaterial("#eaffff", 0.66);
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

  resize() {
    this.viewport = this.measureViewport();
    this.camera.aspect = this.viewport.width / this.viewport.height;
    this.camera.updateProjectionMatrix();
    this.cameraHomeZ = this.getFramedCameraZ();
    this.pixelRatioCap = this.getPixelRatioCap(this.viewport.width, this.viewport.height);
    this.setPixelRatio(Math.min(this.currentPixelRatio, this.pixelRatioCap));
    this.renderer.setSize(this.viewport.width, this.viewport.height, false);
    this.composer.setSize(this.viewport.width, this.viewport.height);
    this.bloomPass.setSize(this.viewport.width, this.viewport.height);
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
      scoreHoldTimer: this.scoreHoldTimer,
      scoreHoldPosition: {
        x: this.scoreHoldPosition.x,
        y: this.scoreHoldPosition.y,
        z: this.scoreHoldPosition.z,
      },
      reactiveWallBars: {
        count: this.reactiveWallBars.length,
        peak: this.reactiveWallBars.reduce((peak, bar) => Math.max(peak, bar.value), 0),
      },
      broadcastVenue: {
        backdropPanels: this.venueBackdropPanels.length,
        spectatorBands: this.spectatorLightBands.length,
        scoreZones: this.scoreZoneLights.length,
        peak: this.spectatorLightBands.reduce((peak, band) => Math.max(peak, band.value), 0),
      },
      viewport: { ...this.viewport },
    };
  }

  getViewportRect() {
    return { ...this.viewport };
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
    const hasScore = events.some((event) => event.type === "score");
    for (const event of events) {
      if (event.type === "trailCleared") {
        this.clearTrail();
      } else if (event.type === "ballReset") {
        if (!hasScore) {
          this.scoreHoldTimer = 0;
        }
      } else if (event.type === "wallBounce") {
        this.makeWallImpactPulse(event.x, event.y, event.z, event.axis, event.axis === "x" ? colors.cyanDim : colors.amberDim);
        this.registerImpact(event.x, event.y, event.z, 0.28, 0.02);
        this.vibrate(5);
      } else if (event.type === "serve") {
        this.scoreHoldTimer = 0;
        this.registerImpact(event.ball.pos.x, event.ball.pos.y, event.ball.pos.z, 0.3, 0.024);
      } else if (event.type === "paddleHit") {
        this.flashPaddleCell(event.player === 0 ? this.playerPaddle : this.botPaddle, event.ball.pos.x, event.ball.pos.y, event.player === this.localPlayer ? 0.52 : 0.42);
        this.registerImpact(event.ball.pos.x, event.ball.pos.y, event.ball.pos.z, event.player === this.localPlayer ? 0.58 : 0.4, 0.034);
        if (event.player === this.localPlayer) {
          this.vibrate(12);
        }
      } else if (event.type === "score") {
        this.scoreHoldPosition.set(event.impact.x, event.impact.y, event.impact.z);
        this.scoreHoldTimer = scoreHoldDuration;
        this.cameraPunch = Math.max(this.cameraPunch, 0.48);
        this.scoreFlash = Math.max(this.scoreFlash, 1);
        this.vibrate(32);
      }
    }
  }

  makeWallImpactPulse(x: number, y: number, z: number, axis: "x" | "y", color: THREE.ColorRepresentation) {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.68,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.225, 72), material);
    mesh.position.set(x, y, z);
    if (axis === "x") {
      mesh.rotation.y = Math.PI / 2;
    } else {
      mesh.rotation.x = Math.PI / 2;
    }
    this.scene.add(mesh);
    this.pulses.push({ mesh, age: 0, duration: 0.24, maxScale: 1.7, material });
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
    const scoreHoldTimer = this.scoreHoldTimer;
    let displayedBall = visualBall;
    if (scoreHoldTimer > 0) {
      displayedBall = {
        ...visualBall,
        pos: {
          x: this.scoreHoldPosition.x,
          y: this.scoreHoldPosition.y,
          z: this.scoreHoldPosition.z,
        },
      };
    } else if (this.impactHoldTimer > 0) {
      displayedBall = {
        ...visualBall,
        pos: {
          x: THREE.MathUtils.lerp(visualBall.pos.x, this.impactHoldPosition.x, this.impactHoldTimer / this.impactHoldDuration),
          y: THREE.MathUtils.lerp(visualBall.pos.y, this.impactHoldPosition.y, this.impactHoldTimer / this.impactHoldDuration),
          z: THREE.MathUtils.lerp(visualBall.pos.z, this.impactHoldPosition.z, this.impactHoldTimer / this.impactHoldDuration),
        },
      };
    }
    const visualContext: VisualContext =
      displayedBall === context.ball
        ? context
        : {
            state: context.state,
            ball: displayedBall,
            player: context.player,
            bot: context.bot,
          };
    const audioReactive = adjustments.audioReactive ?? silentAudioReactiveState;

    this.impactHoldTimer = Math.max(0, this.impactHoldTimer - dt);
    this.scoreHoldTimer = Math.max(0, this.scoreHoldTimer - dt);
    this.cameraPunch = THREE.MathUtils.lerp(this.cameraPunch, 0, 1 - Math.exp(-8.4 * dt));
    this.ballSquash = THREE.MathUtils.lerp(this.ballSquash, 0, 1 - Math.exp(-12 * dt));
    this.scoreFlash = THREE.MathUtils.lerp(this.scoreFlash, 0, 1 - Math.exp(-3.8 * dt));

    this.updatePaddleMesh(this.playerPaddle, context.player, dt);
    this.updatePaddleMesh(this.botPaddle, context.bot, dt);
    this.ballMesh.position.set(displayedBall.pos.x, displayedBall.pos.y, displayedBall.pos.z);
    this.scoreHoldOverlay.position.copy(this.ballMesh.position);
    const localPaddle = this.getLocalPaddle(context);
    const remotePaddle = this.getRemotePaddle(context);
    const nearAmount = this.getBallNearAmount(displayedBall, localPaddle, remotePaddle);
    this.updateReadabilityCues(nearAmount, visualContext, now);
    this.updateReactiveWallBars(dt, audioReactive, visualContext, now);
    this.updateBroadcastVenue(dt, audioReactive, visualContext, nearAmount, now);
    const spinAmount = THREE.MathUtils.clamp(lengthVec2(context.ball.spin) / physics.maxSpin, 0, 1);
    const paceAmount = THREE.MathUtils.clamp((lengthVec3(context.ball.vel) - 8.8) / 6.8, 0, 1);
    const ballMaterial = this.ballMesh.material;
    ballMaterial.emissiveIntensity = THREE.MathUtils.lerp(0.42, 1.38, Math.max(spinAmount * 0.8, paceAmount, nearAmount * 0.62));
    const scoreHoldAmount = scoreHoldTimer > 0 ? THREE.MathUtils.clamp(scoreHoldTimer / Math.max(scoreHoldFadeSeconds, 0.001), 0, 1) : 0;
    ballMaterial.envMapIntensity = THREE.MathUtils.lerp(1.25, 0.42, scoreHoldAmount);
    ballMaterial.transmission = THREE.MathUtils.lerp(0.1, 0.02, scoreHoldAmount);
    if (scoreHoldTimer > 0) {
      ballMaterial.color.lerp(scoreHoldColor, scoreHoldAmount);
      ballMaterial.emissive.lerp(scoreHoldColor, scoreHoldAmount);
      ballMaterial.emissiveIntensity = Math.max(ballMaterial.emissiveIntensity, THREE.MathUtils.lerp(0.42, 2.85, scoreHoldAmount));
    }
    const squash = this.ballSquash;
    this.ballMesh.scale.set(1 + squash * 0.3, 1 + squash * 0.24, 1 + paceAmount * 0.12 - squash * 0.2);
    this.scoreHoldOverlay.visible = scoreHoldAmount > 0;
    this.scoreHoldOverlay.material.opacity = THREE.MathUtils.lerp(0, 0.84, scoreHoldAmount);
    this.scoreHoldOverlay.scale.setScalar(1.035 + squash * 0.12);

    this.trailMaterial.opacity = THREE.MathUtils.lerp(0.24, 0.58, Math.max(paceAmount, nearAmount * 0.52));
    this.trailRibbonMaterial.opacity = THREE.MathUtils.lerp(0.025, 0.095, Math.max(paceAmount, spinAmount, nearAmount * 0.44));
    this.trailRibbonMaterial.color.copy(this.depthColor).lerp(colors.pearl, 0.18);
    this.waveMaterial.opacity = THREE.MathUtils.lerp(0.12, 0.34, spinAmount);
    this.waveMaterial.color.copy(colors.amber).lerp(this.depthColor, 0.62 + spinAmount * 0.22);

    this.rails.rotation.z = Math.sin(now * 0.00018) * 0.006;
    this.keyLight.intensity = THREE.MathUtils.lerp(this.keyLight.intensity, 1.9 + spinAmount * 0.48, 1 - Math.exp(-2.8 * dt));
    this.farLight.intensity = THREE.MathUtils.lerp(this.farLight.intensity, 1.55 + paceAmount * 0.38, 1 - Math.exp(-2.8 * dt));
    this.bloomPass.strength = THREE.MathUtils.lerp(bloomBaseStrength, bloomPeakStrength, Math.max(this.scoreFlash * 0.7, paceAmount * 0.34));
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

  private measureViewport(): SceneViewport {
    const rect = this.canvas.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: Math.max(rect.width || window.innerWidth, 1),
      height: Math.max(rect.height || window.innerHeight, 1),
    };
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

  private colorForDepth(z: number, pearlMix = 0.28) {
    const t = THREE.MathUtils.clamp((z + arena.wallZ) / arena.depth, 0, 1);
    return colors.cyan.clone().lerp(colors.amber, t).lerp(colors.pearl, pearlMix);
  }

  private buildBroadcastVenue() {
    this.broadcastVenueGroup.renderOrder = -4;
    this.buildVenueBackdropPanels();
    this.buildBroadcastDepthFrames();
    this.buildScoreZoneLights();
    this.buildSpectatorLightBands();
  }

  private buildVenueBackdropPanels() {
    const sidePanelColor = new THREE.Color("#123137");
    const deckPanelColor = new THREE.Color("#152b2f");
    const farPanelColor = new THREE.Color("#0f2227");
    const sidePanelWidth = arena.width * 0.94;
    const sidePanelHeight = arena.height * 2.8;
    const deckPanelWidth = arena.width * 4.6;
    const deckPanelHeight = arena.height * 0.7;
    const depthStops = [-arena.wallZ * 0.78, -arena.wallZ * 0.18, arena.wallZ * 0.42];

    depthStops.forEach((z, index) => {
      const depthColor = this.colorForDepth(z, 0.34).lerp(sidePanelColor, 0.55);
      const widthScale = 1 - index * 0.08;
      const opacity = 0.086 - index * 0.012;
      this.makeVenueBackdropPanel(-venueBackdropSideOffset - index * 0.18, 0, z, sidePanelWidth * widthScale, sidePanelHeight, depthColor, opacity, index * 0.13);
      this.makeVenueBackdropPanel(venueBackdropSideOffset + index * 0.18, 0, z, sidePanelWidth * widthScale, sidePanelHeight, depthColor, opacity, 0.28 + index * 0.13);

      const deckColor = this.colorForDepth(z, 0.42).lerp(deckPanelColor, 0.62);
      this.makeVenueBackdropPanel(0, -venueBackdropDeckOffset - index * 0.1, z, deckPanelWidth * (0.92 - index * 0.06), deckPanelHeight, deckColor, 0.06 - index * 0.007, 0.12 + index * 0.11);
      this.makeVenueBackdropPanel(0, venueBackdropDeckOffset + index * 0.1, z, deckPanelWidth * (0.92 - index * 0.06), deckPanelHeight, deckColor, 0.058 - index * 0.007, 0.34 + index * 0.11);
    });

    this.makeVenueBackdropPanel(0, 0, arena.wallZ + 0.52, arena.width * 4.35, arena.height * 2.7, farPanelColor, 0.045, 0.62);
  }

  private makeVenueBackdropPanel(
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    color: THREE.Color,
    baseOpacity: number,
    pulseBias: number,
  ) {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: baseOpacity,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    mesh.position.set(x, y, z);
    mesh.renderOrder = -5;
    this.broadcastVenueGroup.add(mesh);
    this.venueBackdropPanels.push({ mesh, material, baseOpacity, pulseBias });
  }

  private buildBroadcastDepthFrames() {
    const hw = arena.width / 2 + broadcastVenueFrameExpansion;
    const hh = arena.height / 2 + broadcastVenueFrameExpansion * 0.86;
    const nearZ = -arena.wallZ + broadcastVenueFrameDepthInset;
    const farZ = arena.wallZ - broadcastVenueFrameDepthInset;

    for (let i = 0; i < broadcastVenueFrameCount; i += 1) {
      const t = i / Math.max(broadcastVenueFrameCount - 1, 1);
      const z = THREE.MathUtils.lerp(nearZ, farZ, t);
      const breathingInset = Math.sin(t * Math.PI) * 0.18;
      const frameHalfWidth = hw + breathingInset;
      const frameHalfHeight = hh + breathingInset * 0.72;
      const frameColor = this.colorForDepth(z, 0.42);
      const points = [
        new THREE.Vector3(-frameHalfWidth, -frameHalfHeight, z),
        new THREE.Vector3(frameHalfWidth, -frameHalfHeight, z),
        new THREE.Vector3(frameHalfWidth, -frameHalfHeight, z),
        new THREE.Vector3(frameHalfWidth, frameHalfHeight, z),
        new THREE.Vector3(frameHalfWidth, frameHalfHeight, z),
        new THREE.Vector3(-frameHalfWidth, frameHalfHeight, z),
        new THREE.Vector3(-frameHalfWidth, frameHalfHeight, z),
        new THREE.Vector3(-frameHalfWidth, -frameHalfHeight, z),
      ];
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      const material = makeLineMaterial(frameColor, i === 0 || i === broadcastVenueFrameCount - 1 ? 0.22 : 0.12);
      const line = new THREE.LineSegments(geometry, material);
      line.renderOrder = -3;
      this.broadcastVenueGroup.add(line);
    }

    const cornerColor = colors.pearl.clone().lerp(colors.cyan, 0.24);
    const railOpacity = 0.14;
    [-1, 1].forEach((xSign) => {
      [-1, 1].forEach((ySign) => {
        const geometry = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(xSign * hw, ySign * hh, nearZ),
          new THREE.Vector3(xSign * hw, ySign * hh, farZ),
        ]);
        const line = new THREE.Line(geometry, makeLineMaterial(cornerColor, railOpacity));
        line.renderOrder = -3;
        this.broadcastVenueGroup.add(line);
      });
    });
  }

  private buildScoreZoneLights() {
    const hw = arena.width / 2;
    const hh = arena.height / 2;
    const zDepth = 0.045;
    const ringOutset = 0.42;

    ([-1, 1] as const).forEach((side) => {
      const color = side < 0 ? colors.cyan : colors.amber;
      const z = side * (arena.wallZ + scoreZoneDepthOffset);
      this.makeScoreZoneLight(0, -hh - ringOutset / 2, z, arena.width + ringOutset * 2, scoreZoneStripThickness, zDepth, color, side, 0.036);
      this.makeScoreZoneLight(0, hh + ringOutset / 2, z, arena.width + ringOutset * 2, scoreZoneStripThickness, zDepth, color, side, 0.036);
      this.makeScoreZoneLight(-hw - ringOutset / 2, 0, z, scoreZoneStripThickness, arena.height + ringOutset * 2, zDepth, color, side, 0.032);
      this.makeScoreZoneLight(hw + ringOutset / 2, 0, z, scoreZoneStripThickness, arena.height + ringOutset * 2, zDepth, color, side, 0.032);
    });
  }

  private makeScoreZoneLight(
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    color: THREE.Color,
    side: -1 | 1,
    baseOpacity: number,
  ) {
    const baseColor = color.clone().lerp(colors.pearl, 0.12);
    const material = new THREE.MeshBasicMaterial({
      color: baseColor,
      transparent: true,
      opacity: baseOpacity,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
    mesh.position.set(x, y, z);
    mesh.renderOrder = -2;
    this.broadcastVenueGroup.add(mesh);
    this.scoreZoneLights.push({ mesh, material, baseColor, side, baseOpacity });
  }

  private buildSpectatorLightBands() {
    const hw = arena.width / 2;
    const hh = arena.height / 2;
    const nearZ = -arena.wallZ + spectatorBandDepthInset;
    const farZ = arena.wallZ - spectatorBandDepthInset;

    ([-1, 1] as const).forEach((deckSign) => {
      for (let row = 0; row < 2; row += 1) {
        for (let i = 0; i < spectatorBandCount; i += 1) {
          const t = i / Math.max(spectatorBandCount - 1, 1);
          const z = THREE.MathUtils.lerp(nearZ, farZ, t);
          const width = arena.width * (0.46 + ((i + row) % 4) * 0.035);
          const x = Math.sin(i * 1.37 + row * 0.8) * 0.18;
          const y = deckSign * (hh + 0.54 + row * 0.26);
          const color = this.colorForDepth(z, 0.2);
          this.makeSpectatorLightBand(x, y, z, width, 0.044, 0.07, color, row * 0.17 + t * 0.38, 0.04);
        }
      }
    });

    ([-1, 1] as const).forEach((side) => {
      for (let row = 0; row < 2; row += 1) {
        for (let i = 0; i < spectatorBandCount - 2; i += 1) {
          const t = i / Math.max(spectatorBandCount - 3, 1);
          const z = THREE.MathUtils.lerp(nearZ + 0.38, farZ - 0.38, t);
          const y = THREE.MathUtils.lerp(-hh * 0.66, hh * 0.66, ((i + row * 2) % 6) / 5);
          const x = side * (hw + 0.6 + row * 0.24);
          const height = 0.14 + ((i + row) % 3) * 0.035;
          const color = this.colorForDepth(z, 0.24);
          this.makeSpectatorLightBand(x, y, z, 0.052, height, 0.075, color, 0.34 + row * 0.13 + t * 0.46, 0.036);
        }
      }
    });
  }

  private makeSpectatorLightBand(
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    color: THREE.Color,
    phase: number,
    baseOpacity: number,
  ) {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: baseOpacity,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
    mesh.position.set(x, y, z);
    mesh.renderOrder = -2;
    this.broadcastVenueGroup.add(mesh);
    this.spectatorLightBands.push({
      mesh,
      material,
      baseColor: color.clone(),
      z,
      phase,
      baseOpacity,
      value: baseOpacity,
    });
  }

  private buildArena() {
    const wallMaterial = new THREE.MeshPhysicalMaterial({
      color: "#9fffff",
      roughness: 0.38,
      metalness: 0,
      transmission: 0.03,
      thickness: 0.38,
      envMapIntensity: 0.82,
      transparent: true,
      opacity: 0.13,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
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
      roughness: 0.42,
      transmission: 0.04,
      thickness: 0.28,
      envMapIntensity: 0.78,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });

    const nearGoal = new THREE.Mesh(goalWall, farGoalMaterial.clone());
    nearGoal.position.z = -arena.wallZ;
    this.scene.add(nearGoal);

    const farGoal = new THREE.Mesh(goalWall, farGoalMaterial);
    farGoal.position.z = arena.wallZ;
    this.scene.add(farGoal);

    this.buildBoundaryRails();

    for (let i = 0; i <= arenaDepthFrameCount; i += 1) {
      const z = THREE.MathUtils.lerp(-arena.wallZ, arena.wallZ, i / arenaDepthFrameCount);
      const color = i % 2 === 0 ? "#6bf2ff" : "#ffcf7a";
      this.makeRectFrame(z, color, i === 0 || i === arenaDepthFrameCount ? 0.76 : arenaInnerFrameOpacity);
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
      this.makeRail(start, end, index % 2 === 0 ? "#6bf2ff" : "#ffcf7a", arenaCornerRailOpacity);
    });
  }

  private buildReactiveWallBars() {
    const usableDepth = arena.depth - reactiveWallDepthPadding * 2;
    const stride = usableDepth / audioReactiveBandCount;
    const barDepth = Math.max(stride * 0.5, 0.08);
    const barThickness = 0.032;

    ([-1, 1] as const).forEach((side) => {
      for (let i = 0; i < audioReactiveBandCount; i += 1) {
        const baseColor = (side < 0 ? colors.cyan : colors.amber).clone();
        const material = new THREE.MeshBasicMaterial({
          color: baseColor,
          transparent: true,
          opacity: 0.018,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(barThickness, 1, barDepth), material);
        const z = -arena.wallZ + reactiveWallDepthPadding + stride * (i + 0.5);
        mesh.position.set(side * (arena.width / 2 - reactiveWallInset), -arena.height / 2 + reactiveWallBottomMargin + reactiveWallMinHeight / 2, z);
        mesh.renderOrder = 2;
        this.reactiveWallGroup.add(mesh);
        this.reactiveWallBars.push({
          mesh,
          material,
          baseColor,
          side,
          bandIndex: side < 0 ? i : audioReactiveBandCount - 1 - i,
          phase: i / audioReactiveBandCount + (side < 0 ? 0 : 0.5),
          value: 0,
        });
      }
    });
  }

  private buildBoundaryRails() {
    const hw = arena.width / 2;
    const hh = arena.height / 2;
    const dz = arena.wallZ;
    const t = arenaRailThickness;
    const endFrameDepth = t * 1.35;
    const nearColor = colors.cyan;
    const farColor = colors.amber;
    const cornerColor = colors.pearl;

    [-dz, dz].forEach((z) => {
      const color = z < 0 ? nearColor : farColor;
      this.makeBoundaryBlock(0, -hh, z, arena.width + t * 2, t, endFrameDepth, color, 0.68);
      this.makeBoundaryBlock(0, hh, z, arena.width + t * 2, t, endFrameDepth, color, 0.68);
      this.makeBoundaryBlock(-hw, 0, z, t, arena.height + t * 2, endFrameDepth, color, 0.68);
      this.makeBoundaryBlock(hw, 0, z, t, arena.height + t * 2, endFrameDepth, color, 0.68);
    });

    this.makeBoundaryBlock(-hw, -hh, 0, t, t, arena.depth + t * 2, cornerColor, 0.46);
    this.makeBoundaryBlock(hw, -hh, 0, t, t, arena.depth + t * 2, cornerColor, 0.46);
    this.makeBoundaryBlock(hw, hh, 0, t, t, arena.depth + t * 2, cornerColor, 0.46);
    this.makeBoundaryBlock(-hw, hh, 0, t, t, arena.depth + t * 2, cornerColor, 0.46);
  }

  private makeBoundaryBlock(
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    color: THREE.ColorRepresentation,
    opacity: number,
  ) {
    const material = new THREE.MeshPhysicalMaterial({
      color,
      roughness: 0.32,
      metalness: 0,
      transmission: 0.02,
      thickness: 0.16,
      envMapIntensity: 0.7,
      transparent: true,
      opacity,
      blending: THREE.NormalBlending,
      depthWrite: true,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
    mesh.position.set(x, y, z);
    this.scene.add(mesh);
  }

  private makePaddle(color: THREE.ColorRepresentation, z: number, size: number): PaddleVisual {
    const group = new THREE.Group();
    group.position.z = z;

    const fillMaterial = new THREE.MeshPhysicalMaterial({
      color,
      roughness: 0.28,
      metalness: 0,
      transmission: 0.12,
      thickness: 0.2,
      envMapIntensity: 0.94,
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });

    const fill = new THREE.Mesh(new THREE.PlaneGeometry(size, size), fillMaterial);
    group.add(fill);

    const edge = new THREE.EdgesGeometry(new THREE.PlaneGeometry(size, size));
    const rim = new THREE.LineSegments(edge, makeLineMaterial(color, 0.98));
    rim.position.z = 0.022;
    group.add(rim);

    const cellLights = this.makePaddleCellLights(color, size);
    cellLights.forEach((cell) => group.add(cell.mesh));

    const grid = this.makePaddleGrid(color, size);
    group.add(grid);

    this.scene.add(group);
    return {
      group,
      fill,
      rim,
      grid,
      cellLights,
      baseColor: new THREE.Color(color),
      size,
    };
  }

  private makePaddleGrid(color: THREE.ColorRepresentation, size: number) {
    const half = size / 2;
    const cellSize = size / paddleGridDivisions;
    const points: THREE.Vector3[] = [];
    for (let i = 1; i < paddleGridDivisions; i += 1) {
      const offset = -half + cellSize * i;
      points.push(new THREE.Vector3(offset, -half, 0.018), new THREE.Vector3(offset, half, 0.018));
      points.push(new THREE.Vector3(-half, offset, 0.018), new THREE.Vector3(half, offset, 0.018));
    }

    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    return new THREE.LineSegments(geometry, makeLineMaterial(color, 0.5));
  }

  private makePaddleCellLights(color: THREE.ColorRepresentation, size: number): PaddleCellLight[] {
    const cellSize = size / paddleGridDivisions;
    const half = size / 2;
    const lightColor = new THREE.Color(color).lerp(colors.pearl, 0.5);
    const lights: PaddleCellLight[] = [];
    for (let row = 0; row < paddleGridDivisions; row += 1) {
      for (let col = 0; col < paddleGridDivisions; col += 1) {
        const material = new THREE.MeshBasicMaterial({
          color: lightColor,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(cellSize * 0.88, cellSize * 0.88), material);
        mesh.position.set(-half + cellSize * (col + 0.5), -half + cellSize * (row + 0.5), 0.014);
        lights.push({ mesh, material, timer: 0, peakOpacity: 0 });
      }
    }
    return lights;
  }

  private updateReactiveWallBars(dt: number, audioReactive: AudioReactiveState, context: VisualContext, now: number) {
    const depthSpan = Math.max(arena.depth - reactiveWallDepthPadding * 2, 0.001);
    const depthPosition = THREE.MathUtils.clamp((context.ball.pos.z + arena.wallZ - reactiveWallDepthPadding) / depthSpan, 0, 1);
    const ballBand = depthPosition * (audioReactiveBandCount - 1);
    const paceAmount = THREE.MathUtils.clamp((lengthVec3(context.ball.vel) - 8.8) / 7.4, 0, 1);
    const spinAmount = THREE.MathUtils.clamp(lengthVec2(context.ball.spin) / physics.maxSpin, 0, 1);
    const activeScale = audioReactive.active ? 1 : 0;
    const beatPhase = audioReactive.beatPhase;
    const beatPulse = Math.max(0, Math.cos(beatPhase * Math.PI * 2));
    const globalEnergy = THREE.MathUtils.clamp(
      audioReactive.bass * 0.22 + audioReactive.kick * 0.18 + audioReactive.mid * 0.22 + audioReactive.high * 0.18 + audioReactive.shimmer * 0.16,
      0,
      1,
    );

    for (const bar of this.reactiveWallBars) {
      const normalizedBand = bar.bandIndex / Math.max(audioReactiveBandCount - 1, 1);
      const lowZone = 1 - normalizedBand;
      const highZone = normalizedBand;
      const ballFocus = Math.max(0, 1 - Math.abs(bar.bandIndex - ballBand) / 2.6);
      const wave = Math.max(0, Math.sin((beatPhase + bar.phase) * Math.PI * 2));
      const bandValue = audioReactive.bands[bar.bandIndex] ?? 0;
      const gameplayEnergy = (paceAmount * 0.06 + spinAmount * 0.04) * ballFocus;
      const target =
        activeScale *
        THREE.MathUtils.clamp(
          0.018 +
            audioReactive.rally * 0.09 +
            bandValue * 0.7 +
            audioReactive.bass * lowZone * 0.18 +
            audioReactive.kick * lowZone * 0.2 +
            audioReactive.shimmer * highZone * 0.2 +
            audioReactive.impact * ballFocus * 0.24 +
            wave * (0.026 + audioReactive.rally * 0.034) +
            beatPulse * lowZone * 0.024 +
            gameplayEnergy,
          0,
          1,
        );
      const response = target > bar.value ? 1 - Math.exp(-18 * dt) : 1 - Math.exp(-7.2 * dt);
      bar.value = THREE.MathUtils.lerp(bar.value, target, response);

      const eased = Math.pow(bar.value, 0.74);
      const height = reactiveWallMinHeight + reactiveWallMaxHeight * eased;
      bar.mesh.scale.set(1 + eased * 0.22, height, 1 + eased * 0.08);
      bar.mesh.position.y = -arena.height / 2 + reactiveWallBottomMargin + height / 2;
      bar.material.opacity = THREE.MathUtils.clamp(0.012 + eased * 0.25 + globalEnergy * 0.028 + audioReactive.impact * ballFocus * 0.075, 0.006, 0.34);
      bar.material.color.copy(bar.baseColor).lerp(colors.pearl, THREE.MathUtils.clamp(eased * 0.38 + audioReactive.shimmer * 0.22, 0, 0.72));
      bar.mesh.position.x = bar.side * (arena.width / 2 - reactiveWallInset - eased * 0.018);
    }

    this.reactiveWallGroup.rotation.z = Math.sin(now * 0.00026) * 0.0025;
  }

  private updateBroadcastVenue(dt: number, audioReactive: AudioReactiveState, context: VisualContext, nearAmount: number, now: number) {
    const ballDepthT = THREE.MathUtils.clamp((context.ball.pos.z + arena.wallZ) / arena.depth, 0, 1);
    const paceAmount = THREE.MathUtils.clamp((lengthVec3(context.ball.vel) - 8.8) / 7.4, 0, 1);
    const spinAmount = THREE.MathUtils.clamp(lengthVec2(context.ball.spin) / physics.maxSpin, 0, 1);
    const beatPhase = audioReactive.beatPhase;
    const beatPulse = audioReactive.active ? Math.max(0, Math.cos(beatPhase * Math.PI * 2)) : 0;
    const audioEnergy = audioReactive.active
      ? THREE.MathUtils.clamp(
          audioReactive.bass * 0.18 +
            audioReactive.kick * 0.18 +
            audioReactive.mid * 0.18 +
            audioReactive.high * 0.18 +
            audioReactive.shimmer * 0.16 +
            audioReactive.rally * 0.12,
          0,
          1,
        )
      : 0;

    for (const panel of this.venueBackdropPanels) {
      const panelPulse = audioEnergy * 0.035 + this.scoreFlash * 0.055 + Math.max(0, Math.sin(beatPhase * Math.PI * 2 + panel.pulseBias * Math.PI * 2)) * 0.01 * (audioReactive.active ? 1 : 0);
      const target = THREE.MathUtils.clamp(panel.baseOpacity + panelPulse, panel.baseOpacity, 0.19);
      const response = target > panel.material.opacity ? 1 - Math.exp(-8.5 * dt) : 1 - Math.exp(-3.8 * dt);
      panel.material.opacity = THREE.MathUtils.lerp(panel.material.opacity, target, response);
      const scalePulse = THREE.MathUtils.clamp((panel.material.opacity - panel.baseOpacity) / 0.12, 0, 1);
      panel.mesh.scale.set(1 + scalePulse * 0.012, 1 + scalePulse * 0.018, 1);
    }

    for (const band of this.spectatorLightBands) {
      const bandDepthT = THREE.MathUtils.clamp((band.z + arena.wallZ) / arena.depth, 0, 1);
      const ballFocus = Math.max(0, 1 - Math.abs(bandDepthT - ballDepthT) / 0.2);
      const wave = Math.max(0, Math.sin((beatPhase + band.phase + now * 0.00003) * Math.PI * 2));
      const target =
        band.baseOpacity +
        audioEnergy * (0.036 + wave * 0.02) +
        beatPulse * 0.014 +
        ballFocus * paceAmount * 0.045 +
        spinAmount * 0.012 +
        this.scoreFlash * 0.052;
      const response = target > band.value ? 1 - Math.exp(-12 * dt) : 1 - Math.exp(-4.8 * dt);
      band.value = THREE.MathUtils.lerp(band.value, THREE.MathUtils.clamp(target, band.baseOpacity, 0.24), response);
      const pulse = THREE.MathUtils.clamp((band.value - band.baseOpacity) / 0.18, 0, 1);
      band.material.opacity = band.value;
      band.material.color.copy(band.baseColor).lerp(colors.pearl, THREE.MathUtils.clamp(pulse * 0.42 + audioReactive.shimmer * 0.18, 0, 0.62));
      band.mesh.scale.set(1 + pulse * 0.05, 1 + pulse * 0.2, 1 + pulse * 0.08);
    }

    for (const zone of this.scoreZoneLights) {
      const zoneFocus = zone.side < 0 ? nearAmount : 1 - nearAmount;
      const target = zone.baseOpacity + zoneFocus * 0.026 + this.scoreFlash * 0.115;
      const response = target > zone.material.opacity ? 1 - Math.exp(-14 * dt) : 1 - Math.exp(-5.4 * dt);
      zone.material.opacity = THREE.MathUtils.lerp(zone.material.opacity, THREE.MathUtils.clamp(target, zone.baseOpacity, 0.2), response);
      zone.material.color.copy(zone.baseColor).lerp(colors.pearl, THREE.MathUtils.clamp(zoneFocus * 0.14 + this.scoreFlash * 0.36, 0, 0.56));
    }

    this.broadcastVenueGroup.rotation.z = Math.sin(now * 0.00016) * 0.0018;
  }

  private updatePaddleMesh(visual: PaddleVisual, paddle: PaddleState, dt: number) {
    visual.group.position.x = paddle.pos.x;
    visual.group.position.y = paddle.pos.y;
    const speedPressure = THREE.MathUtils.clamp(lengthVec2(paddle.vel) / 26, 0, 1);
    visual.fill.material.opacity = THREE.MathUtils.lerp(0.48, 0.62, speedPressure);
    visual.rim.material.color.copy(visual.baseColor);
    visual.rim.scale.setScalar(THREE.MathUtils.lerp(1, 1.022, speedPressure));
    visual.grid.material.color.copy(visual.baseColor);
    visual.grid.material.opacity = THREE.MathUtils.lerp(0.42, 0.58, speedPressure);
    this.updatePaddleCellLights(visual, dt);
  }

  private flashPaddleCell(visual: PaddleVisual, hitX: number, hitY: number, peakOpacity: number) {
    const half = visual.size / 2;
    const cellSize = visual.size / paddleGridDivisions;
    const localX = THREE.MathUtils.clamp(hitX - visual.group.position.x, -half + 0.001, half - 0.001);
    const localY = THREE.MathUtils.clamp(hitY - visual.group.position.y, -half + 0.001, half - 0.001);
    const col = THREE.MathUtils.clamp(Math.floor((localX + half) / cellSize), 0, paddleGridDivisions - 1);
    const row = THREE.MathUtils.clamp(Math.floor((localY + half) / cellSize), 0, paddleGridDivisions - 1);
    const cell = visual.cellLights[row * paddleGridDivisions + col];
    if (!cell) return;
    cell.timer = paddleCellFlashDuration;
    cell.peakOpacity = Math.max(cell.peakOpacity, peakOpacity);
  }

  private updatePaddleCellLights(visual: PaddleVisual, dt: number) {
    for (const cell of visual.cellLights) {
      if (cell.timer > 0) {
        cell.timer = Math.max(0, cell.timer - dt);
      }

      const t = cell.timer / paddleCellFlashDuration;
      const eased = t * t;
      cell.material.opacity = cell.peakOpacity * eased;
      cell.mesh.scale.setScalar(1 + eased * 0.08);
      if (cell.timer <= 0) {
        cell.peakOpacity = 0;
      }
    }
  }

  private updatePulses(dt: number) {
    for (let i = this.pulses.length - 1; i >= 0; i -= 1) {
      const pulse = this.pulses[i];
      pulse.age += dt;
      const t = THREE.MathUtils.clamp(pulse.age / pulse.duration, 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      pulse.mesh.scale.setScalar(THREE.MathUtils.lerp(0.58, pulse.maxScale, eased));
      pulse.material.opacity = (1 - t) * 0.44;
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
    this.depthFrameMaterial.opacity = THREE.MathUtils.lerp(0.34, 0.92, Math.max(nearAmount * 0.62, timingPulse)) * breathingPulse;

    const ballMaterial = this.ballMesh.material;
    ballMaterial.color.copy(colors.pearl).lerp(this.depthColor, 0.7);
    ballMaterial.emissive.copy(this.depthColor);

    this.trailMaterial.color.copy(this.depthColor);

    const localVisual = this.getLocalPaddleVisual();
    const localColor = this.localPlayer === 0 ? colors.cyan : colors.amber;
    const rimMaterial = localVisual.rim.material as THREE.LineBasicMaterial;
    const gridMaterial = localVisual.grid.material as THREE.LineBasicMaterial;
    const closePulse = timingPulse * (0.84 + Math.sin(now * 0.04) * 0.16);
    rimMaterial.color.copy(localColor).lerp(colors.pearl, closePulse);
    rimMaterial.opacity = THREE.MathUtils.lerp(0.88, 1, closePulse);
    localVisual.rim.scale.setScalar(Math.max(localVisual.rim.scale.x, 1 + closePulse * 0.055));
    gridMaterial.color.copy(localColor).lerp(colors.pearl, closePulse * 0.7);
    gridMaterial.opacity = Math.max(gridMaterial.opacity, THREE.MathUtils.lerp(0.48, 0.72, closePulse));

    localVisual.fill.material.opacity = Math.max(localVisual.fill.material.opacity, 0.52 + closePulse * 0.1);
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
        x: this.viewport.left + (projected.x * 0.5 + 0.5) * this.viewport.width,
        y: this.viewport.top + (-projected.y * 0.5 + 0.5) * this.viewport.height,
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
