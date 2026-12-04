# Git Workflow (v0.2.0)

- `main` is always deployable.
- Feature work happens on short-lived branches named `phase-<n>/<short-description>` (for example, `phase-1/loads-migration`).
- Merges go through a pull request with at least one review. Direct pushes to `main` are not allowed once the repository has collaborators.
- CI runs linting, typechecking, unit tests, and integration tests on every pull request. A failing CI blocks the merge.
- No secrets in commits. A pre-commit hook or CI check rejects files matching secret patterns. If a secret is ever committed, rotate it immediately and rewrite the history; do not just delete the file.
- Preserve unrelated work. Do not delete working functionality without justification. Do not replace a real implementation with a mock response.

## Push gate (project rule)

Build and verify locally first. Nothing is pushed to GitHub without Aqib's explicit approval for that version. The daily build run builds and verifies only; Aqib reviews and approves the push himself.
