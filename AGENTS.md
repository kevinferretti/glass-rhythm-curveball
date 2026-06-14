# Repository Agent Instructions

## Engineering Style

* Prefer modular design with small, cohesive units and clear ownership boundaries.
* Prefer SOLID principles where they reduce coupling or improve testability.
* Do not make deterministic demo behavior that masks failures in real application paths.
* After meaningful implementation work, update the project context docs when new durable knowledge was discovered: `docs/PROJECT_CONTEXT.md` and `docs/DECISIONS.md`.
* No shortcuts.

## Project Context

* Before non-trivial implementation, debugging, visual QA, multiplayer, or architecture work, read `docs/PROJECT_CONTEXT.md` for current project-specific context.
* Before changing established design direction or durable technical choices, also check `docs/DECISIONS.md`.

## Visual Debugging Context

* Manual visual QA usually happens at `http://100.78.38.82:5187/`, the fixed Vite dev server exposed over Tailscale. Do not assume a fallback local port is what the user is seeing.
* For visual regressions, verify the exact user-facing URL and capture `window.devicePixelRatio`, the `#game` canvas backing size, the CSS viewport size, and `window.__curveballDebug.snapshot().view`.
* The Three.js renderer intentionally uses bloom, fog, translucent glass panes, and a soft procedural environment. When the user says "blurry", distinguish render-resolution upscaling from intended atmospheric haze before changing the scene look.
* A last-known-good screenshot or commit is especially useful for separating regressions from subjective visual preference.

## Git Workflow

* Work directly on `main` unless the user explicitly asks for a branch or merge request.
* Before editing, check the branch with `git status --short --branch`; if needed, switch to `main` and fast-forward from `origin/main`.
* Commit completed work on `main` and push directly to `origin/main`.
* Do not create `codex/*` branches or merge requests unless the user explicitly requests that workflow.
* If `main` has moved while working, pull/rebase or otherwise fast-forward cleanly before pushing; do not overwrite remote work.
