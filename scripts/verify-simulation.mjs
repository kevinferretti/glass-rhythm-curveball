import { execFileSync } from "node:child_process";
import { rm, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workDir = resolve(root, "artifacts", "sim-check");
const outDir = resolve(workDir, "dist");
const tsconfigPath = resolve(workDir, "tsconfig.json");
const tsc = resolve(root, "node_modules", ".bin", "tsc");

await rm(workDir, { recursive: true, force: true });
await mkdir(workDir, { recursive: true });

await writeFile(
  tsconfigPath,
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "CommonJS",
        moduleResolution: "Node",
        rootDir: "../..",
        outDir: "./dist",
        strict: true,
        skipLibCheck: true,
        noUnusedLocals: false,
        noUnusedParameters: false,
      },
      include: ["../../src/config.ts", "../../src/game/**/*.ts"],
    },
    null,
    2,
  ),
);

execFileSync(tsc, ["-p", tsconfigPath], { cwd: workDir, stdio: "inherit" });
await writeFile(resolve(outDir, "package.json"), JSON.stringify({ type: "commonjs" }));

const require = createRequire(import.meta.url);
const { GameSimulation } = require(resolve(outDir, "src", "game", "GameSimulation.js"));

const fixedDt = 1 / 120;
const ticks = 2400;

function localInputFor(simulation, tick) {
  const time = tick * fixedDt;
  return {
    targetX: Math.sin(time * 1.7) * 3.1 + Math.sin(time * 0.31) * 0.35,
    targetY: Math.cos(time * 1.21) * 2.85 + Math.sin(time * 0.73) * 0.3,
    pointerActive: tick > 2,
    actionPressed: simulation.state.serving && simulation.state.server === 1 && tick % 24 === 0,
  };
}

function normalize(value) {
  if (typeof value === "number") {
    return Number(value.toFixed(9));
  }
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, normalize(nested)]),
    );
  }
  return value;
}

function comparable(value) {
  return JSON.stringify(normalize(value));
}

function assertEqual(label, left, right, tick) {
  const normalizedLeft = comparable(left);
  const normalizedRight = comparable(right);
  if (normalizedLeft !== normalizedRight) {
    throw new Error(
      `${label} diverged at tick ${tick}\nleft:  ${normalizedLeft.slice(0, 1200)}\nright: ${normalizedRight.slice(0, 1200)}`,
    );
  }
}

const first = new GameSimulation();
const second = new GameSimulation();

for (let tick = 0; tick < ticks; tick += 1) {
  const firstLocalInput = localInputFor(first, tick);
  const firstBotInput = first.createBotInput(tick);
  if (first.state.serving && first.state.server === -1 && tick % 24 === 0) {
    firstBotInput.actionPressed = true;
  }

  const secondLocalInput = localInputFor(second, tick);
  const secondBotInput = second.createBotInput(tick);
  if (second.state.serving && second.state.server === -1 && tick % 24 === 0) {
    secondBotInput.actionPressed = true;
  }

  const firstEvents = first.updateFixed(fixedDt, [firstLocalInput, firstBotInput], tick);
  const secondEvents = second.updateFixed(fixedDt, [secondLocalInput, secondBotInput], tick);

  assertEqual("events", firstEvents, secondEvents, tick);
  assertEqual("state", first.model, second.model, tick);
}

console.log(`Simulation replay stayed deterministic for ${ticks} ticks.`);
