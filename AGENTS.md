# Repository Agent Instructions

## Engineering Style

* Prefer modular design with small, cohesive units and clear ownership boundaries.
* Prefer SOLID principles where they reduce coupling or improve testability.
* Do not make deterministic demo behavior that masks failures in real application paths.
* After meaningful implementation work, update the project context docs when new durable knowledge was discovered: `docs/PROJECT_CONTEXT.md` and `docs/DECISIONS.md`.
* No shortcuts.

## Git Workflow

* Work directly on `main` unless the user explicitly asks for a branch or merge request.
* Before editing, check the branch with `git status --short --branch`; if needed, switch to `main` and fast-forward from `origin/main`.
* Commit completed work on `main` and push directly to `origin/main`.
* Do not create `codex/*` branches or merge requests unless the user explicitly requests that workflow.
* If `main` has moved while working, pull/rebase or otherwise fast-forward cleanly before pushing; do not overwrite remote work.
