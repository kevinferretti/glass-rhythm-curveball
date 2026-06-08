import { chromium } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const url = process.env.GAME_URL ?? "http://127.0.0.1:5173";
const outDir = resolve("artifacts");

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();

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

  await page.close();

  return { ...stats, ballTravelZ: dz, topPaddleY: topReach.player[1], bottomPaddleY: bottomReach.player[1] };
}

const desktop = await verifyViewport("desktop", { width: 1440, height: 900 });
const mobile = await verifyViewport("mobile", { width: 390, height: 844 });

await browser.close();

console.log(
  JSON.stringify(
    {
      url,
      screenshots: ["artifacts/desktop.png", "artifacts/mobile.png"],
      desktop,
      mobile,
    },
    null,
    2,
  ),
);
