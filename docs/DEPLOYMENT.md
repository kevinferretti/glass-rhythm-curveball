# Deployment

Production serves the Vite build as static files and runs the multiplayer server as a separate Node process behind HTTPS/WSS.

The OVH demo deployment is published at `https://curveball.demos.kevinferretti.com`.

## Build And Start

```bash
npm ci
npm run build
npm start
```

`npm start` runs only the multiplayer server. It does not start the Vite dev server.

## OVH Docker Deployment

The OVH deployment uses two containers on the external `edge-proxy` Docker network:

- `glass-rhythm-curveball-web:80` serves the built Vite app through Caddy.
- `glass-rhythm-curveball-server:8787` serves `/healthz` and `/multiplayer`.

Deploy from the OVH host with:

```bash
bash scripts/deploy-ovh.sh
```

The script packages the current working tree into `/opt/glass-rhythm-curveball/releases/<release>`, updates `/opt/glass-rhythm-curveball/current`, builds both Docker targets, waits for container healthchecks, and keeps recent releases. It intentionally warns when deploying uncommitted changes.

The public route is owned by the `ovh-edge-proxy` repository:

```text
curveball.demos.kevinferretti.com /healthz      -> glass-rhythm-curveball-server:8787
curveball.demos.kevinferretti.com /multiplayer  -> glass-rhythm-curveball-server:8787
curveball.demos.kevinferretti.com /*            -> glass-rhythm-curveball-web:80
```

## OVH Auto Deploy

GitLab CI deploys pushes to `main` through the `deploy:ovh` job in `.gitlab-ci.yml`. The job runs after the verify stage, SSHes to the OVH host as `codex`, updates the managed source checkout at `/opt/glass-rhythm-curveball/source` to the tested commit, runs `scripts/auto-deploy-ovh.sh`, and smoke-tests the public app/WebSocket route before the deploy succeeds.

The required protected GitLab CI variables are:

- `OVH_SSH_PRIVATE_KEY_B64`: masked variable containing the base64-encoded dedicated deploy SSH private key.
- `OVH_SSH_HOST`: defaults to `100.78.38.82`.
- `OVH_SSH_USER`: defaults to `codex`.
- `OVH_SSH_PORT`: defaults to `22`.

The OVH host also has a systemd timer that can poll GitLab `origin/main` every 30 seconds as a fallback. The timer uses the same managed clean checkout at `/opt/glass-rhythm-curveball/source`, so uncommitted work in the Codex workspace does not get deployed or block pushed commits.

Install or refresh the host units with:

```bash
sudo cp deploy/ovh/systemd/glass-rhythm-curveball-autodeploy.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now glass-rhythm-curveball-autodeploy.timer
```

Run an immediate deploy check with:

```bash
sudo systemctl start glass-rhythm-curveball-autodeploy.service
```

Inspect deploy status with:

```bash
systemctl list-timers glass-rhythm-curveball-autodeploy.timer --no-pager
journalctl -u glass-rhythm-curveball-autodeploy.service -n 120 --no-pager
```

Each successful deploy runs `scripts/deploy-ovh.sh`, then verifies the public app, `/healthz`, and `/multiplayer` with `npm run smoke:public` before recording the deployed commit in `/opt/glass-rhythm-curveball/shared/auto-deploy/deployed-sha`.

## Environment

Server:

- `HOST`: bind host, default `0.0.0.0`.
- `PORT`: bind port, default `8787`.
- `ALLOWED_ORIGINS`: comma-separated browser origins allowed to open `/multiplayer`. Leave empty only for local/dev testing.
- `MAX_MESSAGE_BYTES`: WebSocket payload cap, default `98304`.
- `CLIENT_MESSAGE_LIMIT` / `CLIENT_MESSAGE_WINDOW_MS`: per-connection reliable/control message limit, default `240` per `1000ms`. Active assigned-player `unreliableSequenced` input is validated separately so normal fixed-step input bursts do not trip the control-message limiter.
- `ROOM_ATTEMPT_LIMIT` / `ROOM_ATTEMPT_WINDOW_MS`: room create/join/resume attempts per remote address, default `20` per minute.
- `SIGNALING_MESSAGE_LIMIT` / `SIGNALING_MESSAGE_WINDOW_MS`: P2P signaling messages per connection, default `120` per `10000ms`.
- `HEARTBEAT_INTERVAL_MS` / `HEARTBEAT_TIMEOUT_MS`: server WebSocket ping cadence and timeout, default `10000ms` / `30000ms`.
- `IDLE_CLIENT_TIMEOUT_MS`: connected clients that never enter a room are closed after this duration, default `60000ms`.
- `WAITING_ROOM_TIMEOUT_MS`: abandoned one-player waiting rooms are closed after this duration, default `300000ms`.
- `FINISHED_ROOM_TIMEOUT_MS`: finished rooms are closed after this duration if no rematch starts, default `120000ms`.
- `MAX_ROOM_LIFETIME_MS`: absolute room lifetime cap, default `7200000ms`.
- `ACTION_PRESS_MIN_INTERVAL_TICKS`: minimum ticks between accepted action presses per player, default 20% of one network second.
- `REPLAY_CAPTURE_TICKS`: rolling input/event frames retained per room for suspicious replay capture, default 45 seconds.
- `MATCH_RESULTS_PATH`: JSONL match result output path, default `artifacts/match-results.jsonl`.
- `SUSPICIOUS_REPLAY_DIR`: directory for suspicious replay JSON files, default `artifacts/suspicious-replays`.
- `RANKED_PROFILES_PATH`: server-owned ranked profile/rating JSON path, default `artifacts/ranked-profiles.json`.

Client build:

- `VITE_MULTIPLAYER_URL`: default multiplayer URL baked into the static app, for example `wss://play.example.com/multiplayer`.
- `?ws=` still overrides the build-time URL for manual testing.

## Reverse Proxy

Terminate TLS at the proxy. Serve `dist/` as static files and forward `/multiplayer` WebSocket upgrades plus `/healthz` to the Node process.

Minimal Nginx shape:

```nginx
server {
  listen 443 ssl http2;
  server_name play.example.com;

  root /srv/glass-rhythm-curveball/dist;
  index index.html;

  location / {
    try_files $uri /index.html;
  }

  location /healthz {
    proxy_pass http://127.0.0.1:8787;
  }

  location /multiplayer {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

## Process Supervision

Run `npm start` under systemd, pm2, Docker, or the platform supervisor. The server handles `SIGINT`/`SIGTERM`, sends `serverShutdown` to connected clients, closes rooms, and exits.

## Smoke Check

```bash
APP_URL=https://play.example.com/ \
HEALTH_URL=https://play.example.com/healthz \
WS_URL=wss://play.example.com/multiplayer \
npm run smoke:public
```

For the OVH demo:

```bash
APP_URL=https://curveball.demos.kevinferretti.com/ \
HEALTH_URL=https://curveball.demos.kevinferretti.com/healthz \
WS_URL=wss://curveball.demos.kevinferretti.com/multiplayer \
npm run smoke:public
```

The health response intentionally reports aggregate counts only: active rooms, connected clients, bot rooms, P2P rooms, reconnects, room errors, signaling count, rate-limit drops, and average reported RTT. It does not expose room codes, reconnect tokens, client IDs, or addresses.
