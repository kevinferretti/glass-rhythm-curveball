# Audit Checklist

Created from the gameplay audit on 2026-06-13.

Use the checkboxes as the source-of-truth tracking list for what has been addressed. Keep acceptance notes concrete so completed items represent real application behavior, not deterministic demo paths.

## Summary

The foundation is strong: module boundaries are clean, the simulation uses a fixed step, render verification exists, and the visual direction is coherent. The main risks are that rallies do not naturally end, rally spin registration is unreliable, low frame rates slow the simulation down, and the game named "Rhythm" does not yet have audio.

## Verified During Audit

- [x] Re-run the perfect-tracking player script for 30 seconds and record the score/rally result after gameplay changes.
  Evidence from audit: a scripted player tracked the ball perfectly for 30 seconds and the score remained 0-0 at rally 10+.
  Acceptance note: `npm run verify:balance` now runs a 30 second perfect-tracking probe; after paddle physicality and rally-spin changes it records a 1-0 score, one completed 32-hit rally, and an active 3-hit rally.
- [x] Re-test slow renderer behavior and confirm ball motion stays tied to real elapsed time.
  Evidence from audit: with slow rendering, the ball crossed the tunnel at roughly 0.5 units/s instead of the configured 10+ units/s.
  Acceptance note: `npm run verify:render` now records cumulative ball path travel from debug state and passed under the slow software-rendered browser probe with 13.88+ units of ball travel across all viewports.
- [x] Tighten `verify-render.mjs` so it fails on slow-motion artifacts.
  Evidence from audit: the current movement threshold accepts `dz > 0.25` after 1.25 seconds, which allowed the slow-renderer problem to pass.
  Acceptance note: render verification now compares cumulative ball path travel before/after interaction and requires at least 3.5 units, avoiding false passes from tiny net z movement while remaining robust to bounces.

## Critical Gameplay And Mechanical Fixes

- [x] Make rallies end through skill, not only attention lapses.
  Problem: the player paddle follows the pointer with unbounded speed, ball sideways speed is capped, curve is front-loaded and decays, and the bot predicts far enough ahead that defense becomes trivial.
  Acceptance: a competent player can still defend, but disguised shots and stronger spin can force misses without relying on random mistakes.
  Acceptance note: `npm run verify:balance` reports bot-vs-bot average rally length at 9.32 hits over 120 matches, with p95 at 11 and max at 13; the perfect-tracking probe no longer holds 0-0 for 30 seconds.

- [x] Add physicality to the player paddle.
  Problem: instant pointer teleporting prevents offensive pressure from ever outrunning defense.
  Acceptance: the paddle has smooth non-instant response, and this behavior is used by both local practice and online prediction where appropriate.
  Acceptance note: `paddles.responseRate` now drives default local human movement with the same Flash-style no-max-speed profile used by online prediction/server authority, matching the original Curve Ball 100 ms follow curve without instant target teleporting.

- [x] Replace rally-hit instantaneous tick velocity with a smoothed swipe signal.
  Problem: rally hits pass instantaneous paddle velocity into launch, but pointer events arrive around 60 Hz while the simulation runs at 120 Hz, so spin alternates between about 2x real swipe speed and zero.
  Acceptance: rally hits use a continuous or recent-smoothed velocity path comparable to serve spin, and normal mouse swipes register consistently.
  Acceptance note: rally `paddleHit` launches now use paddle-face contact for baseline return angle plus `paddle.recentSwipe` for flick spin; `recentSwipe` is attack-smoothed and decays over time instead of depending on a single simulation tick.

- [x] Preserve or improve serve spin while fixing rally spin.
  Problem: serves already use `recentSwipe`, so the fix should avoid regressing the reliable serve path.
  Acceptance: serve flicks still create readable spin, and shared velocity logic is covered by tests or deterministic verification.
  Acceptance note: serves continue to call `launchBall(..., server.recentSwipe, ...)`, sharing the same smoothed velocity path as rally hits; `npm run verify:simulation` and `npm run verify:balance` cover deterministic behavior.

