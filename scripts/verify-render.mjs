import { chromium } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const url = process.env.GAME_URL ?? "http://127.0.0.1:5173";
const outDir = resolve("artifacts");

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();

function framingProfile(viewport) {
  const portrait = viewport.width < viewport.height;
  if (portrait) {
    return {
      minGoalWidth: 0.72,
      maxGoalWidth: 0.96,
      minGoalHeight: 0.36,
      maxGoalHeight: 0.78,
    };
  }

  return {
    minGoalWidth: 0.36,
    maxGoalWidth: 0.92,
    minGoalHeight: 0.72,
    maxGoalHeight: 0.94,
  };
}

function assertBoundsInsideViewport(name, label, bounds, viewport, margin = 1) {
  const inside =
    bounds.left >= -margin &&
    bounds.top >= -margin &&
    bounds.right <= viewport.width + margin &&
    bounds.bottom <= viewport.height + margin;

  if (!inside) {
    throw new Error(`${name} ${label} browser-space bounds failed: ${JSON.stringify({ bounds, viewport, margin })}`);
  }
}

function assertGoalFraming(name, bounds, viewport) {
  assertBoundsInsideViewport(name, "near goal", bounds, viewport);

  const profile = framingProfile(viewport);
  const widthRatio = bounds.width / viewport.width;
  const heightRatio = bounds.height / viewport.height;
  const widthOk = widthRatio >= profile.minGoalWidth && widthRatio <= profile.maxGoalWidth;
  const heightOk = heightRatio >= profile.minGoalHeight && heightRatio <= profile.maxGoalHeight;

  if (!widthOk || !heightOk) {
    throw new Error(
      `${name} near goal framing ratio failed: ${JSON.stringify({
        bounds,
        viewport,
        widthRatio,
        heightRatio,
        profile,
      })}`,
    );
  }
}

function assertProjectedFraming(name, snapshot, viewport) {
  assertGoalFraming(name, snapshot.screen.nearGoal, viewport);
  for (const [label, bounds] of Object.entries(snapshot.screen.paddleAtLimits)) {
    assertBoundsInsideViewport(name, `paddle ${label}`, bounds, viewport);
  }
}

