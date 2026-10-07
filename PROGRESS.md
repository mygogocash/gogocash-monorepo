# Admin design system — phase progress

> **2026-10-07:** Expo admin `apps/admin-native` is deleted. Next.js
> `apps/admin` is the only admin. The log below is historical (design-system
> work on the removed Expo app). Do not run the typecheck/test commands.

Execution state for the plan approved on 2026-08-11
(`~/.claude/plans/role-design-context-stateful-sloth.md`).

**Build/verify commands:** the `@gogocash/admin-native` workspace is gone.
Do not run typecheck/test against it. Next.js `apps/admin` remains.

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
| **B3** | **Shell and navigation** — `AppShell`, `NavSidebar` (+ icon rail), `TopUtilityBar` (search, currency, notifications, day/night), `Breadcrumb`, `SegmentedTabs`, `navSections()` derived from `SCREEN_REGISTRY` | — | — | — | `[ ] Pending` — unlocks the 5 `?tab=` destinations that are unreachable natively today |
| **B4** | **`DataTable`** — real columns, sticky header, sticky action column, `visibleAt` per breakpoint, `fromMoneyPathColumns()`, selection cleared on page/search change | — | — | — | `[ ] Pending` — there is no table in this app today; rows are stacked label/value cells |
| **B5** | **Form primitives + the section-save contract** — `Field`, `TextField`, `NumberField`, `SelectField`, `SwitchField`, `CheckboxField`, `TimeFieldHM`, `DateField`, `ImageUploadField`, `FormSection` + `SectionSaveBar`, `JumpNav` | — | — | — | `[ ] Pending` — **the largest single item in the whole plan**; see the note below |
| **B6** | **Async, empty, error and feedback states** — `Skeleton`, `QueryError`, `EmptyState`, `UnavailableState`, `ErrorBoundary`, `PermissionDenied`, `Toast` host, `InlineError`, in-tree sheet | — | — | — | `[ ] Pending` |
| **B7** | **Honest-metric plumbing and remaining charts** — `metricAvailability.ts` (`METRIC_SOURCES`), `Meter` (utilisation, NOT `BarChart`), `LineChart`, the `__DEV__` design gallery | — | — | — | `[ ] Pending` — `LineChart` needs the declined `react-native-svg`; `Meter` does not |
| C1 | Shared primitives — BarChart, MoneyPathListScreen, ConfirmWriteSheet, WebFallbackScreen | same | [#1677](https://github.com/mygogocash/gogocash-monorepo/pull/1677) | CLEAN 17/17 | `[x] Completed` |
| C2 | Read-only band — 14 files | same | [#1677](https://github.com/mygogocash/gogocash-monorepo/pull/1677) | CLEAN 17/17 | `[x] Completed` |
| C3 | Catalog band — 13 files | merged into `feat/admin-native-design-system` | [#1678](https://github.com/mygogocash/gogocash-monorepo/pull/1678) | n/a (feature-branch base) | `[x] Completed` — merged via #1677; verified locally: tsc clean, 572 tests, gate 25/25 |
| C4 | Money-path write screens — 5 files | merged, branch deleted | [#1679](https://github.com/mygogocash/gogocash-monorepo/pull/1679) | 11 SUCCESS / 9 skipped / 0 failed | `[x] Completed` — merged `6cf58997` on founder authorisation ("if ci pass merge it") |
| C5 | Flip `DARK_MODE_ENABLED` | `feat/admin-native-enable-dark-mode` (deleted) | [#1681](https://github.com/mygogocash/gogocash-monorepo/pull/1681) | 9 pass / 9 skipping / 0 failed | `[x] Completed` — merged `42721c20`; dark verified by measurement on `main` |
| C5b | Theme picker on Profile | `feat/admin-native-theme-picker` (deleted) | [#1683](https://github.com/mygogocash/gogocash-monorepo/pull/1683) | 9 pass / 9 skipping / 0 failed | `[x] Completed` — merged `67b11806`; full WAI-ARIA radio pattern, measured 44×109 |
| D1 | Widen the client projection to keep the `statistics` series | `feat/admin-native-statistics-projection` (deleted) | [#1684](https://github.com/mygogocash/gogocash-monorepo/pull/1684) | 9 pass / 9 skipping / 0 failed | `[x] Completed` — merged `7a260874`; zero API work, as predicted |
| D2 | Chart GMV and payout over time | `feat/admin-native-money-over-time` (deleted) | [#1685](https://github.com/mygogocash/gogocash-monorepo/pull/1685) | 9 pass / 9 skipping / 0 failed | `[x] Completed` — merged `a48da1e2`; **bars on a shared scale**, `react-native-svg` declined |
| D3+ | 70/30 split, fee cap, USD, merchant dimension, leakage, funnel, MAU | — | — | — | `[ ] Pending` — sliceable; cheapest first item is the leakage ratio |
| **X** | **Date display** — `src/format/dateFormat.ts`, ported from the web helper; 5 raw-ISO render sites fixed | `feat/admin-native-format-dates` (deleted) | [#1688](https://github.com/mygogocash/gogocash-monorepo/pull/1688) | 9 pass / 9 skipping / 0 failed | `[x] Completed` — merged `472277ec` |
| E | Region + settlement (schema) | — | — | — | `[ ] Pending` — security review |
| F | Money-path batch | — | — | — | **Not built, by decision** |
| G | Lending domain | — | — | — | `[ ] Pending` — new financial product |

## Read this before assuming the UI work is done

**Phase C themed the screens that already existed. It did not add the UX that is
missing.** The table above used to list B1 and B2 as the whole of Phase B, which
read as though Phase B were complete. It is not: B1 and B2 were the theme
plumbing, and the component library and shell were never started.

Measured on `main` at `ab08dcdb` — every one of these is **absent** from `src/`
and `app/`:

```
AppShell  NavSidebar  TopUtilityBar  BottomSheet  KpiReel  SegmentedTabs
Breadcrumb  DataTable  MasterDetail  Skeleton  QueryError  EmptyState
ErrorBoundary  Toast  InlineError  TextField  SelectField  SwitchField
CheckboxField  DateField  FormSection  SectionSaveBar  JumpNav  Meter
LineChart  metricAvailability  formatDate
```

27 of 27. That is not an oversight in the plan — B3 through B7 were always
sequenced after the screens were themed — but a status table that showed "B2
Completed" as the last B row invited the conclusion that the design system had
landed in full, when what landed was the foundation plus a restyle.

**B5 is the largest single item in the programme**, larger than D, E and G
combined. The web offer editor is ~4,900 lines across 8 independently-saved
sections against 214 lines native; the quest editor is ~4,400 against 324. The
section-save contract those depend on is ten steps, and step 7 is the one that
matters most: *a section Save must actually PATCH.* Locking the UI without
issuing a request is not a save. Each large editor is its own slice.

**The founder asked for full parity with the web admin.** Against that bar the
honest position is: the foundation and the restyle are done, the missing UX is
mostly still ahead.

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

Ordered by value per unit of effort, not by phase letter.

1. **B6 — states** — `Skeleton`, `QueryError`, `EmptyState`, `ErrorBoundary`,
   `Toast`. Every screen benefits, nothing depends on it, and it is the cheapest
   way to stop screens looking broken while they load or fail. Note the web admin's
   own versions carry defects to FIX rather than port: no focus trap, no focus
   restore, a scroll-lock that hard-resets to `"unset"` so nested modals clobber
   each other, and three visually distinct loading languages coexisting.
2. **D3+ leakage ratio** — `intent.clicks` and `conversionCount` both already
   exist and are never divided. The `statistics` bundle also carries a **Clicks**
   series nothing renders yet, so this is largely wiring.
3. **B3 — shell and navigation** — the single biggest jump in day-to-day
   usability, and it unlocks the 5 `?tab=` destinations that cannot be reached
   natively at all right now.
4. **B4 — `DataTable`** — needed before any list screen reads like the web admin.
5. **Native dark-mode check** — lower urgency than it looks: the appearance picker
   gives operators a working manual override, so a device whose OS-change signal
   never fires is an inconvenience, not a trap.
6. **B5 — forms** — the biggest item; take one editor at a time, largest last.
7. **MAU** — think hardest before starting. PostHog gives a consented-events
   floor, not MAU, and a zero must read as "the pipe broke", never "usage fell".
8. **E and G** — both security-review gated. G is a net-new financial product.
   **F stays not built, by decision.**

## admin-native is decoupled from production releases, not deleted

> **Superseded 2026-10-07:** the Expo app is now deleted. The API native-session
> surface described below still ships fail-closed in `gogocash-api`.

Founder decision (then): **decouple, keep the code.** Deleting the app was considered and
declined — the audit findings below explain why deletion would not have bought the
safety it appeared to.

**What changed**

- `ci.yml` — admin-native is removed from `ci-gate`'s `needs` AND from its
  `needs.*.result` inspection. Both halves, because
  `scripts/ci-workflows.test.mjs:454` asserts the two lists are exactly equal.
  **The job itself is deliberately kept**, so admin-native still typechecks and
  tests on its own PRs — it simply can no longer block a production promote.
- Deleted `Dockerfile.web.railway`, `nginx.conf.template` and
  `apps/admin-native/railway.json` — the hosted web-preview trio. That Dockerfile
  ran as root by necessity ("so nginx's envsubst entrypoint can write
  /etc/nginx/conf.d") and `trivy fs` scans the repo root for misconfig, so it was
  latent surface on a required release gate. Nothing referenced these files and no
  test asserted them.

**Still outstanding:** the `gogocash-admin-native-preview` Railway service. Removing
it was blocked by a permission gate and needs a human. It has **no domain attached**
in the linked environment, so it was not publicly reachable — the recurring cost is
real, the exposure was not.

**Why deleting the app would not have helped.** An adversarial audit found the
production-adjacent surface lives in `apps/api`, not here:
`AdminNativeWriteCapability` decorates `POST /point/admin-create-point` and the
cashback-resolve endpoint, plus `jwt-auth-admin.guard.ts` and the native session
service — roughly 10 source files that ship in the production API image. Native
sign-in against production is an env-only flip (`ADMIN_NATIVE_SESSION_ENABLED=true`
plus a valid generation); writes additionally need a source change, so they are not
env-reachable. It is fail-closed today: the committed approval list is empty and both
flags require the exact string `'true'`. **Deleting `apps/admin-native` would have
left every bit of that in place.** Retiring it is its own change, with a security
review.

Verified after the decoupling: `node scripts/ci-workflows.test.mjs` 60/60,
admin-native typecheck clean, 57 files / 642 tests.

## Backlog — parked with the founder, not forgotten

### 1. Dependabot #1680 — blocked on a Stripe payment-version decision

[#1680](https://github.com/mygogocash/gogocash-monorepo/pull/1680) (40 minor/patch
bumps) fails three checks. Two are mechanical; one is not.

**NOT mechanical — needs a decision.** `api · typecheck` fails with:

```
apps/api/src/catalog/providers/stripe-commerce-payment.provider.ts(119,42):
error TS2322: Type '"2026-06-24.dahlia"' is not assignable to type '"2026-07-29.dahlia"'.
```

Line 119 is `new Stripe(apiKey, { apiVersion: '2026-06-24.dahlia' })` — the API
version the payments provider actually talks to. The Stripe SDK bump pins its
types to a newer version, so satisfying the compiler moves production onto a
Stripe API version five weeks newer, which can change payload shapes and
behaviour. **Do not edit that string to make CI green.** It needs Stripe's
changelog between `2026-06-24` and `2026-07-29` read against this provider, and it
is a payments change, so it triggers security review under the mandate.

**Mechanical, safe to do once the above is decided:**

- `app · typecheck + tests` — `posthog-native-config.test.ts:45` pins `posthog-js`
  to `/^1\.407\.\d+$/` and the bump moved it to `1.410.6`. The pin is deliberate
  ("so `session_recording` config keys stay verifiable against a major") and also
  asserts no caret/tilde. 1.407 → 1.410 is the same major, so the intent survives;
  confirm `disable_session_recording` and `session_recording` still exist at
  1.410.6, then move the pin and the assertion together. Do not widen the regex to
  `1\.\d+` — that discards the guard.
- `repo-wide · knip` — a dependency-tree guard: `node_modules/next` wants
  `postcss@8.5.23` while the tree carries `8.5.24, 8.5.25`.

### 2. Dependabot #1661 — 6 major bumps, needs security review

[#1661](https://github.com/mygogocash/gogocash-monorepo/pull/1661) fails six
checks including **`trivy · filesystem`** — a vulnerability scan going red on a
dependency PR is the last thing to wave through. Six major-version boundaries in a
monorepo whose API moves money is not an auto-merge on green: a passing run says
the tests that exist still pass, not that a breaking API change is safe.

Both PRs' checks ran against base `21e0b267`, which predates #1681–#1689. Re-run
before diagnosing further; some failures may already be stale.

### 3. Scope proposal — split the admin by shape of job

Raised after building in `apps/admin-native` for a full session. Parked for a
founder decision, not started.

The native app earns its keep for phone-shaped work: approval queues, push
notifications ("withdrawal awaiting approval"), dashboards, keychain-bound
credentials. It is a poor trade for the heavy editors — the web offer editor is
~4,900 lines across 8 independently-saved sections, and nobody edits an offer on a
phone.

**Proposal:** keep native for the phone-shaped jobs and leave offers, quests and
policies on the web admin permanently. That deletes most of **B5**, the largest
remaining item in the programme.

Measured costs of the native path, for whoever weighs this:

- The web build can never hold a session, so every UI change is verified by
  temporarily mounting a component on a public route. A permanent tax.
- 20 of 55 routes still render `WebFallbackScreen`, so "one app for operators" is
  not true today — two admins are running.
- Charting libraries do not work; bar charts were hand-built and a line chart needs
  a native dependency that was declined.
- Hover-only affordances on the web admin are the ONLY in-product render of KPI
  formulas, mintability reasons and untruncated IDs. Each needs redesigning.

## Formatters: one home, eventually

`src/format/dateFormat.ts` (added by #1688) is a deliberate port of
`apps/admin/src/lib/dateFormat.ts`, not a reimplementation — money-path output is
reconciled against the web admin character by character, so a merely-close
formatter produces false positives that drown the real differences. **If the web
helper changes, change this with it.** Both test suites assert the same cases so
they fail on drift.

`formatMoney.ts` still sits under `src/money-path/` and is already imported from
`src/charts/`, so the app now has two formatter homes. Worth consolidating into
`src/format/`; deliberately not done as a side effect of a display fix, because it
would touch money-path tests.
