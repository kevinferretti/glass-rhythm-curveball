import { chromium } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { inflateSync } from "node:zlib";

const url = process.env.GAME_URL ?? "http://127.0.0.1:5173";
const outDir = resolve("artifacts");

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();

function paethPredictor(left, up, upLeft) {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  if (upDistance <= upLeftDistance) return up;
  return upLeft;
}

function bytesPerPixel(colorType) {
  switch (colorType) {
    case 0:
      return 1;
    case 2:
      return 3;
    case 4:
      return 2;
    case 6:
      return 4;
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }
}

function decodePng(buffer) {
  const signature = "89504e470d0a1a0a";
  if (buffer.subarray(0, 8).toString("hex") !== signature) {
    throw new Error("Canvas export did not produce a PNG");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    offset += 4;
    const type = buffer.subarray(offset, offset + 4).toString("ascii");
    offset += 4;
    const data = buffer.subarray(offset, offset + length);
    offset += length + 4;

    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
  }

  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG encoding: ${JSON.stringify({ bitDepth, interlace })}`);
  }

  const bpp = bytesPerPixel(colorType);
  const rowBytes = width * bpp;
  const inflated = inflateSync(Buffer.concat(idatChunks));
  const pixels = Buffer.alloc(rowBytes * height);
  let source = 0;
  let target = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = inflated[source];
    source += 1;
    for (let x = 0; x < rowBytes; x += 1) {
      const raw = inflated[source];
      source += 1;
      const left = x >= bpp ? pixels[target - bpp] : 0;
      const up = y > 0 ? pixels[target - rowBytes] : 0;
      const upLeft = y > 0 && x >= bpp ? pixels[target - rowBytes - bpp] : 0;
      let value = raw;
      if (filter === 1) {
        value += left;
      } else if (filter === 2) {
        value += up;
      } else if (filter === 3) {
        value += Math.floor((left + up) / 2);
      } else if (filter === 4) {
        value += paethPredictor(left, up, upLeft);
      } else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter: ${filter}`);
      }
      pixels[target] = value & 0xff;
      target += 1;
    }
  }

  return { width, height, colorType, bpp, pixels };
}

function readPixelRgb(decoded, x, y) {
  const offset = (y * decoded.width + x) * decoded.bpp;
  if (decoded.colorType === 0) {
    const value = decoded.pixels[offset];
    return [value, value, value];
  }
  if (decoded.colorType === 4) {
    const value = decoded.pixels[offset];
    return [value, value, value];
  }
  return [decoded.pixels[offset], decoded.pixels[offset + 1], decoded.pixels[offset + 2]];
}

function canvasPngStats(buffer) {
  const decoded = decodePng(buffer);
  const sampleWidth = Math.min(180, decoded.width);
  const sampleHeight = Math.min(120, decoded.height);
  const x = Math.max(0, Math.floor((decoded.width - sampleWidth) / 2));
  const y = Math.max(0, Math.floor((decoded.height - sampleHeight) / 2));
  let nonBlack = 0;
  let brightest = 0;

  for (let py = y; py < y + sampleHeight; py += 1) {
    for (let px = x; px < x + sampleWidth; px += 1) {
      const [r, g, b] = readPixelRgb(decoded, px, py);
      const value = r + g + b;
      if (value > 18) nonBlack += 1;
      if (value > brightest) brightest = value;
    }
  }

  return {
    ok: nonBlack > sampleWidth * sampleHeight * 0.08 && brightest > 70,
    nonBlack,
    brightest,
    width: decoded.width,
    height: decoded.height,
  };
}

