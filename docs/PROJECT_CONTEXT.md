# Project Context

Durable project knowledge for future contributors and agents.

## Notes

* Runtime code is organized around explicit ownership boundaries:
  * `src/main.ts` is the composition root and fixed-step animation loop only.
  * `src/game/` owns game simulation, scoring, serve flow, bot prediction, and reusable physics helpers.
  * `src/rendering/` owns Three.js scene construction, materials, trails, pulses, responsive camera framing, and screen-space projection helpers.
  * `src/input/` owns browser pointer mapping into arena coordinates.
  * `src/ui/` owns DOM HUD presentation.
  * `src/debug/` owns the browser debug snapshot consumed by Playwright render verification.
* The simulation is now headless and render-agnostic:
  * `src/game/state.ts` defines plain-data paddle, ball, game state, input, and simulation event types.
  * `src/game/vector.ts` provides the small vector math needed by the sim without importing Three.js.
  * `GameSimulation.updateFixed()` consumes per-player `PlayerInput` structs and emits replayable `SimulationEvent` records instead of invoking render callbacks.
  * `GameScene` owns only visual objects and consumes simulation state/events for mesh updates, pulses, and trail clearing.
* The bot remains deterministic and tick-based through `GameSimulation.createBotInput(tick)`, which keeps practice mode available while matching the future server-authoritative input shape.
* `npm run verify:simulation` compiles only the shared game modules into a temporary Node/CommonJS output under `artifacts/sim-check` and runs a deterministic replay comparison across two simulations.
