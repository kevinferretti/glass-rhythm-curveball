import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createViteServer, type ViteDevServer } from "vite";

import { CurveballRoomServer } from "../server/RoomServer";

type DebugSnapshot = {
  ball: [number, number, number];
  bot: [number, number];
  botTarget: [number, number];
  localPaddle: [number, number];
  localPaddleTarget: [number, number];
  player: [number, number];
  serving: boolean;
  timing?: {
    ballTravel: number;
  };
  online?: {
    roomCode: string;
    localPlayer: 0 | 1;
    transportRoute: string;
    p2pStatus: string;
    ready: boolean;
    status: string;
    connected: boolean;
    predictedTick: number;
    heldSnapshots: number;
    duplicatePredictedEvents: number;
  };
  pointer?: {
    active: boolean;
    target: [number, number];
    wallZ: number;
  };
  view: {
    localPlayer: 0 | 1;
    cameraZ: number;
  };
  screen: {
    nearGoal: {
      left: number;
      top: number;
      width: number;
      height: number;
    };
  };
};

const browser = await chromium.launch();
const tempRoot = await mkdtemp(join(tmpdir(), "curveball-browser-ranked-"));
const roomServer = new CurveballRoomServer({ rankedProfilesPath: join(tempRoot, "ranked-profiles.json") });
let vite: ViteDevServer | undefined;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function roomServerDebug(roomCode: string) {
  const rooms = (roomServer as unknown as {
    rooms: Map<
      string,
      {
        players: Array<{ connection?: unknown; reconnectToken?: string; bot?: boolean }>;
      }
    >;
  }).rooms;
  const room = rooms.get(roomCode);
  return {
    exists: Boolean(room),
    players:
      room?.players.map((slot) => ({
        connected: Boolean(slot.connection || slot.bot),
        hasReconnectToken: Boolean(slot.reconnectToken),
        bot: Boolean(slot.bot),
      })) ?? [],
  };
}