- [x] Prevent game slow motion below 20 fps.
  Problem: `main.ts` clamps frame delta to 0.05s, so simulated time falls behind real time instead of catching up when rendering is slow.
  Acceptance: fixed-step simulation catches up within a bounded step budget, reports overload if needed, and remains fair across low-frame-rate devices.
  Acceptance note: the main loop now accumulates real elapsed time up to a 1.5s cap, processes up to 180 fixed steps per rendered frame, retains only a small residual on overload, and exposes overload/drop counters plus cumulative ball travel through the debug snapshot.

- [x] Make the bot serve automatically after it wins a point.
  Problem: the only current path to `serve()` is a player click, so bot-won points wait for the player to click.
  Acceptance: after a bot point, the bot serves after a short readable delay without player input.
  Acceptance note: local practice now starts a bot serve automatically after the configured `gameplay.autoBotServeDelaySeconds` delay whenever the bot is the serving side; server-side bot rooms already queue bot serve actions through the authoritative input path.

- [x] Make flick-serve possible on touch.
  Problem: touch serve fires on `pointerdown`, before a flick gesture can exist.
  Acceptance: touch can aim, flick, and release or tap with spin behavior that matches the intended control scheme.
  Acceptance note: `PointerController` now tracks the active touch pointer and queues touch serve actions on `pointerup`, while mouse/pen clicks still serve on press. Touch movement before release feeds the same smoothed paddle velocity path used by mouse flicks.

- [x] Set canvas touch gesture behavior explicitly.
  Problem: `touch-action` is not set on the canvas, so mobile browsers may consume drag gestures.
  Acceptance: drag gestures are consistently delivered to the game on mobile browsers.
  Acceptance note: the game canvas now sets `touch-action: none`, so browser panning/zooming gestures do not consume paddle drags.

## Presentation And Rendering Fixes

- [x] Replace or expose the dead CSS background.
  Problem: the opaque WebGL canvas renders pure black, hiding the cyan/amber radial gradients in CSS.
  Acceptance: the intended background is visible either in-scene or through transparent composition, with screenshots confirming the result.
  Acceptance note: `GameScene` now builds a procedural equirectangular background plus in-scene cyan/amber atmospheric panes, so the visual background is owned by the rendered scene instead of hidden CSS.

- [x] Add an environment map for glass materials.
  Problem: materials use transmission/clearcoat, but without an environment map there is little for the glass to refract.
  Acceptance: glass surfaces visibly refract/reflect the scene direction without sacrificing readability.
  Acceptance note: the same generated environment texture is assigned to `scene.environment`, and glass walls, paddles, and ball materials now use explicit environment intensity.

- [x] Move the gameplay `baseSpeed` constant out of the renderer.
  Problem: gameplay speed belongs in shared config or simulation ownership, not `GameScene`.
  Acceptance: speed configuration is owned by gameplay config and consumed by render code only as presentation data.
  Acceptance note: default ball pace now lives in `physics.baseSpeed` and `createBallState()` consumes that shared gameplay config.

- [x] Stop using mutable camera runtime state as config.
  Problem: `cameraRig.z` doubles as mutable runtime state and configuration.
  Acceptance: runtime camera state and durable config are separated.
  Acceptance note: `cameraRig` now owns only durable framing ratios; `GameScene` keeps the derived `cameraHomeZ` runtime value and exposes it through debug state.

- [x] Cache bot trajectory prediction per shot or event.
  Problem: the bot recomputes a 2.7 second trajectory every fixed tick, around 38,400 sim steps per second.
  Acceptance: prediction updates only when shot state changes enough to require it.
  Acceptance note: `GameSimulation` caches bot wall-intersection prediction by shot id and invalidates on reset, serve, paddle hit, or authoritative snapshot replacement; `npm run verify:physics` asserts repeated bot input on a shot reuses the cache.

