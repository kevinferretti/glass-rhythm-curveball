# Decisions

Durable decision log for project design choices.

## Decision Log

* Split the browser prototype into focused modules instead of continuing to grow a monolithic `src/main.ts`.
  The current boundary keeps `main.ts` as bootstrap/timing, places game rules in `src/game/`, Three.js ownership in `src/rendering/`, pointer adaptation in `src/input/`, HUD DOM updates in `src/ui/`, and Playwright-facing debug state in `src/debug/`.
* Keep the first architecture pass behavior-preserving.
  That pass intentionally left the simulation on Three.js vector types so it could reduce coupling without forcing a large model rewrite.
* Move the simulation to plain-data, headless state before adding online multiplayer.
  Server-authoritative multiplayer needs the Node server and browser client to run the same rules without Three.js meshes or render callbacks. `src/game/state.ts` and `src/game/vector.ts` now define that shared model, `GameSimulation.updateFixed()` consumes explicit per-player input structs, and visual effects are emitted as `SimulationEvent` records that clients can replay or suppress during fast-forward/correction flows.
* Keep the local bot as a deterministic tick-based input producer instead of a wall-clock side path.
  Practice mode still works, but the bot now uses the same input channel as a future remote player. This makes deterministic replay verification and server-side simulation simpler.
* Implement the first online milestone as server-authoritative WebSocket rooms.
  The Node server in `server/` runs the shared `GameSimulation` at 120 Hz, accepts two players per lobby code, queues input action presses for one authoritative tick, sends reliable simulation events, and broadcasts full model snapshots at 60 Hz. This gets end-to-end online play working before the later smoothness layer adds interpolation, hit fast-forward, and correction blending.
* Keep the transport protocol WebTransport-ready without making WebTransport the default.
  `src/multiplayer/protocol.ts` wraps every message in a channel-aware envelope with `reliable` and `unreliableSequenced` channels. The current WebSocket adapter maps both channels onto TCP for broad deployability, while preserving the API shape needed for a future WebTransport datagram/stream adapter.
* Keep simulation canonical and localize only browser boundaries for player 2.
  Player 0 remains the `-z` paddle and player 1 remains the `+z` paddle on both server and clients. The second browser switches camera side, pointer wall, HUD score order, labels, and win/loss text locally, avoiding duplicated or mirrored simulation rules.
* Move online feel from snapshot streaming to local prediction plus authoritative reconciliation.
  The browser now advances the shared simulation locally for instant paddle/serve/hit response, streams inputs to the server, interpolates opponent paddle samples through an adaptive buffer, and treats low-rate full snapshots as correction data. Reliable server events carry the post-event model and timing so clients can reset to the authoritative hit/serve state, fast-forward through stored local inputs, suppress duplicate predicted visual effects, and blend small ball presentation corrections instead of rubber-banding. Safety snapshots are briefly held after local serve/hit predictions so they do not erase local responsiveness while the authoritative event is in flight.
* Separate high-rate paddle samples from full safety snapshots.
  The server sends paddle-only samples at 30 Hz for opponent interpolation and full model snapshots at 15 Hz for drift recovery. This keeps the WebSocket implementation smooth now while matching the eventual WebTransport shape: unreliable/sequenced datagrams for paddle samples and reliable messages for room, score, serve, and hit events.
