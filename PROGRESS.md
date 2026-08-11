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
| C5b | Theme picker on Profile | `feat/admin-native-theme-picker` (deleted) | [#1683](https://github.com/mygogocash/gogocash-monorepo/pull/1683) | 9 pass / 9 skipping / 0 failed | `[x] Completed` — merged `67b11806`; full WAI-ARIA radio pattern, measured 44×109 |
| D1 | Widen the client projection to keep the `statistics` series | `feat/admin-native-statistics-projection` (deleted) | [#1684](https://github.com/mygogocash/gogocash-monorepo/pull/1684) | 9 pass / 9 skipping / 0 failed | `[x] Completed` — merged `7a260874`; zero API work, as predicted |
| D2 | Chart GMV and payout over time | `feat/admin-native-money-over-time` | [#1685](https://github.com/mygogocash/gogocash-monorepo/pull/1685) | — | `[/] In Progress` — **bars on a shared scale**; `react-native-svg` declined |
| D3+ | 70/30 split, fee cap, USD, merchant dimension, leakage, funnel, MAU | — | — | — | `[ ] Pending` |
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

## Phase D1: verified, and the backend really was free

The plan said to check before building, and the check paid off.
`GET /admin/dashboard/insights` **already returns** a top-level `statistics`
bundle (`apps/api/src/admin/dashboard/dashboard.service.ts:1840`) with `day`,
`week`, `month`, `quarter` and `year`, each
`{categories: string[], series: [{name, data}] × 4, description}`. The series are
**Clicks, Conversions, Sale Amount, Estimated Earnings** — Sale Amount is GMV and
Estimated Earnings is payout. `dashboardApi.ts` projected only
`growth.registrations` and dropped every bit of it, which is why the dashboard
looked as though it had no time-series data at all.

So the flagship dual-line chart needs **zero API work and no schema change**. D1
widens the client projection; nothing else changes.

Two things the projection encodes deliberately:

1. **Absent values are `null`, never `0`.** "0 THB" and "no data" are different
   claims, and only one of them is safe to draw. Coercing would invent a day of
   zero revenue at the axis.
2. **`conversions` and the money series legitimately disagree.** Server-side,
   `saleAmount`/`payout` accrue only through `financiallyEligibleAmount()` —
   currency THB **and** a financially-included status — while `conversions` is a
   bare `$sum: 1` (`:1010`). A day with conversions > 0 and `saleAmount: 0` is
   CORRECT: non-THB or excluded-status activity. Any chart showing both must label
   the money series as THB-and-settled-only, or it reads as broken arithmetic and
   gets "fixed" into a wrong number.

## Phase D2: decided against the new dependency

The founder was offered `react-native-svg` (true dual-line, matches the brief) or
bars with no new dependency, and chose **bars**. `react-native-svg` is therefore
still NOT a dependency of `apps/admin-native`; do not add it incidentally.

The objection to two bar charts was never that bars are wrong — it is that each
chart normalises to its own maximum, so payout renders at the same visual length
as the GMV it is a fraction of, and the two look alike exactly when the margin
between them matters. Both are in THB, so the fix needs no library: **one shared
`scaleMax` across both charts**, plus the payout share stated numerically.

Measured on identical data: GMV 44-100%, payout 3-7%. A test asserts the shared
case AND asserts that the unshared case renders the two series identically, so the
reason the parameter exists is pinned rather than just its effect.

Two defects the browser caught that the tests could not have:

- A payout of `1240 * 0.07` rendered `86.80000000000001 THB` — float artefact
  presented as a settled figure. Now routed through the existing `formatAmount`.
- `102.20 THB` wrapped in the 64pt value column, so rows with decimals rendered
  taller than their neighbours. Widened to 104pt. 64 was fine while every caller
  passed small integers; the money series is the first that is not.

## Next, in value order

1. **Native dark-mode check** — see the caveat above. Lower urgency than it looks:
   the appearance picker gives operators a working manual override, so a device
   whose OS-change signal never fired is an inconvenience, not a trap.
2. **D3+** — the rest of the analytics backfill, each item its own slice. The
   cheapest remaining is the leakage ratio: `intent.clicks` and `conversionCount`
   both already exist and are never divided. Note the `statistics` bundle also
   carries a **Clicks** series that nothing renders yet.
3. **MAU** is the one to think hardest about before starting — PostHog gives a
   consented-events floor, not MAU, and a zero must read as "the pipe broke".
4. Phases E and G remain security-review gated; F stays not built, by decision.