function appUrl(baseUrl: string, wsUrl: string, params: Record<string, string | undefined> = {}) {
  const url = new URL(baseUrl);
  url.searchParams.set("verify", "1");
  url.searchParams.set("online", "1");
  url.searchParams.set("netdebug", "1");
  url.searchParams.set("ws", wsUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
}

function offlineAppUrl(baseUrl: string, wsUrl: string) {
  const url = new URL(baseUrl);
  url.searchParams.set("verify", "1");
  url.searchParams.set("netdebug", "1");
  url.searchParams.set("ws", wsUrl);
  return url.toString();
}

async function startVite() {
  const server = await createViteServer({
    server: {
      host: "127.0.0.1",
      port: 0,
      strictPort: false,
    },
  });
  await server.listen();
  const address = server.httpServer?.address();
  assert(address && typeof address === "object", "Vite did not expose a TCP address.");
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}/`,
  };
}

async function newDebugPage(context: BrowserContext, url: string, viewport = { width: 960, height: 640 }) {
  const page = await context.newPage({ viewport });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__curveballDebug));
  return page;
}

async function snapshot(page: Page) {
  return page.evaluate(() => window.__curveballDebug?.snapshot() as DebugSnapshot);
}

async function waitForOnline(page: Page, predicate: (snapshot: DebugSnapshot) => boolean, label: string, timeout = 10_000) {
  try {
    await page.waitForFunction(
      ([predicateText]) => {
        const current = window.__curveballDebug?.snapshot() as DebugSnapshot | undefined;
        if (!current?.online) return false;
        return Function("snapshot", `return (${predicateText})(snapshot);`)(current);
      },
      [predicate.toString()],
      { timeout },
    );
  } catch (error) {
    const current = await snapshot(page).catch(() => undefined);
    const fakePeerLog = await page.evaluate(() => (window as unknown as { __fakePeerLog?: string[] }).__fakePeerLog).catch(() => undefined);
    const rtcName = await page.evaluate(() => window.RTCPeerConnection?.name).catch(() => undefined);
    const hasFactory = await page
      .evaluate(() => typeof (window as unknown as { __curveballPeerConnectionFactory?: unknown }).__curveballPeerConnectionFactory)
      .catch(() => undefined);
    throw new Error(
      `${label} timed out after ${timeout}ms: ${JSON.stringify({
        online: current?.online ?? current,
        fakePeerLog,
        rtcName,
        hasFactory,
      })}${error instanceof Error ? ` (${error.message})` : ""}`,
    );
  }
  return snapshot(page);
}

async function waitForRoom(page: Page) {
  const current = await waitForOnline(page, (state) => Boolean(state.online?.roomCode), "room code");
  assert(current.online?.roomCode, "Browser did not receive a room code.");
  return current.online.roomCode;
}

async function waitForReady(page: Page, label: string) {
  return waitForOnline(page, (state) => Boolean(state.online?.ready), `${label} ready`);
}

async function dispatchPointerMove(page: Page, x: number, y: number) {
  await page.evaluate(
    ({ clientX, clientY }) => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX,
          clientY,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        }),
      );
    },
    { clientX: x, clientY: y },
  );
}

async function dispatchPointerClick(page: Page, x: number, y: number) {
  await page.evaluate(
    ({ clientX, clientY }) => {
      const eventInit = {
        bubbles: true,
        clientX,
        clientY,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
      };
      window.dispatchEvent(new PointerEvent("pointermove", eventInit));
      window.dispatchEvent(new PointerEvent("pointerdown", eventInit));
      window.dispatchEvent(new PointerEvent("pointerup", eventInit));
    },
    { clientX: x, clientY: y },
  );
}

function pointInBounds(bounds: { left: number; top: number; width: number; height: number }, xRatio: number, yRatio: number) {
  return {
    x: bounds.left + bounds.width * xRatio,
    y: bounds.top + bounds.height * yRatio,
  };
}

async function clickServe(page: Page) {
  await page.bringToFront();
  const viewport = page.viewportSize() ?? { width: 960, height: 640 };
  await dispatchPointerClick(page, viewport.width * 0.56, viewport.height * 0.5);
}

async function waitForAnimationFrames(page: Page, frames: number) {
  await page.evaluate(`new Promise((resolve) => {
    let remaining = ${Math.max(Math.floor(frames), 1)};
    function step() {
      remaining -= 1;
      if (remaining <= 0) {
        resolve();
        return;
      }
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  })`);
}

async function assertServeStarts(page: Page, label: string) {
  const before = await snapshot(page);
  await clickServe(page);
  try {
    await page.waitForFunction(
      (minimumTravel) => {
        const current = window.__curveballDebug?.snapshot() as DebugSnapshot | undefined;
        return Boolean(current?.online?.ready && (!current.serving || (current.timing?.ballTravel ?? 0) >= minimumTravel));
      },
      (before.timing?.ballTravel ?? 0) + 0.5,
      { timeout: 10_000 },
    );
  } catch (error) {
    const current = await snapshot(page).catch(() => undefined);
    const visibility = await page.evaluate(() => document.visibilityState).catch(() => "unknown");
    throw new Error(
      `${label} serve did not start: ${JSON.stringify({
        before,
        current,
        visibility,
      })}${error instanceof Error ? ` (${error.message})` : ""}`,
    );
  }
  const after = await snapshot(page);
  const travel = (after.timing?.ballTravel ?? 0) - (before.timing?.ballTravel ?? 0);
  assert(Math.abs(after.ball[2]) > 0.45 || travel > 0.2, `${label} ball did not move after serve: ${JSON.stringify({ before, after, travel })}`);
}

async function verifyTwoBrowserCreateJoin(baseUrl: string, wsUrl: string) {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await newDebugPage(hostContext, appUrl(baseUrl, wsUrl));
  const roomCode = await waitForRoom(host);
  const guest = await newDebugPage(guestContext, appUrl(baseUrl, wsUrl, { room: roomCode }));

  const readyResults = await Promise.allSettled([waitForReady(host, "host"), waitForReady(guest, "guest")]);
  if (readyResults.some((result) => result.status === "rejected")) {
    const hostSnapshot = await snapshot(host).catch(() => undefined);
    const guestSnapshot = await snapshot(guest).catch(() => undefined);
    throw new Error(
      `Two-browser room did not become ready: ${JSON.stringify({
        host: hostSnapshot?.online,
        guest: guestSnapshot?.online,
        errors: readyResults.map((result) => (result.status === "rejected" ? result.reason?.message : undefined)).filter(Boolean),
      })}`,
    );
  }
  const [hostReady, guestReady] = readyResults.map((result) => (result as PromiseFulfilledResult<DebugSnapshot>).value);
  assert(hostReady.online?.localPlayer === 0, `Host was not player 0: ${JSON.stringify(hostReady.online)}`);
  assert(guestReady.online?.localPlayer === 1, `Guest was not player 1: ${JSON.stringify(guestReady.online)}`);
  assert(guestReady.view.localPlayer === 1 && guestReady.view.cameraZ > 0, `Guest camera was not mirrored to the far side: ${JSON.stringify(guestReady.view)}`);
  assert(hostReady.online.transportRoute === "server-routed", `Host route was not server-routed: ${JSON.stringify(hostReady.online)}`);

  const routeLabel = await host.locator("#routeLabel").textContent();
  assert(routeLabel === "SERVER ROUTED", `Server-routed room did not show route label: ${routeLabel}`);

  const guestServeHint = await guest.locator("#serveHint strong").textContent();
  assert(guestServeHint === "OPPONENT SERVING", `Player 2 serve hint was not mirrored: ${guestServeHint}`);
  const guestPlayerLabel = await guest.locator("#playerLabel").textContent();
  const guestOpponentLabel = await guest.locator("#botLabel").textContent();
  assert(guestPlayerLabel === "YOU" && guestOpponentLabel === "OPP", `Player 2 labels were not localized: ${guestPlayerLabel}/${guestOpponentLabel}`);
  const guestPlayerScore = await guest.locator("#playerScore").textContent();
  const guestOpponentScore = await guest.locator("#botScore").textContent();
  assert(guestPlayerScore === "0" && guestOpponentScore === "0", `Player 2 score labels were not readable: ${guestPlayerScore}/${guestOpponentScore}`);

  const beforePointer = await snapshot(guest);
  const viewport = guest.viewportSize() ?? { width: 960, height: 640 };
  await guest.bringToFront();
  await dispatchPointerMove(guest, viewport.width * 0.88, viewport.height * 0.52);
  await guest.waitForTimeout(100);
  const afterPointer = await snapshot(guest);
  assert(
    Boolean(afterPointer.pointer?.active) && Math.abs((afterPointer.pointer?.target[0] ?? 0) - (beforePointer.pointer?.target[0] ?? 0)) > 0.1,
    `Player 2 pointer did not map onto the far wall: ${JSON.stringify({
      before: {
        pointer: beforePointer.pointer,
        bot: beforePointer.bot,
        botTarget: beforePointer.botTarget,
        localPaddle: beforePointer.localPaddle,
        localPaddleTarget: beforePointer.localPaddleTarget,
      },
      after: {
        pointer: afterPointer.pointer,
        bot: afterPointer.bot,
        botTarget: afterPointer.botTarget,
        localPaddle: afterPointer.localPaddle,
        localPaddleTarget: afterPointer.localPaddleTarget,
      },
    })}`,
  );
  assert(afterPointer.pointer?.wallZ > 0, `Player 2 pointer wall was not mirrored to the far side: ${JSON.stringify(afterPointer.pointer)}`);

  await assertServeStarts(host, "two-browser room");
  await hostContext.close();
  await guestContext.close();
}

async function verifyReconnectResumeAfterReload(baseUrl: string, wsUrl: string) {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  try {
    const host = await newDebugPage(hostContext, appUrl(baseUrl, wsUrl));
    const roomCode = await waitForRoom(host);
    const guest = await newDebugPage(guestContext, appUrl(baseUrl, wsUrl, { room: roomCode }));
    await Promise.all([waitForReady(host, "reload host initial"), waitForReady(guest, "reload guest initial")]);

    await host.reload({ waitUntil: "domcontentloaded" });
    await host.waitForFunction(() => Boolean(window.__curveballDebug));
    const resumedHost = await waitForReady(host, "reload host resumed", 12_000);
    const resumedGuest = await waitForReady(guest, "reload guest after host resume", 12_000);
    assert(resumedHost.online?.roomCode === roomCode, `Reloaded host did not resume the original room: ${JSON.stringify(resumedHost.online)}`);
    assert(resumedHost.online.localPlayer === 0, `Reloaded host did not keep player 0 slot: ${JSON.stringify(resumedHost.online)}`);
    assert(resumedGuest.online?.ready, `Guest did not return to ready after host resume: ${JSON.stringify(resumedGuest.online)}`);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
}

async function verifyOnlineMenuCreateJoinAndLeave(baseUrl: string, wsUrl: string) {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  try {
    const host = await newDebugPage(hostContext, offlineAppUrl(baseUrl, wsUrl));
    const initialMode = await host.locator("#onlineModeLabel").textContent();
    assert(initialMode === "LOCAL PRACTICE", `Offline menu did not show local practice mode: ${initialMode}`);

    await host.locator("#createOnlineButton").click();
    await host.waitForLoadState("domcontentloaded");
    await host.waitForFunction(() => Boolean(window.__curveballDebug));
    const roomCode = await waitForRoom(host);
    const hostRoomCode = await host.locator("#onlineRoomCode").textContent();
    assert(hostRoomCode === roomCode, `Create-room menu did not show room code: ${hostRoomCode}/${roomCode}`);

    const guest = await newDebugPage(guestContext, offlineAppUrl(baseUrl, wsUrl));
    await guest.locator("#joinRoomInput").fill(roomCode.toLowerCase());
    await guest.locator("#joinRoomButton").click();
    await guest.waitForLoadState("domcontentloaded");
    await guest.waitForFunction(() => Boolean(window.__curveballDebug));
    await guest
      .waitForFunction((expectedRoom) => window.__curveballDebug?.snapshot().online?.roomCode === expectedRoom, roomCode, {
        timeout: 12_000,
      })
      .catch(async (error) => {
        const guestSnapshot = await snapshot(guest).catch(() => undefined);
        const guestUrl = guest.url();
        throw new Error(
          `Menu guest did not receive room assignment: ${JSON.stringify({
            roomCode,
            guestUrl,
            guestOnline: guestSnapshot?.online,
            serverRoom: roomServerDebug(roomCode),
          })}${error instanceof Error ? ` (${error.message})` : ""}`,
        );
      });
    const guestRoomCode = (await snapshot(guest)).online?.roomCode;
    assert(guestRoomCode === roomCode, `Menu join did not target the host room: ${guestRoomCode}/${roomCode}`);
    const [hostReady, guestReady] = await Promise.all([waitForReady(host, "menu host ready"), waitForReady(guest, "menu guest ready")]);
    assert(hostReady.online?.roomCode === roomCode && guestReady.online?.roomCode === roomCode, "Menu create/join did not connect both pages to the same room.");

    const copyVisible = await host.locator("#copyInviteButton").isVisible();
    const leaveVisible = await host.locator("#leaveRoomButton").isVisible();
    assert(copyVisible && leaveVisible, "Online room menu did not expose copy invite and leave controls.");

    await guest.locator("#leaveRoomButton").click();
    const hostAfterLeave = await waitForOnline(host, (state) => state.online?.status === "OPPONENT LEFT", "menu leave propagation", 8_000);
    assert(hostAfterLeave.online?.ready === false, `Intentional menu leave did not pause the host room: ${JSON.stringify(hostAfterLeave.online)}`);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
}

async function verifyOnlineMenuQuickMatch(baseUrl: string, wsUrl: string) {
  const firstContext = await browser.newContext();
  const secondContext = await browser.newContext();
  try {
    const first = await newDebugPage(firstContext, offlineAppUrl(baseUrl, wsUrl));
    const second = await newDebugPage(secondContext, offlineAppUrl(baseUrl, wsUrl));
    await first.locator("#matchmakingButton").click();
    await first.waitForLoadState("domcontentloaded");
    await first.waitForFunction(() => Boolean(window.__curveballDebug));
    const queuedMode = await first.locator("#onlineModeLabel").textContent();
    const queuedState = await waitForOnline(first, (state) => state.online?.status === "MATCHMAKING", "quick-match queued", 8_000);
    assert(queuedMode === "QUICK MATCH", `Quick-match action did not enter matchmaking mode: ${queuedMode}/${JSON.stringify(queuedState.online)}`);

    await second.locator("#matchmakingButton").click();
    await second.waitForLoadState("domcontentloaded");
    await second.waitForFunction(() => Boolean(window.__curveballDebug));

    const [firstReady, secondReady] = await Promise.all([waitForReady(first, "quick-match first ready"), waitForReady(second, "quick-match second ready")]);
    assert(
      firstReady.online?.roomCode && firstReady.online.roomCode === secondReady.online?.roomCode,
      `Quick-match clients did not share a room: ${JSON.stringify({ first: firstReady.online, second: secondReady.online })}`,
    );
  } finally {
    await firstContext.close();
    await secondContext.close();
  }
}

async function verifyOnlineMenuBotAndDirectActions(baseUrl: string, wsUrl: string) {
  {
    const leaderboardContext = await browser.newContext();
    try {
      const leaderboardPage = await newDebugPage(leaderboardContext, offlineAppUrl(baseUrl, wsUrl));
      await leaderboardPage.locator("#leaderboardButton").click();
      await leaderboardPage.waitForLoadState("domcontentloaded");
      await leaderboardPage.waitForFunction(() => Boolean(window.__curveballDebug));
      await leaderboardPage.waitForFunction(() => document.querySelector("#onlineModeLabel")?.textContent === "SERVER LADDER", undefined, {
        timeout: 8_000,
      });
      await leaderboardPage.waitForFunction(() => document.querySelector("#leaderboardPanel")?.classList.contains("is-hidden") === false, undefined, {
        timeout: 8_000,
      });
      await leaderboardPage.waitForFunction(() => document.querySelector("#leaderboardStatus")?.textContent?.startsWith("NO RANKED RESULTS"), undefined, {
        timeout: 8_000,
      });
      const leaderboardMode = await leaderboardPage.locator("#onlineModeLabel").textContent();
      const leaderboardPanelVisible = await leaderboardPage.locator("#leaderboardPanel").isVisible();
      const leaderboardRoomCode = await leaderboardPage.locator("#onlineRoomCode").textContent();
      assert(leaderboardMode === "SERVER LADDER", `Leaderboard action did not switch menu mode: ${leaderboardMode}`);
      assert(leaderboardPanelVisible, "Leaderboard action did not open the server ladder panel.");
      assert(leaderboardRoomCode?.startsWith("NO RANKED RESULTS"), `Leaderboard mode should not create a room: ${leaderboardRoomCode}`);
    } finally {
      await leaderboardContext.close();
    }
  }

  {
    const botContext = await browser.newContext();
    try {
      const botPage = await newDebugPage(botContext, offlineAppUrl(baseUrl, wsUrl));
      await botPage.locator("#onlineBotButton").click();
      await botPage.waitForLoadState("domcontentloaded");
      await botPage.waitForFunction(() => Boolean(window.__curveballDebug));
      await waitForReady(botPage, "menu bot room");
      const botMode = await botPage.locator("#onlineModeLabel").textContent();
      const botCopyVisible = await botPage.locator("#copyInviteButton").isVisible();
      const botLeaveVisible = await botPage.locator("#leaveRoomButton").isVisible();
      assert(botMode === "ONLINE BOT", `Online bot action did not switch menu mode: ${botMode}`);
      assert(!botCopyVisible && botLeaveVisible, "Online bot room should expose leave without invite copy.");
    } finally {
      await botContext.close();
    }
  }

  {
    const rankedContext = await browser.newContext();
    try {
      const rankedPage = await newDebugPage(rankedContext, offlineAppUrl(baseUrl, wsUrl));
      await rankedPage.locator("#rankedMatchButton").click();
      await rankedPage.waitForLoadState("domcontentloaded");
      await rankedPage.waitForFunction(() => Boolean(window.__curveballDebug));
      await rankedPage.waitForFunction(() => document.querySelector("#onlineModeLabel")?.textContent === "SERVER RANKED", undefined, {
        timeout: 8_000,
      });
      const rankedMode = await rankedPage.locator("#onlineModeLabel").textContent();
      const rankedLadderMode = await rankedPage.locator("#ladderMode").textContent();
      const rankedCopyVisible = await rankedPage.locator("#copyInviteButton").isVisible();
      assert(rankedMode === "SERVER RANKED", `Ranked action did not switch menu mode: ${rankedMode}`);
      assert(rankedLadderMode === "SERVER RANKED", `Ranked action did not show server-ranked ladder state: ${rankedLadderMode}`);
      assert(!rankedCopyVisible, "Ranked matchmaking should not expose invite copying.");
    } finally {
      await rankedContext.close();
    }
  }

  {
    const directContext = await browser.newContext();
    try {
      const directPage = await newDebugPage(directContext, offlineAppUrl(baseUrl, wsUrl));
      await directPage.locator("#p2pRoomButton").click();
      await directPage.waitForLoadState("domcontentloaded");
      await directPage.waitForFunction(() => Boolean(window.__curveballDebug));
      const directRoom = await waitForRoom(directPage);
      const directSnapshot = await snapshot(directPage);
      const directMode = await directPage.locator("#onlineModeLabel").textContent();
      assert(directRoom && directMode === "DIRECT ROOM", `Direct action did not create a direct room menu state: ${directMode}/${directRoom}`);
      assert(directSnapshot.online?.transportRoute === "server-signaling", `Direct action did not request P2P setup: ${JSON.stringify(directSnapshot.online)}`);
    } finally {
      await directContext.close();
    }
  }
}

async function verifySoloBotAndStaleRecovery(baseUrl: string, wsUrl: string) {
  const context = await browser.newContext();
  const page = await newDebugPage(context, appUrl(baseUrl, wsUrl, { bot: "1", room: "ZZZZZ" }));
  const ready = await waitForReady(page, "bot room");
  assert(ready.online?.roomCode && ready.online.roomCode !== "ZZZZZ", `Stale bot-room URL did not recover into a new room: ${JSON.stringify(ready.online)}`);
  assert(ready.online.localPlayer === 0, `Bot room did not assign browser to player 0: ${JSON.stringify(ready.online)}`);

  const opponentLabel = await page.locator("#botLabel").textContent();
  assert(opponentLabel === "BOT", `Online bot room did not distinguish bot opponent: ${opponentLabel}`);
  await assertServeStarts(page, "solo online bot room");
  await context.close();
}

async function verifyPredictedPaddleStartsImmediately(baseUrl: string, wsUrl: string) {
  const context = await browser.newContext();
  try {
    const page = await newDebugPage(context, appUrl(baseUrl, wsUrl, { bot: "1" }));
    await waitForReady(page, "prediction bot room");
    const before = await snapshot(page);
    const pointerPoint = pointInBounds(before.screen.nearGoal, 0.78, 0.38);
    await dispatchPointerMove(page, pointerPoint.x, pointerPoint.y);
    await waitForAnimationFrames(page, 4);

    const moved = await snapshot(page);
    const targetDelta = Math.hypot(moved.localPaddleTarget[0] - before.localPaddle[0], moved.localPaddleTarget[1] - before.localPaddle[1]);
    const paddleDelta = Math.hypot(moved.localPaddle[0] - before.localPaddle[0], moved.localPaddle[1] - before.localPaddle[1]);
    if (targetDelta <= 0.2 || paddleDelta <= 0.015) {
      throw new Error(
        `Local predicted paddle movement did not start quickly: ${JSON.stringify({
          before: {
            online: before.online,
            localPaddle: before.localPaddle,
            localPaddleTarget: before.localPaddleTarget,
            pointer: before.pointer,
          },
          afterFrames: {
            online: moved.online,
            localPaddle: moved.localPaddle,
            localPaddleTarget: moved.localPaddleTarget,
            pointer: moved.pointer,
            targetDelta,
            paddleDelta,
          },
        })}`,
      );
    }
    assert(
      moved.online?.predictedTick !== undefined && moved.online.predictedTick > (before.online?.predictedTick ?? 0),
      `Prediction tick did not advance during immediate paddle movement: ${JSON.stringify({ before: before.online, after: moved.online })}`,
    );
  } finally {
    await context.close();
  }
}

async function installDelayedAuthoritativeServeEvents(context: BrowserContext, delayMs: number) {
  await context.addInitScript({
    content: String.raw`
      (() => {
        const NativeWebSocket = window.WebSocket;
        const shouldDelay = (event) => {
          try {
            const envelope = JSON.parse(String(event.data));
            return envelope?.channel === "reliable"
              && envelope?.message?.type === "events"
              && Array.isArray(envelope.message.events)
              && envelope.message.events.some((item) => item?.type === "serve" || item?.type === "paddleHit");
          } catch {
            return false;
          }
        };

        class DelayedWebSocket extends NativeWebSocket {
          addEventListener(type, listener, options) {
            if (type !== "message" || typeof listener !== "function") {
              return super.addEventListener(type, listener, options);
            }
            return super.addEventListener(
              type,
              function(event) {
                if (shouldDelay(event)) {
                  window.setTimeout(() => listener.call(this, event), DELAY_MS);
                  return;
                }
                listener.call(this, event);
              },
              options,
            );
          }

          set onmessage(listener) {
            if (typeof listener !== "function") {
              super.onmessage = listener;
              return;
            }
            super.onmessage = function(event) {
              if (shouldDelay(event)) {
                window.setTimeout(() => listener.call(this, event), DELAY_MS);
                return;
              }
              listener.call(this, event);
            };
          }

          get onmessage() {
            return super.onmessage;
          }
        }

        Object.defineProperty(DelayedWebSocket, "CONNECTING", { value: NativeWebSocket.CONNECTING });
        Object.defineProperty(DelayedWebSocket, "OPEN", { value: NativeWebSocket.OPEN });
        Object.defineProperty(DelayedWebSocket, "CLOSING", { value: NativeWebSocket.CLOSING });
        Object.defineProperty(DelayedWebSocket, "CLOSED", { value: NativeWebSocket.CLOSED });
        window.WebSocket = DelayedWebSocket;
      })();
    `.replaceAll("DELAY_MS", String(delayMs)),
  });
}

async function verifySnapshotHoldPreservesLocalServe(baseUrl: string, wsUrl: string) {
  const context = await browser.newContext();
  try {
    await installDelayedAuthoritativeServeEvents(context, 900);
    const page = await newDebugPage(context, appUrl(baseUrl, wsUrl, { bot: "1" }));
    await waitForReady(page, "snapshot hold bot room");
    const before = await snapshot(page);
    await clickServe(page);

    await page.waitForFunction(
      (initialHeldSnapshots) => {
        const current = window.__curveballDebug?.snapshot() as DebugSnapshot | undefined;
        return Boolean(
          current?.online?.ready &&
            current.online.heldSnapshots > initialHeldSnapshots &&
            !current.serving &&
            (current.timing?.ballTravel ?? 0) > 0.25,
        );
      },
      before.online?.heldSnapshots ?? 0,
      { timeout: 2_500 },
    );
    const afterHold = await snapshot(page);
    assert(
      (afterHold.online?.heldSnapshots ?? 0) > (before.online?.heldSnapshots ?? 0),
      `Snapshot hold counter did not advance after local serve prediction: ${JSON.stringify({ before: before.online, after: afterHold.online })}`,
    );
    assert(
      (afterHold.timing?.ballTravel ?? 0) > (before.timing?.ballTravel ?? 0) + 0.25,
      `Held snapshot erased local serve motion: ${JSON.stringify({ before, after: afterHold })}`,
    );

    await waitForOnline(
      page,
      (state) => (state.online?.duplicatePredictedEvents ?? 0) > 0,
      "delayed authoritative serve reconciliation",
      4_000,
    );
  } finally {
    await context.close();
  }
}

async function verifyP2PDirectOpenClose(baseUrl: string, wsUrl: string) {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  await installOpenPeerConnection(hostContext);
  await installOpenPeerConnection(guestContext);
  const host = await newDebugPage(hostContext, appUrl(baseUrl, wsUrl, { p2p: "1" }));
  const roomCode = await waitForRoom(host);
  const guest = await newDebugPage(guestContext, appUrl(baseUrl, wsUrl, { room: roomCode, p2p: "1" }));

  const hostDirect = await waitForOnline(host, (state) => state.online?.transportRoute === "p2p-host", "P2P host direct", 12_000);
  const guestDirect = await waitForOnline(guest, (state) => state.online?.transportRoute === "p2p-guest", "P2P guest direct", 12_000);
  assert(hostDirect.online?.p2pStatus.includes("DIRECT"), `Host did not enter direct status: ${JSON.stringify(hostDirect.online)}`);
  assert(guestDirect.online?.p2pStatus.includes("DIRECT"), `Guest did not enter direct status: ${JSON.stringify(guestDirect.online)}`);

  await guest.close();
  const afterClose = await waitForOnline(host, (state) => state.online?.status === "OPPONENT RECONNECTING" || state.online?.p2pStatus === "PEER DISCONNECTED", "P2P close propagation", 6_000);
  assert(afterClose.online?.transportRoute !== "p2p-host", `Host stayed in direct route after guest close: ${JSON.stringify(afterClose.online)}`);

  const resumedGuest = await newDebugPage(guestContext, appUrl(baseUrl, wsUrl, { room: roomCode, p2p: "1" }));
  const hostRenegotiated = await waitForOnline(host, (state) => state.online?.transportRoute === "p2p-host", "P2P host renegotiated", 12_000);
  const guestRenegotiated = await waitForOnline(resumedGuest, (state) => state.online?.transportRoute === "p2p-guest", "P2P guest renegotiated", 12_000);
  assert(hostRenegotiated.online?.p2pStatus.includes("DIRECT"), `Host did not renegotiate direct status: ${JSON.stringify(hostRenegotiated.online)}`);
  assert(guestRenegotiated.online?.p2pStatus.includes("DIRECT"), `Guest did not renegotiate direct status: ${JSON.stringify(guestRenegotiated.online)}`);
  await hostContext.close();
  await guestContext.close();
}

async function installStuckPeerConnection(context: BrowserContext) {
  await context.addInitScript({
    content: String.raw`
      class StuckDataChannel extends EventTarget {
        constructor(label) {
          super();
          this.label = label;
          this.readyState = "connecting";
        }

        send() {}

        close() {
          this.readyState = "closed";
          this.dispatchEvent(new Event("close"));
        }
      }

      class StuckPeerConnection extends EventTarget {
        constructor() {
          super();
          this.connectionState = "connecting";
          this.localDescription = null;
          this.remoteDescription = null;
        }

        createDataChannel(label) {
          return new StuckDataChannel(label);
        }

        async createOffer() {
          return { type: "offer", sdp: "v=0\r\no=stuck-host 1 1 IN IP4 127.0.0.1" };
        }

        async createAnswer() {
          return { type: "answer", sdp: "v=0\r\no=stuck-guest 1 1 IN IP4 127.0.0.1" };
        }

        async setLocalDescription(description) {
          this.localDescription = description;
        }

        async setRemoteDescription(description) {
          this.remoteDescription = description;
        }

        async addIceCandidate() {}

        async getStats() {
          return new Map();
        }

        close() {
          this.connectionState = "closed";
          this.dispatchEvent(new Event("connectionstatechange"));
        }
      }

      window.__curveballPeerConnectionFactory = () => new StuckPeerConnection();
    `,
  });
}

async function installOpenPeerConnection(context: BrowserContext) {
  await context.addInitScript({
    content: String.raw`
      window.__fakePeerLog = [];
      const log = (message) => window.__fakePeerLog.push(message);
      log("install:start");

      class OpenDataChannel extends EventTarget {
        constructor(label) {
          super();
          this.label = label;
          this.readyState = "connecting";
          log("channel:" + label + ":created");
          window.setTimeout(() => {
            if (this.readyState !== "connecting") return;
            this.readyState = "open";
            log("channel:" + label + ":open");
            this.dispatchEvent(new Event("open"));
          }, 20);
        }

        send() {
          log("channel:" + this.label + ":send");
        }

        close() {
          if (this.readyState === "closed") return;
          this.readyState = "closed";
          log("channel:" + this.label + ":close");
          this.dispatchEvent(new Event("close"));
        }
      }

      class OpenPeerConnection extends EventTarget {
        constructor() {
          super();
          this.connectionState = "new";
          this.localDescription = null;
          this.remoteDescription = null;
          log("pc:constructor");
        }

        createDataChannel(label) {
          log("pc:createDataChannel:" + label);
          const channel = new OpenDataChannel(label);
          this.markConnected();
          return channel;
        }

        async createOffer() {
          log("pc:createOffer");
          return { type: "offer", sdp: "v=0\r\no=open-host 1 1 IN IP4 127.0.0.1" };
        }

        async createAnswer() {
          log("pc:createAnswer");
          return { type: "answer", sdp: "v=0\r\no=open-guest 1 1 IN IP4 127.0.0.1" };
        }

        async setLocalDescription(description) {
          log("pc:setLocal:" + description.type);
          this.localDescription = description;
        }

        async setRemoteDescription(description) {
          log("pc:setRemote:" + description.type);
          this.remoteDescription = description;
          if (description.type === "offer") {
            this.dispatchRemoteDataChannel("reliable");
            this.dispatchRemoteDataChannel("unreliableSequenced");
          }
          this.markConnected();
        }

        async addIceCandidate() {}

        async getStats() {
          log("pc:getStats");
          return new Map([
            [
              "selected-pair",
              {
                type: "candidate-pair",
                state: "succeeded",
                selected: true,
                currentRoundTripTime: 0.012,
              },
            ],
          ]);
        }

        close() {
          log("pc:close");
          this.connectionState = "closed";
          this.dispatchEvent(new Event("connectionstatechange"));
        }

        dispatchRemoteDataChannel(label) {
          log("pc:datachannel:" + label);
          const channel = new OpenDataChannel(label);
          const event = new Event("datachannel");
          Object.defineProperty(event, "channel", { value: channel });
          this.dispatchEvent(event);
        }

        markConnected() {
          if (this.connectionState === "connected") return;
          this.connectionState = "connected";
          log("pc:connected");
          window.setTimeout(() => this.dispatchEvent(new Event("connectionstatechange")), 0);
        }
      }

      window.__curveballPeerConnectionFactory = () => new OpenPeerConnection();
      log("install:factory-set");
    `,
  });
}

async function verifyDirectFailureState(baseUrl: string, wsUrl: string) {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  await installStuckPeerConnection(hostContext);
  await installStuckPeerConnection(guestContext);
  const host = await newDebugPage(hostContext, appUrl(baseUrl, wsUrl, { p2p: "1" }));
  const roomCode = await waitForRoom(host);
  await newDebugPage(guestContext, appUrl(baseUrl, wsUrl, { room: roomCode, p2p: "1" }));

  const failed = await waitForOnline(host, (state) => state.online?.transportRoute === "server-routed" && state.online?.p2pStatus === "DIRECT CONNECTION FAILED", "direct failure", 12_000);
  assert(failed.online?.ready, `Direct setup failure should leave server-routed room playable: ${JSON.stringify(failed.online)}`);

  const routeDetail = await host.locator("#routeDetail").textContent();
  const retryVisible = await host.locator("#retryDirectButton").isVisible();
  const serverVisible = await host.locator("#serverRouteButton").isVisible();
  assert(routeDetail === "DIRECT CONNECTION FAILED", `Direct failure route detail was not visible: ${routeDetail}`);
  assert(retryVisible && serverVisible, "Direct failure did not expose retry and server-routed actions.");
  await hostContext.close();
  await guestContext.close();
}

try {
  const { port } = await roomServer.listen({ host: "127.0.0.1", port: 0 });
  const wsUrl = `ws://127.0.0.1:${port}/multiplayer`;
  const viteStarted = await startVite();
  vite = viteStarted.server;
  const baseUrl = viteStarted.baseUrl;
  const selectedChecks = new Set((process.env.BROWSER_CHECK ?? "").split(",").map((item) => item.trim()).filter(Boolean));
  const completedChecks: string[] = [];

  async function runCheck(name: string, check: () => Promise<void>) {
    if (selectedChecks.size > 0 && !selectedChecks.has(name)) {
      console.error(`verify:${name}:skip`);
      return;
    }
    console.error(`verify:${name}:start`);
    await check();
    completedChecks.push(name);
    console.error(`verify:${name}:pass`);
  }

  await runCheck("two-browser-create-join", () => verifyTwoBrowserCreateJoin(baseUrl, wsUrl));
  await runCheck("reconnect-resume-after-reload", () => verifyReconnectResumeAfterReload(baseUrl, wsUrl));
  await runCheck("online-menu-create-join-and-leave", () => verifyOnlineMenuCreateJoinAndLeave(baseUrl, wsUrl));
  await runCheck("online-menu-quick-match", () => verifyOnlineMenuQuickMatch(baseUrl, wsUrl));
  await runCheck("online-menu-bot-and-direct-actions", () => verifyOnlineMenuBotAndDirectActions(baseUrl, wsUrl));
  await runCheck("solo-online-bot-stale-recovery-and-serve", () => verifySoloBotAndStaleRecovery(baseUrl, wsUrl));
  await runCheck("local-predicted-paddle-starts-immediately", () => verifyPredictedPaddleStartsImmediately(baseUrl, wsUrl));
  await runCheck("snapshot-hold-preserves-local-serve", () => verifySnapshotHoldPreservesLocalServe(baseUrl, wsUrl));
  await runCheck("p2p-direct-open-close", () => verifyP2PDirectOpenClose(baseUrl, wsUrl));
  await runCheck("direct-connection-failed-ui", () => verifyDirectFailureState(baseUrl, wsUrl));

  console.log(
    JSON.stringify(
      {
        appUrl: baseUrl,
        wsUrl,
        verified: completedChecks,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  await vite?.close();
  await roomServer.close();
  await rm(tempRoot, { recursive: true, force: true });
}
