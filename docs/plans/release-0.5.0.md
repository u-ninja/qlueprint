# Release 0.5.0: checklist

Mode: gated (a release is hard to reverse). Prepared by kit on 2026-12-29. **Owner approval** gates are marked [OWNER]; no one else may pass them. Hugo confirms readiness before the first of them.

Branch `feat/essentials` (it also holds `feat/database-actions`). Nothing here is merged, tagged or pushed.

## Done

- [x] `apps/desktop/CHANGELOG.md` has a 0.5.0 entry and a Known limits note (kit).
- [x] What's new needs no separate copy: `src/lib/changelog.ts` reads `CHANGELOG.md` and shows its `- ` lines. Prose under `### Known limits` is not shown in the app.
- [x] Way back: tags v0.1.9 to v0.4.0 exist, and 0.4.0 stays downloadable. Do not delete it.

## Owner decisions (2026-12-29)

- Known limits go into the GitHub release notes by hand; the workflow stays as it is.
- 0.5.0 ships before the website, which comes next.
- The hand cursor doesn't block the release: check it on the 0.5.0 build, and if buttons still show an arrow, look at the Windows cursor theme.
- The README keeps its old screenshots (marked TODO) unless the owner supplies real ones before the release.

## Version files (edit together, after hugh and liv are done)

| File | Line | Edit |
|---|---|---|
| `apps/desktop/package.json` | 4 | `"version": "0.4.0"` to `"0.5.0"` |
| `apps/desktop/src-tauri/Cargo.toml` | 3 | `version = "0.4.0"` to `"0.5.0"` |
| `apps/desktop/src-tauri/tauri.conf.json` | 5 | `"version": "0.4.0"` to `"0.5.0"` |
| `apps/desktop/src-tauri/Cargo.lock` | 1247 | package `desktop_app` to `0.5.0` (run `cargo check`; don't hand-edit) |

The root `package.json` (1.0.0) is a workspace and is not released. The app shows the version from `src/lib/utils.ts` (check it reads the config, not a literal). Re-run `grep -rn "0\.4\.0"` for anything left.

## Left, in order

1. [ ] Finish and commit the open work: CSV import (liv, hugh), then everything else pending in `git status`. Commits follow the CLAUDE.md `Pending:` and `Next:` rule. Owner: ullas to route; commits only when the owner asks.
2. [ ] `/simplify` on the pending diff. Owner: whoever commits.
3. [ ] README: new screenshots, the feature list, and the "Not built yet" line (README.md:76; import, SSH and Stop are now built). Owner: lou.
4. [ ] Version bump (table above), then regenerate `Cargo.lock`. Owner: kit.
5. [ ] Full checks: `tsc`, front-end tests (`apps/desktop/tests`), `cargo test` and `cargo clippy`, the ignored database tests (export with a million rows, Stop on a 60-second query), the JSON editor walk-through. Owner: nat and the QA agents; alma for CI.
6. [ ] Hugo confirms readiness against this list. Owner: hugo.
7. [ ] [OWNER] Approve the release and the merge into `main`.
8. [ ] Merge `feat/essentials` into `main`. Owner: ullas, after approval.
9. [ ] Push `main` and see CI green (`.github/workflows/desktop-build.yml`: macOS arm64, Windows x64, Linux x64). Owner: alma.
10. [ ] Build the installers per platform (the tag build does this; run a non-tag build first to catch failures). Windows .msi/.exe, macOS .dmg, Linux .deb/.AppImage. Owner: alma, dina for the updater files.
11. [ ] Smoke test the installers: install, connect, run and stop a query, import a CSV, export a table, open an SSH tunnel to PostgreSQL, update from 0.4.0 and see What's new. Windows is the real test; macOS and Linux are untested, so say so. Owner: nat.
12. [ ] [OWNER] Approve the tag `v0.5.0`.
13. [ ] Tag `v0.5.0` and push it; the workflow builds the GitHub release from the changelog. Owner: kit prepares, ullas runs it.
14. [ ] GitHub release: check the notes (the workflow copies only the `- ` lines; paste Known limits in by hand), check the assets and updater files, and the first-launch warnings. Owner: kit, dina.
15. [ ] [OWNER] Approve publishing the release if it is left as a draft.
16. [ ] Delete merged branches, local and on GitHub (`feat/essentials`, `feat/database-actions`, any merged worktree branches). Owner: ullas, after the owner confirms.

## Way back

If the release is bad: unpublish the release, leave 0.4.0 as the latest, fix forward as 0.5.1. Don't move or reuse the tag. Keep the branches until the release has been smoke tested.