function framingProfile(viewport) {
  const portrait = viewport.width < viewport.height;
  if (portrait) {
    return {
      minGoalWidth: 0.72,
      maxGoalWidth: 0.96,
      minGoalHeight: 0.36,
      maxGoalHeight: 0.83,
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
    bounds.left >= viewport.left - margin &&
    bounds.top >= viewport.top - margin &&
    bounds.right <= viewport.left + viewport.width + margin &&
    bounds.bottom <= viewport.top + viewport.height + margin;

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

function canvasViewport(snapshot, browserViewport) {
  return snapshot.view?.viewport ?? {
    left: 0,
    top: 0,
    width: browserViewport.width,
    height: browserViewport.height,
  };
}

function viewportPoint(viewport, xRatio, yRatio) {
  return {
    x: viewport.left + viewport.width * xRatio,
    y: viewport.top + viewport.height * yRatio,
  };
}

async function verifyPaddleReach(page, name, browserViewport, startingSnapshot) {
  const startCanvasViewport = canvasViewport(startingSnapshot, browserViewport);
  await page.mouse.move(startCanvasViewport.left + startCanvasViewport.width * 0.5, startCanvasViewport.top + 4, { steps: 5 });
  await page.waitForTimeout(800);
  const topReach = await page.evaluate(() => window.__curveballDebug.snapshot());
  const topCanvasViewport = canvasViewport(topReach, browserViewport);
  await page.mouse.move(topCanvasViewport.left + topCanvasViewport.width * 0.5, topCanvasViewport.top + topCanvasViewport.height - 4, { steps: 5 });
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

  const bottomCanvasViewport = canvasViewport(bottomReach, browserViewport);
  await page.mouse.move(bottomCanvasViewport.left + 4, bottomCanvasViewport.top + bottomCanvasViewport.height * 0.5, { steps: 5 });
  await page.waitForTimeout(800);
  const leftReach = await page.evaluate(() => window.__curveballDebug.snapshot());
  const leftCanvasViewport = canvasViewport(leftReach, browserViewport);
  await page.mouse.move(leftCanvasViewport.left + leftCanvasViewport.width - 4, leftCanvasViewport.top + leftCanvasViewport.height * 0.5, { steps: 5 });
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

  return { topReach, bottomReach, leftReach, rightReach };
}

async function verifyViewport(name, viewport) {
  const page = await browser.newPage({ viewport });
  const targetUrl = new URL(url);
  targetUrl.searchParams.set("verify", "1");
  await page.goto(targetUrl.toString(), { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#game");
  await page.waitForFunction(() => Boolean(window.__curveballDebug));
  const initial = await page.evaluate(() => window.__curveballDebug.snapshot());
  const serveDepthError = Math.abs(initial.ball[2] - initial.serveBallZ);
  if (!initial.serving || serveDepthError > 0.08) {
    throw new Error(`${name} pre-serve ball depth failed: ${JSON.stringify({ initial, serveDepthError })}`);
  }

  const reach = await verifyPaddleReach(page, name, viewport, initial);
  const initialCanvasViewport = canvasViewport(reach.rightReach, viewport);
  const servePoint = viewportPoint(initialCanvasViewport, 0.55, 0.48);
  await page.mouse.move(servePoint.x, servePoint.y);
  await page.waitForTimeout(200);
  await page.mouse.down();
  await page.mouse.up();
  const before = await page.evaluate(() => window.__curveballDebug.snapshot());
  await page.waitForTimeout(1250);
  const after = await page.evaluate(() => window.__curveballDebug.snapshot());
  const canvasExport = await page.evaluate(() => {
    const canvas = document.querySelector("#game");
    if (!(canvas instanceof HTMLCanvasElement)) return { ok: false, reason: "Missing #game canvas" };
    return { ok: true, dataUrl: canvas.toDataURL("image/png") };
  });

  if (!canvasExport.ok) {
    throw new Error(`${name} canvas export failed: ${JSON.stringify(canvasExport)}`);
  }

  const pngBuffer = Buffer.from(canvasExport.dataUrl.slice(canvasExport.dataUrl.indexOf(",") + 1), "base64");
  await writeFile(resolve(outDir, `${name}.png`), pngBuffer);
  const stats = canvasPngStats(pngBuffer);

  if (!stats.ok) {
    throw new Error(`${name} canvas verification failed: ${JSON.stringify(stats)}`);
  }

  const dz = Math.abs(after.ball[2] - before.ball[2]);
  const beforeTravelTotal = before.timing?.ballTravel ?? 0;
  const afterTravelTotal = after.timing?.ballTravel ?? 0;
  const ballTravel = afterTravelTotal >= beforeTravelTotal ? afterTravelTotal - beforeTravelTotal : afterTravelTotal;
  const travelBeforeReset = afterTravelTotal < beforeTravelTotal ? beforeTravelTotal : 0;
  const verifiedBallTravel = Math.max(ballTravel, travelBeforeReset);
  const minExpectedBallTravel = 3.5;
  const resetAfterVisibleMovement = after.serving && travelBeforeReset >= minExpectedBallTravel;
  if ((!resetAfterVisibleMovement && after.serving) || verifiedBallTravel < minExpectedBallTravel) {
    throw new Error(
      `${name} interaction verification failed: ${JSON.stringify({
        before,
        after,
        dz,
        ballTravel,
        travelBeforeReset,
        verifiedBallTravel,
        minExpectedBallTravel,
      })}`,
    );
  }
  if (after.view.pixelRatio > after.view.pixelRatioCap + 0.01) {
    throw new Error(`${name} adaptive quality exceeded its pixel ratio cap: ${JSON.stringify(after.view)}`);
  }
  if (viewport.width >= 700 && after.view.pixelRatio < 1) {
    throw new Error(`${name} adaptive quality rendered below CSS pixel resolution: ${JSON.stringify(after.view)}`);
  }
  if (viewport.width < 700 && after.view.pixelRatioCap > 1.51) {
    throw new Error(`${name} mobile pixel ratio cap should stay near 1.5: ${JSON.stringify(after.view)}`);
  }
  const afterCanvasViewport = canvasViewport(after, viewport);
  assertProjectedFraming(name, after, afterCanvasViewport);

  await page.close();

  return {
    ...stats,
    ballTravel: verifiedBallTravel,
    ballTravelZ: dz,
    nearGoalScreen: after.screen.nearGoal,
    topPaddleY: reach.topReach.player[1],
    bottomPaddleY: reach.bottomReach.player[1],
    leftPaddleX: reach.leftReach.player[0],
    rightPaddleX: reach.rightReach.player[0],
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
