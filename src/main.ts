import "./style.css";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

type ScreenBounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};

declare global {
  interface Window {
    __curveballDebug?: {
      snapshot: () => {
        ball: [number, number, number];
        player: [number, number];
        playerTarget: [number, number];
        bot: [number, number];
        serving: boolean;
        rally: number;
        paddleLimit: [number, number];
        screen: {
          viewport: [number, number];
          nearGoal: ScreenBounds;
          paddleAtLimits: {
            top: ScreenBounds;
            bottom: ScreenBounds;
            left: ScreenBounds;
            right: ScreenBounds;
          };
        };
      };
    };
  }
}

function requiredElement<T extends Element>(selector: string) {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing required game DOM node: ${selector}`);
  }
  return element;
}

const canvas = requiredElement<HTMLCanvasElement>("#game");
const playerScoreEl = requiredElement<HTMLElement>("#playerScore");
const botScoreEl = requiredElement<HTMLElement>("#botScore");
const statusTextEl = requiredElement<HTMLElement>("#statusText");
const rallyTextEl = requiredElement<HTMLElement>("#rallyText");
const spinMeterEl = requiredElement<HTMLMeterElement>("#spinMeter");
const paceMeterEl = requiredElement<HTMLMeterElement>("#paceMeter");
const serveHintEl = requiredElement<HTMLElement>("#serveHint");
const serveHintKickerEl = requiredElement<HTMLElement>("#serveHint span");
const serveHintActionEl = requiredElement<HTMLElement>("#serveHint strong");

const arena = {
  width: 10,
  height: 10,
  depth: 19,
  wallZ: 9.5,
};

const cameraRig = {
  z: -19.6,
  targetHeightFill: 0.9,
  targetWidthFill: 0.92,
};

const colors = {
  cyan: new THREE.Color("#6bf2ff"),
  cyanDim: new THREE.Color("#225d68"),
  amber: new THREE.Color("#ffcf7a"),
  amberDim: new THREE.Color("#6c4a1d"),
  pearl: new THREE.Color("#eaffff"),
  graphite: new THREE.Color("#061014"),
};

const state = {
  playerScore: 0,
  botScore: 0,
  rally: 0,
  serving: true,
  server: 1 as 1 | -1,
  winner: "",
  lastScorer: "",
};

type Paddle = {
  group: THREE.Group;
  fill: THREE.Mesh;
  rim: THREE.LineSegments;
  pos: THREE.Vector2;
  prev: THREE.Vector2;
  vel: THREE.Vector2;
  target: THREE.Vector2;
  size: number;
  z: number;
};

type Pulse = {
  mesh: THREE.Mesh;
  age: number;
  duration: number;
  maxScale: number;
  material: THREE.MeshBasicMaterial;
};

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2("#061014", 0.045);

const camera = new THREE.PerspectiveCamera(57, window.innerWidth / window.innerHeight, 0.1, 80);
camera.lookAt(0, 0, 0);

function getFramedCameraZ() {
  const halfFovTan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  const distanceForHeight = arena.height / (2 * halfFovTan * cameraRig.targetHeightFill);
  const distanceForWidth = arena.width / (2 * halfFovTan * camera.aspect * cameraRig.targetWidthFill);
  return -arena.wallZ - Math.max(distanceForHeight, distanceForWidth);
}

cameraRig.z = getFramedCameraZ();
camera.position.set(0, 0, cameraRig.z);

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: "high-performance",
  preserveDrawingBuffer: new URLSearchParams(window.location.search).has("verify"),
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.56, 0.54, 0.16);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

const ambient = new THREE.AmbientLight("#b8faff", 0.45);
scene.add(ambient);

const keyLight = new THREE.PointLight("#9df6ff", 2.8, 34, 1.5);
keyLight.position.set(0, 2.8, -8.5);
scene.add(keyLight);

const farLight = new THREE.PointLight("#ffcf7a", 2.2, 34, 1.7);
farLight.position.set(0, -2.5, 8.5);
scene.add(farLight);

const rails = new THREE.Group();
const pulses: Pulse[] = [];
scene.add(rails);

function makeLineMaterial(color: THREE.ColorRepresentation, opacity: number) {
  return new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

function makeRectFrame(z: number, color: THREE.ColorRepresentation, opacity = 0.38) {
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
  rails.add(line);
}

function makeRail(start: THREE.Vector3, end: THREE.Vector3, color: THREE.ColorRepresentation, opacity = 0.28) {
  const geometry = new THREE.BufferGeometry().setFromPoints([start, end]);
  const line = new THREE.Line(geometry, makeLineMaterial(color, opacity));
  rails.add(line);
}

function buildArena() {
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
  scene.add(left);

  const right = new THREE.Mesh(sideWall, wallMaterial.clone());
  right.position.set(arena.width / 2, 0, 0);
  right.rotation.y = -Math.PI / 2;
  scene.add(right);

  const top = new THREE.Mesh(topWall, wallMaterial.clone());
  top.position.set(0, arena.height / 2, 0);
  top.rotation.x = Math.PI / 2;
  scene.add(top);

  const bottom = new THREE.Mesh(topWall, wallMaterial.clone());
  bottom.position.set(0, -arena.height / 2, 0);
  bottom.rotation.x = -Math.PI / 2;
  scene.add(bottom);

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
  scene.add(nearGoal);

  const farGoal = new THREE.Mesh(goalWall, farGoalMaterial);
  farGoal.position.z = arena.wallZ;
  scene.add(farGoal);

  for (let i = 0; i <= 14; i += 1) {
    const z = THREE.MathUtils.lerp(-arena.wallZ, arena.wallZ, i / 14);
    const color = i % 2 === 0 ? "#6bf2ff" : "#ffcf7a";
    makeRectFrame(z, color, i === 0 || i === 14 ? 0.58 : 0.2);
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
    makeRail(start, end, index % 2 === 0 ? "#6bf2ff" : "#ffcf7a", 0.42);
  });

  for (let i = 1; i < 4; i += 1) {
    const t = i / 4;
    const x = THREE.MathUtils.lerp(-hw, hw, t);
    const y = THREE.MathUtils.lerp(-hh, hh, t);
    makeRail(new THREE.Vector3(x, -hh, -dz), new THREE.Vector3(x, -hh, dz), "#6bf2ff", 0.12);
    makeRail(new THREE.Vector3(x, hh, -dz), new THREE.Vector3(x, hh, dz), "#6bf2ff", 0.12);
    makeRail(new THREE.Vector3(-hw, y, -dz), new THREE.Vector3(-hw, y, dz), "#ffcf7a", 0.12);
    makeRail(new THREE.Vector3(hw, y, -dz), new THREE.Vector3(hw, y, dz), "#ffcf7a", 0.12);
  }
}

function makePaddle(color: THREE.ColorRepresentation, z: number, size: number): Paddle {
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

  scene.add(group);
  return {
    group,
    fill,
    rim,
    pos: new THREE.Vector2(0, 0),
    prev: new THREE.Vector2(0, 0),
    vel: new THREE.Vector2(0, 0),
    target: new THREE.Vector2(0, 0),
    size,
    z,
  };
}

const player = makePaddle(colors.cyan, -arena.wallZ + 0.08, 2.05);
const bot = makePaddle(colors.amber, arena.wallZ - 0.08, 2.05);

const ball = {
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
  baseSpeed: 9.2,
};
scene.add(ball.mesh);

const trailPoints: THREE.Vector3[] = [];
const trailGeometry = new THREE.BufferGeometry().setFromPoints([ball.pos.clone(), ball.pos.clone()]);
const trailMaterial = makeLineMaterial("#6bf2ff", 0.75);
const trail = new THREE.Line(trailGeometry, trailMaterial);
scene.add(trail);

const waveGeometry = new THREE.BufferGeometry().setFromPoints([ball.pos.clone(), ball.pos.clone()]);
const waveMaterial = makeLineMaterial("#ffcf7a", 0.48);
const waveTrail = new THREE.Line(waveGeometry, waveMaterial);
scene.add(waveTrail);

const pointer = {
  ndc: new THREE.Vector2(0, 0),
  active: false,
};

const raycaster = new THREE.Raycaster();
const goalPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), arena.wallZ);
const intersection = new THREE.Vector3();

function pointerToGoalWall(clientX: number, clientY: number) {
  pointer.ndc.x = (clientX / window.innerWidth) * 2 - 1;
  pointer.ndc.y = -(clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer.ndc, camera);
  if (raycaster.ray.intersectPlane(goalPlane, intersection)) {
    const limitX = arena.width / 2 - player.size / 2 - 0.08;
    const limitY = arena.height / 2 - player.size / 2 - 0.08;
    player.target.set(
      THREE.MathUtils.clamp(intersection.x, -limitX, limitX),
      THREE.MathUtils.clamp(intersection.y, -limitY, limitY),
    );
  }
}

window.addEventListener("pointermove", (event) => {
  pointer.active = true;
  pointerToGoalWall(event.clientX, event.clientY);
});

window.addEventListener("pointerdown", () => {
  pointer.active = true;
  if (state.winner) {
    state.playerScore = 0;
    state.botScore = 0;
    state.winner = "";
    state.server = 1;
    resetBall();
    return;
  }
  if (state.serving) {
    serve();
  }
});

function clampPaddle(paddle: Paddle) {
  const limitX = arena.width / 2 - paddle.size / 2 - 0.08;
  const limitY = arena.height / 2 - paddle.size / 2 - 0.08;
  paddle.pos.x = THREE.MathUtils.clamp(paddle.pos.x, -limitX, limitX);
  paddle.pos.y = THREE.MathUtils.clamp(paddle.pos.y, -limitY, limitY);
}

function updatePaddleMesh(paddle: Paddle) {
  paddle.group.position.x = paddle.pos.x;
  paddle.group.position.y = paddle.pos.y;
  const speedGlow = THREE.MathUtils.clamp(paddle.vel.length() / 26, 0, 1);
  const fillMaterial = paddle.fill.material as THREE.MeshPhysicalMaterial;
  fillMaterial.opacity = THREE.MathUtils.lerp(0.24, 0.46, speedGlow);
  paddle.rim.scale.setScalar(THREE.MathUtils.lerp(1, 1.035, speedGlow));
}

function makePulse(z: number, color: THREE.ColorRepresentation, maxScale = 8.7, duration = 0.78) {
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
  scene.add(mesh);
  pulses.push({ mesh, age: 0, duration, maxScale, material });
}

function updatePulses(dt: number) {
  for (let i = pulses.length - 1; i >= 0; i -= 1) {
    const pulse = pulses[i];
    pulse.age += dt;
    const t = THREE.MathUtils.clamp(pulse.age / pulse.duration, 0, 1);
    const eased = 1 - Math.pow(1 - t, 3);
    pulse.mesh.scale.setScalar(THREE.MathUtils.lerp(0.2, pulse.maxScale, eased));
    pulse.material.opacity = (1 - t) * 0.54;
    if (t >= 1) {
      scene.remove(pulse.mesh);
      pulse.mesh.geometry.dispose();
      pulse.material.dispose();
      pulses.splice(i, 1);
    }
  }
}

function resetBall() {
  state.rally = 0;
  state.serving = true;
  ball.pos.set(0, 0, state.server === 1 ? -4.2 : 4.2);
  ball.vel.set(0, 0, 0);
  ball.spin.set(0, 0);
  trailPoints.length = 0;
  serveHintEl.classList.remove("is-hidden");
}

function serve() {
  if (state.winner) return;
  state.serving = false;
  serveHintEl.classList.add("is-hidden");
  const dir = state.server;
  const speed = ball.baseSpeed;
  ball.vel.set((Math.random() - 0.5) * 0.7, (Math.random() - 0.5) * 0.7, speed * dir);
  ball.spin.set(0, 0);
  makePulse(dir === 1 ? player.z : bot.z, dir === 1 ? colors.cyan : colors.amber, 6.2, 0.72);
}

function scorePoint(playerWon: boolean) {
  if (playerWon) {
    state.playerScore += 1;
    state.lastScorer = "YOU SCORED";
    state.server = -1;
    makePulse(bot.z, colors.cyan, 9.6, 0.95);
  } else {
    state.botScore += 1;
    state.lastScorer = "BOT SCORED";
    state.server = 1;
    makePulse(player.z, colors.amber, 9.6, 0.95);
  }

  if (state.playerScore >= 7 || state.botScore >= 7) {
    state.winner = state.playerScore > state.botScore ? "MATCH WON" : "MATCH LOST";
    state.serving = true;
    ball.vel.set(0, 0, 0);
    ball.spin.set(0, 0);
    serveHintEl.classList.remove("is-hidden");
    return;
  }

  resetBall();
}

function hitPaddle(paddle: Paddle, outgoingDirection: 1 | -1) {
  const half = paddle.size / 2 + ball.radius * 0.72;
  const dx = ball.pos.x - paddle.pos.x;
  const dy = ball.pos.y - paddle.pos.y;
  if (Math.abs(dx) > half || Math.abs(dy) > half) {
    scorePoint(outgoingDirection === -1);
    return;
  }

  const offset = new THREE.Vector2(dx / half, dy / half);
  const paddleSpeed = paddle.vel.length();
  const spinInput = paddle.vel.clone().multiplyScalar(0.072).add(offset.multiplyScalar(0.34));
  const pace = THREE.MathUtils.clamp(ball.vel.length() + 0.34 + state.rally * 0.055 + paddleSpeed * 0.024, 9.2, 15.4);

  ball.vel.x = THREE.MathUtils.clamp(dx * 1.9 + paddle.vel.x * 0.22, -7.6, 7.6);
  ball.vel.y = THREE.MathUtils.clamp(dy * 1.9 + paddle.vel.y * 0.22, -7.6, 7.6);
  ball.vel.z = outgoingDirection * Math.max(8.4, Math.sqrt(Math.max(pace * pace - ball.vel.x ** 2 - ball.vel.y ** 2, 42)));
  ball.spin.add(spinInput);
  ball.spin.clampLength(0, 4.8);
  state.rally += 1;

  const hitColor = outgoingDirection === 1 ? colors.cyan : colors.amber;
  makePulse(paddle.z, hitColor, THREE.MathUtils.lerp(5.7, 8.9, THREE.MathUtils.clamp(paddleSpeed / 28, 0, 1)), 0.68);
}

function updateBall(dt: number) {
  if (state.serving || state.winner) {
    const serveZ = state.server === 1 ? -4.2 : 4.2;
    ball.pos.x += (player.pos.x * 0.22 - ball.pos.x) * 0.055;
    ball.pos.y += (player.pos.y * 0.22 - ball.pos.y) * 0.055;
    ball.pos.z += (serveZ - ball.pos.z) * 0.08;
    return;
  }

  const curveStrength = 1.85;
  ball.vel.x += ball.spin.x * curveStrength * dt;
  ball.vel.y += ball.spin.y * curveStrength * dt;
  ball.spin.multiplyScalar(Math.pow(0.24, dt));

  const transverseSpeed = Math.hypot(ball.vel.x, ball.vel.y);
  if (transverseSpeed > 8.4) {
    const scale = 8.4 / transverseSpeed;
    ball.vel.x *= scale;
    ball.vel.y *= scale;
  }

  ball.pos.addScaledVector(ball.vel, dt);

  const limitX = arena.width / 2 - ball.radius;
  const limitY = arena.height / 2 - ball.radius;
  if (ball.pos.x > limitX) {
    ball.pos.x = limitX;
    ball.vel.x = -Math.abs(ball.vel.x) * 0.94;
    ball.spin.x *= -0.66;
    makePulse(ball.pos.z, colors.cyanDim, 4.4, 0.42);
  } else if (ball.pos.x < -limitX) {
    ball.pos.x = -limitX;
    ball.vel.x = Math.abs(ball.vel.x) * 0.94;
    ball.spin.x *= -0.66;
    makePulse(ball.pos.z, colors.cyanDim, 4.4, 0.42);
  }

  if (ball.pos.y > limitY) {
    ball.pos.y = limitY;
    ball.vel.y = -Math.abs(ball.vel.y) * 0.94;
    ball.spin.y *= -0.66;
    makePulse(ball.pos.z, colors.amberDim, 4.4, 0.42);
  } else if (ball.pos.y < -limitY) {
    ball.pos.y = -limitY;
    ball.vel.y = Math.abs(ball.vel.y) * 0.94;
    ball.spin.y *= -0.66;
    makePulse(ball.pos.z, colors.amberDim, 4.4, 0.42);
  }

  if (ball.vel.z < 0 && ball.pos.z - ball.radius <= player.z) {
    ball.pos.z = player.z + ball.radius;
    hitPaddle(player, 1);
  } else if (ball.vel.z > 0 && ball.pos.z + ball.radius >= bot.z) {
    ball.pos.z = bot.z - ball.radius;
    hitPaddle(bot, -1);
  }
}

function updatePlayer(dt: number) {
  player.prev.copy(player.pos);
  if (pointer.active) {
    player.pos.copy(player.target);
  } else {
    const follow = 7;
    player.pos.x += (player.target.x - player.pos.x) * (1 - Math.exp(-follow * dt));
    player.pos.y += (player.target.y - player.pos.y) * (1 - Math.exp(-follow * dt));
  }
  clampPaddle(player);
  player.vel.copy(player.pos).sub(player.prev).divideScalar(Math.max(dt, 0.0001));
  updatePaddleMesh(player);
}

function predictBallAtBotWall() {
  if (ball.vel.z <= 0.01) {
    return new THREE.Vector2(0, 0);
  }
  const time = Math.max((bot.z - ball.pos.z) / ball.vel.z, 0);
  return new THREE.Vector2(
    ball.pos.x + ball.vel.x * time + ball.spin.x * 0.62 * time * time,
    ball.pos.y + ball.vel.y * time + ball.spin.y * 0.62 * time * time,
  );
}

function updateBot(dt: number) {
  bot.prev.copy(bot.pos);
  const predicted = predictBallAtBotWall();
  const calmTarget = new THREE.Vector2(Math.sin(performance.now() * 0.00042) * 0.55, Math.cos(performance.now() * 0.00037) * 0.55);
  const target = ball.vel.z > 0 ? predicted.multiplyScalar(0.84) : calmTarget;
  const maxSpeed = THREE.MathUtils.lerp(7.8, 12.6, THREE.MathUtils.clamp(state.rally / 12, 0, 1));
  const diff = target.sub(bot.pos);
  if (diff.length() > maxSpeed * dt) {
    diff.setLength(maxSpeed * dt);
  }
  bot.pos.add(diff);
  clampPaddle(bot);
  bot.vel.copy(bot.pos).sub(bot.prev).divideScalar(Math.max(dt, 0.0001));
  updatePaddleMesh(bot);
}

function updateTrail() {
  trailPoints.unshift(ball.pos.clone());
  if (trailPoints.length > 38) {
    trailPoints.pop();
  }
  trailGeometry.setFromPoints(trailPoints);

  const wavePoints = trailPoints.map((point, index) => {
    const t = index / Math.max(trailPoints.length - 1, 1);
    const normal = new THREE.Vector3(-ball.vel.y, ball.vel.x, 0);
    if (normal.lengthSq() < 0.001) {
      normal.set(0, 1, 0);
    }
    normal.normalize();
    return point.clone().addScaledVector(normal, Math.sin(t * Math.PI * 7 + performance.now() * 0.013) * 0.055 * (1 - t));
  });
  waveGeometry.setFromPoints(wavePoints);
}

function updateVisuals(dt: number) {
  ball.mesh.position.copy(ball.pos);
  const spinAmount = THREE.MathUtils.clamp(ball.spin.length() / 4.8, 0, 1);
  const paceAmount = THREE.MathUtils.clamp((ball.vel.length() - 8.8) / 6.8, 0, 1);
  const ballMaterial = ball.mesh.material as THREE.MeshPhysicalMaterial;
  ballMaterial.emissiveIntensity = THREE.MathUtils.lerp(1.8, 4.2, Math.max(spinAmount, paceAmount));

  trailMaterial.opacity = THREE.MathUtils.lerp(0.44, 0.86, paceAmount);
  waveMaterial.opacity = THREE.MathUtils.lerp(0.22, 0.66, spinAmount);
  waveMaterial.color.copy(colors.amber).lerp(colors.cyan, 1 - spinAmount * 0.35);

  rails.rotation.z = Math.sin(performance.now() * 0.00018) * 0.006;
  keyLight.intensity = THREE.MathUtils.lerp(keyLight.intensity, 2.5 + spinAmount * 0.9, 1 - Math.exp(-2.8 * dt));
  farLight.intensity = THREE.MathUtils.lerp(farLight.intensity, 2.1 + paceAmount * 0.7, 1 - Math.exp(-2.8 * dt));
  camera.position.x = THREE.MathUtils.lerp(camera.position.x, player.pos.x * 0.055, 1 - Math.exp(-2.5 * dt));
  camera.position.y = THREE.MathUtils.lerp(camera.position.y, player.pos.y * 0.055, 1 - Math.exp(-2.5 * dt));
  camera.position.z = THREE.MathUtils.lerp(camera.position.z, cameraRig.z, 1 - Math.exp(-2.5 * dt));
  camera.lookAt(player.pos.x * 0.05, player.pos.y * 0.05, 1.6);

  updateTrail();
  updatePulses(dt);
}

function updateHud() {
  playerScoreEl.textContent = `${state.playerScore}`;
  botScoreEl.textContent = `${state.botScore}`;
  rallyTextEl.textContent = state.winner || `RALLY ${state.rally}`;
  statusTextEl.textContent = state.lastScorer || "FIRST TO 7";
  spinMeterEl.value = THREE.MathUtils.clamp(ball.spin.length() / 4.8, 0, 1);
  paceMeterEl.value = THREE.MathUtils.clamp((ball.vel.length() - 8.6) / 7.4, 0, 1);
  if (state.winner) {
    serveHintKickerEl.textContent = state.winner;
    serveHintActionEl.textContent = "CLICK TO RESTART";
  } else if (state.serving) {
    serveHintKickerEl.textContent = state.lastScorer || "MOVE THE SQUARE PADDLE";
    serveHintActionEl.textContent = "CLICK TO SERVE";
  }
}

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  cameraRig.z = getFramedCameraZ();
  renderer.setSize(width, height);
  composer.setSize(width, height);
  bloomPass.setSize(width, height);
}

window.addEventListener("resize", resize);

buildArena();
resetBall();

function screenBoundsFor(points: THREE.Vector3[]): ScreenBounds {
  camera.updateMatrixWorld();
  const screenPoints = points.map((point) => {
    const projected = point.clone().project(camera);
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

function nearGoalScreenBounds() {
  const halfWidth = arena.width / 2;
  const halfHeight = arena.height / 2;
  return screenBoundsFor([
    new THREE.Vector3(-halfWidth, -halfHeight, player.z),
    new THREE.Vector3(halfWidth, -halfHeight, player.z),
    new THREE.Vector3(halfWidth, halfHeight, player.z),
    new THREE.Vector3(-halfWidth, halfHeight, player.z),
  ]);
}

function paddleScreenBoundsAt(x: number, y: number) {
  const half = player.size / 2;
  return screenBoundsFor([
    new THREE.Vector3(x - half, y - half, player.z),
    new THREE.Vector3(x + half, y - half, player.z),
    new THREE.Vector3(x + half, y + half, player.z),
    new THREE.Vector3(x - half, y + half, player.z),
  ]);
}

window.__curveballDebug = {
  snapshot: () => {
    const paddleLimit: [number, number] = [arena.width / 2 - player.size / 2 - 0.08, arena.height / 2 - player.size / 2 - 0.08];
    return {
      ball: [ball.pos.x, ball.pos.y, ball.pos.z],
      player: [player.pos.x, player.pos.y],
      playerTarget: [player.target.x, player.target.y],
      bot: [bot.pos.x, bot.pos.y],
      serving: state.serving,
      rally: state.rally,
      paddleLimit,
      screen: {
        viewport: [window.innerWidth, window.innerHeight],
        nearGoal: nearGoalScreenBounds(),
        paddleAtLimits: {
          top: paddleScreenBoundsAt(0, paddleLimit[1]),
          bottom: paddleScreenBoundsAt(0, -paddleLimit[1]),
          left: paddleScreenBoundsAt(-paddleLimit[0], 0),
          right: paddleScreenBoundsAt(paddleLimit[0], 0),
        },
      },
    };
  },
};

let accumulator = 0;
let previous = performance.now();
const fixedDt = 1 / 120;

function frame(now: number) {
  const frameDt = Math.min((now - previous) / 1000, 0.05);
  previous = now;
  accumulator += frameDt;

  while (accumulator >= fixedDt) {
    updatePlayer(fixedDt);
    updateBot(fixedDt);
    updateBall(fixedDt);
    accumulator -= fixedDt;
  }

  updateVisuals(frameDt);
  updateHud();
  composer.render();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