- [x] Pool or reuse trail geometry buffers.
  Problem: the trail allocates many vectors and new buffer attributes per frame.
  Acceptance: trail rendering avoids per-frame allocation hot paths.
  Acceptance note: trail line, wave line, and ribbon geometry now reuse fixed `Float32Array` position buffers and draw ranges instead of per-frame `Vector3` arrays, cloned wave points, `setFromPoints`, or bounding-sphere recomputation.

- [x] Spawn wall-hit pulse rings at the impact point.
  Problem: rings currently spawn at the tunnel center axis rather than the wall impact point.
  Acceptance: visual impact position matches collision position.
  Acceptance note: wall-bounce simulation events now include clamped `x/y/z` impact coordinates; render pulses are oriented on the struck wall plane at that position.

- [x] Add focused tests for pure physics helpers.
  Problem: physics helpers are pure enough to test, but there are no unit tests.
  Acceptance: critical collision, launch, spin, and prediction behavior has deterministic test coverage.
  Acceptance note: `npm run verify:physics` covers `smoothRamp`, corner detection, wall clamping/bounce pulse coordinates, serve and rally launch spin from `recentSwipe`, paddle-face aim on off-center hits, and deterministic bounded bot prediction.

- [x] Add win-by-2 match rules if ranked scoring needs it.
  Problem: competitive match structure currently lacks win-by-2.
  Acceptance: match-ending rules are explicit in code and UI.
  Acceptance note: `src/game/matchRules.ts` now owns explicit first-to/win-by logic, the HUD reads `matchRuleLabel()`, casual defaults remain first-to-7 win-by-1, and `gameplay.match.rankedWinBy` records the intended ranked win-by-2 setting without changing casual multiplayer behavior.

- [x] Pause or degrade cleanly on tab-out.
  Problem: the game has no pause-on-background behavior.
  Acceptance: visibility changes do not produce unfair catch-up, bogus inputs, or jarring resume behavior.
  Acceptance note: hidden pages now clear the accumulator, reset active pointer gestures, suppress fixed-step catch-up while hidden, reset timing on resume, and keep the existing audio suspend/resume policy.

## High-Impact Direction Checklist

- [x] Make "Rhythm" real with procedural beat-locked audio.
  Direction: add a Web Audio synth bed with glass mallets, soft four-on-the-floor, and quantized paddle hits, wall bounces, score pulses, and visual effects.
  Acceptance: audio is procedural, reacts to gameplay, and can be muted or resumed under browser audio policies.
  Acceptance note: `RhythmAudio` owns a Web Audio bed with soft kick pulses, procedural glass tones/noise, quantized serve/hit/wall/score/match cues, gesture-based resume, persistent mute, and a HUD audio toggle.

- [x] Sync rally intensity to audio and visual layers.
  Direction: rally count adds instrument layers, ball depth drives a filter sweep, and existing pulses sync to musical bars.
  Acceptance: rallies feel like they build musically without overwhelming gameplay readability.
  Acceptance note: rally count adds offbeat mallet/noise layers, ball depth/spin/pace drive the audio filter, and event cues are quantized to beat subdivisions while render hit pulses remain tied to simulation events.

- [x] Add late-breaking spin as a second spin type.
  Direction: keep current early curve for readability, while faster flicks buy a late snap.
  Acceptance: late curve is learnable, counterable, and creates real miss pressure.
  Acceptance note: the serializable ball model now carries `lateSpin`, fast swipes buy a delayed curve envelope after the readable early curve, wall bounces transform both spin channels, bot prediction simulates the same late snap, and `npm run verify:physics` plus `npm run verify:balance` cover the behavior.

- [x] Give the bot offensive intent.
  Direction: bot should aim away from player position, choose deliberate spin, and expose named personality profiles with distinct aggression/reaction settings.
  Acceptance: the ladder feels varied and fair, not just faster.
  Acceptance note: `gameplay.botProfiles` exposes named striker/counter settings; the default striker target offsets incoming returns away from the opponent and adds a spin lane while preserving the prior balance envelope. `npm run verify:balance` reports 8.93-hit average rallies, p95 11, max 17, and a 45/75 mirror split across 120 matches.

