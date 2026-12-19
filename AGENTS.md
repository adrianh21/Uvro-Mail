# Agent Guidelines

## Releases

Releases are automated by [`.github/workflows/release.yml`](.github/workflows/release.yml):

- **Do not manually create or push version tags (`git tag v*`)** unless the user explicitly asks for a manual release. GitHub Actions tags and publishes releases automatically after merges to `main`.
- **Automatic behavior on merge to `main`:**
  - Publishes a **patch** release (`vX.Y.Z` → `vX.Y.(Z+1)`) when runtime files change.
  - Skips releasing when only non-runtime files change (`*.md`, `docs/**`, `.github/**`, `.agents/**`, `*_test.go`, `frontend/**/*.test.*`, `frontend/**/*.spec.*`, `.gitignore`, `.editorconfig`, `LICENSE*`) or when the commit message includes `[skip release]` / `[release skip]`.
- **PR labels** (because installed copies auto-update from releases, label PRs thoughtfully):
  - `release:minor` — user-facing new feature or notable enhancement (bumps `vX.(Y+1).0`).
  - `release:major` — breaking change or major milestone (bumps `v(X+1).0.0`).
  - `release:patch` — force a patch release even if only non-runtime files changed.
  - `skip-release` — skip publishing a release (e.g., internal refactors or changes that should not prompt users to update).
