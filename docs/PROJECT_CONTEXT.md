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
* The simulation still uses Three.js vectors and render-created paddle/ball objects. This is a pragmatic boundary for the current prototype, not a fully engine-agnostic domain model.