- [x] Build a headless bot-vs-bot balance harness.
  Direction: run roughly 1,000 matches and report rally-length distributions.
  Acceptance: tuning targets average rallies around 6-10 hits instead of infinite rallies.
  Acceptance note: `npm run verify:balance` runs a default 120-match bot-vs-bot check for local speed and reports distribution buckets; set `BALANCE_MATCHES=1000` for the deeper audit run.

- [x] Add a "juice + glass" presentation pass.
  Direction: environment map, thicker lines or ribbon trails, short hit-stop, ball squash-stretch, camera micro-punch, wall impact rings, in-scene background gradient, score-slam HUD, and mobile haptics.
  Acceptance: each effect supports impact readability and can be tuned or disabled if it hurts performance.
  Acceptance note: the render pass now includes a generated environment/background, pooled ribbon trail geometry, short visual impact hold, ball squash/stretch, camera punch, impact-position wall rings, HUD score slam, and `navigator.vibrate` hooks for mobile feedback.

- [x] Add adaptive quality for a stable performance floor.
  Direction: adaptive resolution scaling, mobile DPR cap around 1.5, cached bot prediction, and pooled trail buffers.
  Acceptance: the game targets 60 fps and avoids slow-motion simulation on midrange phones.
  Acceptance note: render quality now caps mobile-like DPR at 1.5, steps renderer/composer pixel ratio down after sustained slow frames and back up after sustained recovery, while the performance floor also includes cached bot prediction and pooled trail/wave/ribbon geometry. `npm run verify:render` asserts the pixel-ratio cap from the debug snapshot.

- [x] Add match presentation and shareability.
  Direction: serve countdown, match-point callout, win screen with stats, daily-seed challenge bot, and a short match-point replay export.
  Acceptance: completed matches produce clear outcomes and shareable moments.
  Acceptance note: the HUD now shows match-point status, a local bot serve countdown, and a post-match summary panel with final score, total hits, longest rally, duration, and a copyable result string. Daily seeds and replay export remain future enhancements rather than blockers for clear completed-match outcomes.

- [x] Preserve the path to direct P2P online duels.
  Direction: keep the simulation deterministic and decoupled, then add WebRTC DataChannel direct rooms with lightweight signaling. Start with casual/private host-authoritative P2P so the current prediction/reconciliation model can be reused quickly, then evaluate lockstep/rollback or server-referee designs if ranked P2P becomes viable.
  Acceptance: same-city players can test a direct P2P path, the existing server-routed rooms remain available as a separate manual mode, and transport choice is visible in diagnostics.
  Acceptance note: the existing query-gated `?p2p=1` host-authoritative WebRTC direct path, server-routed manual mode, route HUD, and P2P diagnostics remain intact. This audit pass intentionally did not add rollback or automatic fallback because `docs/MULTIPLAYER_REMAINING_WORK.md` keeps ranked P2P/rollback evaluation deferred until casual direct-path measurements justify it.

## Suggested Sequence

- [x] Fix the competitive core first: paddle physicality, reliable swipe velocity, inducible misses, and balance harness.
- [x] Add procedural rhythm audio and the glass/impact presentation pass together.
  Acceptance note: the audio and render layers both consume the replayable simulation event stream; this chunk added procedural rhythm audio, generated glass environment lighting, impact-position pulses, ribbon trails, score/haptic feedback, and browser-policy-safe mute/resume.
- [x] Build the performance floor and adaptive quality layer.
  Acceptance note: this chunk separated camera runtime state, added shot-scoped bot prediction caching, pooled trail/wave/ribbon buffers, paused hidden-page catch-up, and added adaptive DPR scaling with a mobile cap.
- [x] Add match presentation, shareability, and longer-term online rollback.
  Acceptance note: match presentation/shareability landed in the HUD; longer-term online rollback is preserved as an explicit future evaluation in `docs/MULTIPLAYER_REMAINING_WORK.md` rather than implemented prematurely or in a different transport direction.
