# Admin design system — phase progress

Execution state for the plan approved on 2026-08-11
(`~/.claude/plans/role-design-context-stateful-sloth.md`).

**Build/verify commands** (this repo has no root `build`/`check` script; per
workspace):

```bash
npm run typecheck -w @gogocash/admin-native
npm test -w @gogocash/admin-native
npm run test:coverage -w @gogocash/admin-native   # 60% floors on src/**/*.ts
```

CI is **Depot** (`.depot/workflows/`), not GitHub Actions. `.github/workflows/`
is deliberately empty. The pre-deploy-verify check-run reports `failure` while
still running, so merge decisions read `depot ci logs <job>` rather than trusting
the status rollup.

## Statuses

`[ ] Pending` · `[/] In Progress` · `[PR Pending]` · `[PR Merged]` · `[x] Completed`

| Phase | Scope | Branch | PR | CI | Status |
|---|---|---|---|---|---|
| A | Token foundation — palette, contrast, tokens, typography, breakpoints, elevation, numeric, gate test | `feat/admin-native-design-system` | [#1677](https://github.com/mygogocash/gogocash-monorepo/pull/1677) | CLEAN 17/17 | `[x] Completed` |
| B1 | Provider slice — ThemeProvider, useThemedStyles, preference store, ThemedStack, stub extensions | same | [#1677](https://github.com/mygogocash/gogocash-monorepo/pull/1677) | CLEAN 17/17 | `[x] Completed` |
| B2 | `surfaces.ts` composite recipes | same | [#1677](https://github.com/mygogocash/gogocash-monorepo/pull/1677) | CLEAN 17/17 | `[x] Completed` |
| C1 | Shared primitives — BarChart, MoneyPathListScreen, ConfirmWriteSheet, WebFallbackScreen | same | [#1677](https://github.com/mygogocash/gogocash-monorepo/pull/1677) | CLEAN 17/17 | `[x] Completed` |
| C2 | Read-only band — 14 files | same | [#1677](https://github.com/mygogocash/gogocash-monorepo/pull/1677) | CLEAN 17/17 | `[x] Completed` |
| C3 | Catalog band — 13 files | merged into `feat/admin-native-design-system` | [#1678](https://github.com/mygogocash/gogocash-monorepo/pull/1678) | n/a (feature-branch base) | `[x] Completed` — merged via #1677; verified locally: tsc clean, 572 tests, gate 25/25 |
| C4 | Money-path write screens — 5 files | merged, branch deleted | [#1679](https://github.com/mygogocash/gogocash-monorepo/pull/1679) | 11 SUCCESS / 9 skipped / 0 failed | `[x] Completed` — merged `6cf58997` on founder authorisation ("if ci pass merge it") |
| C5 | Flip `DARK_MODE_ENABLED` | `feat/admin-native-enable-dark-mode` (deleted) | [#1681](https://github.com/mygogocash/gogocash-monorepo/pull/1681) | 9 pass / 9 skipping / 0 failed | `[x] Completed` — merged `42721c20`; dark verified by measurement on `main` |
| C5b | Theme picker on Profile | — | — | — | `[ ] Pending` — the store and `setPreference` already ship; only the control is missing |
| D | Read-only analytics backfill (API) | — | — | — | `[ ] Pending` |
| E | Region + settlement (schema) | — | — | — | `[ ] Pending` — security review |
| F | Money-path batch | — | — | — | **Not built, by decision** |
| G | Lending domain | — | — | — | `[ ] Pending` — new financial product |

## Migration ratchet

`UNMIGRATED` in `apps/admin-native/src/__tests__/theme-contract.test.ts` is the
progress bar. Seeded at the measured **36**; the count may only fall.

| Checkpoint | Remaining |
|---|---|
| Seed | 36 |
| After C1 | 32 |
| After C2 | 18 |
| After C3 | 5 |
| After C4 (#1679) | **0** |

The ratchet is at 0 and `UNMIGRATED` is empty, so the gate now fails the build for
any *new* screen that omits an explicit themed text colour. That is the
precondition C5 was waiting on, and it is the whole reason the flag could flip.

## Dark mode: what is verified, and what is not

`DARK_MODE_ENABLED = true` since `42721c20` (#1681). Verified by measuring the
running web build rather than by reading the flag: canvas `rgb(9, 13, 22)`, card
`rgb(17, 24, 39)`, links `rgb(0, 204, 153)`, and the day canvas absent from the
tree — so the swap is complete rather than partial. The native Stack header
follows too, which is `ThemedStack` pinning it from the theme.

**The "needs a reload" observation was an instrument fault, not a bug.** Under
Chrome DevTools media emulation the palette only applied on load. Diagnosed by
registering an independent `prefers-color-scheme` listener on *both*
`addEventListener` and the legacy `addListener`, then flipping the emulated
scheme: `matchMedia().matches` flipped to `true` while **both** listeners fired
**zero** times. The browser dispatches no `change` event under emulation, so
nothing in the app could have reacted. react-native-web's own wiring is intact —
`useColorScheme` → `Appearance.addChangeListener` →
`query.addListener('(prefers-color-scheme: dark)')`, with cleanup
(`node_modules/react-native-web/dist/exports/{useColorScheme,Appearance}/index.js`).

Still **unverified**: a live OS-preference switch on an iOS or Android build,
where `Appearance` is a native module rather than `matchMedia`. Not attempted
because `apps/admin-native` has no `ios/` directory, so a native run means an
`expo prebuild` writing `ios/` and `android/` into this **shared** worktree plus a
first CocoaPods/Xcode build that has never run on this machine. Deferred as its
own task rather than bundled into a styling change.

#1679 was verified against `main` rather than taken on the subagent's word —
`parallelRunApprovals.ts`, `screenRegistry.ts`, `darkModeFlag.ts` and
`useConfirmedMutation.ts` are all byte-identical to `main`.

`feat/admin-native-design-system` is fully merged into `main` and nothing depends
on it now. Safe to delete; left in place rather than removed unasked.

## Phases that do NOT auto-merge

The directive says auto-merge on green. Two exceptions, stated rather than
assumed:

1. **C4 and anything touching `parallelRunApprovals.ts`.** That file is a
   committed artifact precisely so granting a money-path approval is a pull
   request with a diff, a reviewer and a date. Auto-merging it would defeat the
   control it exists to be. PR opens; a human merges.
2. **Phases E and G.** A schema migration on withdrawals and a net-new lending
   ledger both trigger security review under the repo mandate.

Everything else — tokens, components, read-only and catalog restyles, tests —
auto-merges once Depot is green.

## Notes

- **This worktree is shared.** Another session committed #1672 into it and moved
  HEAD off the feature branch mid-edit. Parallel subagents therefore run with
  `isolation: "worktree"`, never in the shared tree.
- **The base moves under long-running work.** #1674 and #1676 landed during
  Phase C; a rebase and full re-verify is required before every push, because a
  PR is checked out as `refs/pull/N/merge` and inherits base defects.
- `min-release-age=7` means CI can go red ~7 days after a dependency publishes,
  on a commit that changed nothing. A red with no culprit commit is that.

## Merged to main

| Commit | Contents |
|---|---|
| `0131b10a` (#1677) | Phases A, B1, B2, C1, C2 + C3 (catalog band, via #1678). Verified on `main`: tsc clean, 53 files / 572 tests, ratchet at 5. |
| `6cf58997` (#1679) | C4 money-path write screens. Ratchet to 0. |
| `42721c20` (#1681) | C5 — `DARK_MODE_ENABLED = true`. Verified on `main`: tsc clean, 53 files / 574 tests. |

`feat/admin-native-design-system` is fully merged and nothing depends on it. Safe
to delete; left in place rather than removed unasked.

## Next, in value order

1. **Phase D, first step only — and it may be free.** `dashboardApi.ts:129-159`
   projects `growth.registrations` and drops everything else, while
   `dashboard.service.ts:1840` already returns a `statistics` bundle built by
   `statisticsFromTimeSeries` (`:639`) with day/week/month/quarter/year series
   (`:673-689`). Widening the client projection could make the flagship dual-line
   chart real with **zero** backend work. Confirm the series' actual fields
   against `statisticsBundle` (`:567`) before building any chart on it.
2. **C5b** — the theme picker control on Profile.
3. **Native dark-mode check** — see the caveat above.
4. Phases E and G remain security-review gated; F stays not built, by decision.
