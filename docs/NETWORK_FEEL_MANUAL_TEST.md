# Network Feel Manual Test

Use this script for quick solo online bot checks after multiplayer feel changes.

## Local Setup

1. Start the room server:

   ```bash
   npm run server
   ```

2. Start the app in another terminal:

   ```bash
   npm run dev
   ```

3. Open:

   ```text
   http://localhost:5187/?online=1&bot=1&netdebug=1
   ```

## Test Pass

1. Wait for the network debug overlay to show `READY` and a room code.
2. Serve once.
3. Move the paddle aggressively through all four corners for 30 to 60 seconds.
4. Keep rallying long enough to see several authoritative events, paddle samples, and snapshots.
5. Record the values below before refreshing or closing the tab.

## Values To Record

```text
Date/time:
URL:
Browser/device:
Room code:
RTT ms:
RTT jitter ms:
Paddle jitter ms:
Interpolation delay:
Remote sample count:
Last correction:
Max correction:
Hard corrections (should usually stay 0; corrections above 1.85 units snap):
Held snapshots:
Stale packets:
Deduped predicted events:
Reconnect attempts:
Feel notes:
  Local paddle response:
  Opponent paddle jitter:
  Ball correction or rubber-banding:
  Missed hit feel:
  Room flow or reconnect behavior:
  Server instability:
```

## Public VPS Variant

When the public dev servers are running, use:

```text
http://15.204.255.0:5187/?online=1&bot=1&netdebug=1&ws=ws%3A%2F%2F15.204.255.0%3A8787%2Fmultiplayer
```
