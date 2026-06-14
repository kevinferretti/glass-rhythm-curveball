import WebSocket from "ws";

const appUrl = process.env.APP_URL ?? "http://127.0.0.1:5187/";
const healthUrl = process.env.HEALTH_URL ?? defaultHealthUrl(appUrl);
const wsUrl = process.env.WS_URL ?? defaultWsUrl(appUrl);

function defaultWsUrl(url) {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = "/multiplayer";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function defaultHealthUrl(url) {
  const parsed = new URL(url);
  parsed.pathname = "/healthz";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

async function assertFetchOk(url, label) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${label} returned HTTP ${response.status}: ${url}`);
  }
  return response;
}

function waitForHello(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers: { Origin: new URL(appUrl).origin } });
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error(`Timed out waiting for multiplayer hello: ${url}`));
    }, Number(process.env.SMOKE_TIMEOUT_MS ?? 5_000));

    socket.once("message", (raw) => {
      clearTimeout(timeout);
      socket.close();
      const envelope = JSON.parse(raw.toString());
      if (envelope?.message?.type !== "hello") {
        reject(new Error(`Unexpected multiplayer hello payload: ${raw.toString()}`));
        return;
      }
      resolve(envelope.message);
    });
    socket.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

await assertFetchOk(appUrl, "App");
const health = await (await assertFetchOk(healthUrl, "Health")).json();
const hello = await waitForHello(wsUrl);

console.log(
  JSON.stringify(
    {
      appUrl,
      healthUrl,
      wsUrl,
      health,
      tickRate: hello.tickRate,
      ok: true,
    },
    null,
    2,
  ),
);