async function verifyViewport(name, viewport) {
  const page = await browser.newPage({ viewport });
  const targetUrl = new URL(url);
  targetUrl.searchParams.set("verify", "1");
  await page.goto(targetUrl.toString(), { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#game");
  await page.mouse.move(viewport.width * 0.55, viewport.height * 0.48);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction(() => Boolean(window.__curveballDebug));
  const before = await page.evaluate(() => window.__curveballDebug.snapshot());
  await page.waitForTimeout(1250);
  const after = await page.evaluate(() => window.__curveballDebug.snapshot());
  await page.screenshot({ path: resolve(outDir, `${name}.png`), fullPage: true });

  const stats = await page.evaluate(() => {
    const canvas = document.querySelector("#game");
    const gl =
      canvas.getContext("webgl2", { preserveDrawingBuffer: true }) ||
      canvas.getContext("webgl", { preserveDrawingBuffer: true });
    if (!gl) {
      return { ok: false, reason: "No WebGL context" };
    }
    const width = canvas.width;
    const height = canvas.height;
    const sampleWidth = Math.min(180, width);
    const sampleHeight = Math.min(120, height);
    const x = Math.max(0, Math.floor((width - sampleWidth) / 2));
    const y = Math.max(0, Math.floor((height - sampleHeight) / 2));
    const pixels = new Uint8Array(sampleWidth * sampleHeight * 4);
    gl.readPixels(x, y, sampleWidth, sampleHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let nonBlack = 0;
    let brightest = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      const value = r + g + b;
      if (value > 18) nonBlack += 1;
      if (value > brightest) brightest = value;
    }
    return {
      ok: nonBlack > sampleWidth * sampleHeight * 0.08 && brightest > 70,
      nonBlack,
      brightest,
      width,
      height,
    };
  });

  if (!stats.ok) {
    throw new Error(`${name} canvas verification failed: ${JSON.stringify(stats)}`);
  }

  const dz = Math.abs(after.ball[2] - before.ball[2]);
  if (after.serving || dz < 0.25) {
    throw new Error(`${name} interaction verification failed: ${JSON.stringify({ before, after, dz })}`);
  }
  assertProjectedFraming(name, after, viewport);

  await page.mouse.move(viewport.width * 0.5, 4);
  await page.waitForTimeout(800);
  const topReach = await page.evaluate(() => window.__curveballDebug.snapshot());
  await page.mouse.move(viewport.width * 0.5, viewport.height - 4);
  await page.waitForTimeout(800);
  const bottomReach = await page.evaluate(() => window.__curveballDebug.snapshot());
  const [, yLimit] = topReach.paddleLimit;
  const reachesTop = topReach.player[1] > yLimit * 0.88 && topReach.playerTarget[1] > yLimit * 0.96;
  const reachesBottom = bottomReach.player[1] < -yLimit * 0.88 && bottomReach.playerTarget[1] < -yLimit * 0.96;
  if (!reachesTop || !reachesBottom) {
    throw new Error(
      `${name} paddle reach verification failed: ${JSON.stringify({
        yLimit,
        topY: topReach.player[1],
        topTargetY: topReach.playerTarget[1],
        bottomY: bottomReach.player[1],
        bottomTargetY: bottomReach.playerTarget[1],
      })}`,
    );
  }

  await page.mouse.move(4, viewport.height * 0.5);
  await page.waitForTimeout(800);
  const leftReach = await page.evaluate(() => window.__curveballDebug.snapshot());
  await page.mouse.move(viewport.width - 4, viewport.height * 0.5);
  await page.waitForTimeout(800);
  const rightReach = await page.evaluate(() => window.__curveballDebug.snapshot());
  const [xLimit] = leftReach.paddleLimit;
  const horizontalPositions = [leftReach.player[0], rightReach.player[0]];
  const horizontalTargets = [leftReach.playerTarget[0], rightReach.playerTarget[0]];
  const reachesNegativeX = horizontalPositions.some((x) => x < -xLimit * 0.88) && horizontalTargets.some((x) => x < -xLimit * 0.96);
  const reachesPositiveX = horizontalPositions.some((x) => x > xLimit * 0.88) && horizontalTargets.some((x) => x > xLimit * 0.96);
  if (!reachesNegativeX || !reachesPositiveX) {
    throw new Error(
      `${name} horizontal paddle reach verification failed: ${JSON.stringify({
        xLimit,
        leftX: leftReach.player[0],
        leftTargetX: leftReach.playerTarget[0],
        rightX: rightReach.player[0],
        rightTargetX: rightReach.playerTarget[0],
      })}`,
    );
  }

  await page.close();

  return {
    ...stats,
    ballTravelZ: dz,
    nearGoalScreen: after.screen.nearGoal,
    topPaddleY: topReach.player[1],
    bottomPaddleY: bottomReach.player[1],
    leftPaddleX: leftReach.player[0],
    rightPaddleX: rightReach.player[0],
  };
}

const desktop = await verifyViewport("desktop", { width: 1440, height: 900 });
const tablet = await verifyViewport("tablet", { width: 1024, height: 768 });
const mobile = await verifyViewport("mobile", { width: 390, height: 844 });
const mobileLandscape = await verifyViewport("mobile-landscape", { width: 844, height: 390 });

await browser.close();

console.log(
  JSON.stringify(
    {
      url,
      screenshots: ["artifacts/desktop.png", "artifacts/tablet.png", "artifacts/mobile.png", "artifacts/mobile-landscape.png"],
      desktop,
      tablet,
      mobile,
      mobileLandscape,
    },
    null,
    2,
  ),
);
