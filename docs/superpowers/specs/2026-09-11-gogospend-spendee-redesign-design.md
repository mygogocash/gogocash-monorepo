# GoGoSpend — Spendee-grade redesign, cashback in second position

| Field | Value |
| --- | --- |
| Status | Draft (design approved in chat 2026-09-11; not implemented) |
| Author | GoGoCash CTO (design) |
| Date | 2026-09-11 |
| Baseline | `main` @ `86be8be5` (`/Users/kunanonjarat/Developer/gogocash`) |
| Surface | Customer app (`apps/app`) + API (`gogocash-api`) |
| Money-path class | Read-only over the spend diary. No withdraw collection is touched. |
| Reference | Spendee iOS, five screens captured 2026-09-11 (add sheet, Accounts, Overview, Budgets, More) |
| Founder locks | Expenses stays the hero, cashback second. Overview is home; back returns there first. Transfer is out of this round. |

---

## Overview

GoGoSpend today is one long scrolling page at `/spend`: an always-open add panel that fills the
first screenful, then an import banner, then a summary card the member has to scroll to reach.
It works, and it is already ahead of its reference on data — categories carry emoji and colour,
slips are read by QR and OCR, approved cashback autologs itself into the diary.

It is behind on **shape**. The reference splits reading from writing: the page is for reading,
and adding is a sheet raised by a button. That one move is worth more than any other change on
this list, because it returns the whole first screen to the numbers the member opened the app
to see.

This spec covers five slices, in dependency order:

1. A prerequisite defect fix: GoGoSpend currently renders API failures as `฿0.00`.
2. A behaviour-preserving extraction of `CustomerSpendScreen.tsx` (2,549 lines) into components.
3. A segmented shell — Overview · Records · Import — inside the existing `/spend` route.
4. The redesigned Overview.
5. A new add sheet, raised by a FAB, replacing the always-open add panel.

**Success condition:** a member opens `/spend` and sees, without scrolling, what the month cost
and what it paid back. Adding a transaction is one tap on a button that is always on screen.
When the API fails, the screen says so instead of showing zeroes.

**Explicitly out of scope:** budgets, scheduled transactions, account balances and Total Wealth,
multi-currency, export, passcode. Each is its own sub-project. Transfer is out — see
[Transfer is not implementable today](#transfer-is-not-implementable-today).

---

## Background & Motivation

### What already exists (must reuse, not replace)

A large share of the reference's apparent capability is already in this repo, unexposed:

| Concept | Where it already lives |
| --- | --- |
| Wallets / Accounts | `spend_wallets` — name, kind `cash \| bank \| card`, currency. Every `SpendTx` carries `wallet_id`. `addTx` upserts by `wallet_name`. **Zero UI.** |
| Labels | `tags: string[]` on every `SpendTx`. **Zero UI** beyond the internal `compare` tag. |
| Category emoji + colour | Shipped in #2204. The chip row renders them today. |
| Previous-month comparison | `CustomerSpendScreen.refresh()` already fetches `fetchSpendSummary(previousMonth(...))`. The screen renders the string "No last month to compare" and otherwise discards it. |
| Donut geometry | `spendDonutArcs` builds correct `strokeDasharray` / `strokeDashoffset` arcs. The `118` viewBox clears radius 45 plus stroke 15. **No maths changes.** |
| Segmented tab strip | `CustomerSectionTabs` — Quest's shape, `accessibilityRole="tablist"`, reduced-motion aware. Used by Wallet, Referral, Missing Orders, Terms, Privacy. |
| Sheet pattern | RN `Modal` + `useSafeAreaInsets` + `ScrollView`, as in `SpendNewCategorySheet` and `CustomerLocaleRegionSheet`. **No bottom-sheet dependency in this repo.** |
| Slip capture | Three-source picker (photos → camera → files) from #2628, with an on-demand `expo-image-picker` load and a file-browser fallback for binaries built before the dependency landed. |
| Cashback mirror rows | `addTx` writes `source: 'autolog'` for approved cashback, income-only. |

### What the reference has that we do not

Budgets, account balances, scheduled transactions, multi-currency, export, passcode. All out of
scope here. **GoGoCompare is not a differentiator** — the `/compare` page was retired in #2592
on 2026-09-10 and legacy URLs soft-redirect home; only shop-detail Compare cards survive.

### The defect that makes this urgent

Observed on the iPhone 17 Pro Max simulator, 2026-09-11, against a local API:

```
POST /spend/txs        -> 428  Review and accept the current Terms to continue.
GET  /spend/summary    -> 428
GET  /spend/months     -> 428
GET  /spend/categories -> 428
GET  /spend/txs        -> 428
```

On screen: Save did nothing at all, and the summary card rendered `฿0.00`, "No last month to
compare" and "Nothing recorded yet". **A failed load was painted as an empty ledger.**

Two independent causes:

- **Feedback is rendered a screen away from the control that produces it.**
  `CustomerSpendScreen.tsx:1309` renders `{message ? <Text style={styles.message}>{message}</Text> : null}`
  *after* the entire summary card. The Save button that sets it is at line 858, inside the add
  panel at the top of the page. Both `"Saved."` and `"Could not save that. Try again."` land far
  below the fold. From the member's seat, Save does nothing.
- **A caught error leaves a null summary that renders as zero.**
  `CustomerSpendScreen.tsx:282` is a bare `catch {}`. `summary` stays `null`, and every
  `summary?.<field> ?? 0` downstream renders a confident `฿0`. The four secondary fetches each
  carry their own `.catch(() => [])`, so a failed month list becomes "no months" and a failed
  previous month becomes the claim "No last month to compare".

This is a money screen. A member with real records would be told they have none. The redesign
puts a larger, more confident hero figure and a cashback figure on the same `summary` object,
so shipping it over this bug makes the bug worse. **The fix is slice 1 and blocks everything else.**

---

## Design

### Slice 1 — honest states (prerequisite)

`refresh()` stops swallowing. `CustomerSpendScreen` gains a `loadState` of
`'loading' | 'ready' | 'failed'` alongside `summary`.

- The primary `fetchSpendSummary(selectedMonth)` rejecting sets `'failed'`. The card renders a
  retry block — "We could not load this month" plus a Try again button — and **renders no
  figures at all**. Absent beats wrong on a money screen.
- Each secondary fetch keeps its own catch, but a failure is recorded rather than flattened into
  an empty success. A failed previous month renders nothing where the delta would be; it must
  never render "No last month to compare", which is a claim about the member's data.
- The add panel stays usable while the reads are failing. That was the original intent of the
  bare catch and it is correct; what was wrong was rendering fabricated zeroes beside it.
- `message` moves inside the add sheet, directly under Save, and gains a severity style. Today
  success and failure both render in `colors.ink` and are indistinguishable even when visible.

`"Nothing recorded yet"` stays, but only for `loadState === 'ready'` with a genuinely empty month.

### Slice 2 — extraction (behaviour-preserving)

`CustomerSpendScreen.tsx` is 2,549 lines holding the intro, the add panel, the donut, the summary
card and every style in one `createSpendStyles`. Adding three segments, a sheet, an icon grid and
a bar chart to it puts it past 4,000. It is also the file in which the `message` placement defect
survived review, because the render tree is longer than anyone holds in their head.

```
src/spend/
  SpendSectionShell.tsx   frame + CustomerSectionTabs + segment state and back handling
  SpendOverview.tsx       month pill, hero, cashback card, donut, cash-flow bars, accounts strip
  SpendRecords.tsx        today's CustomerSpendAllScreen body
  SpendImport.tsx         today's CustomerSpendImportScreen body
  SpendAddSheet.tsx       the FAB sheet
  SpendIntro.tsx          moved verbatim from CustomerSpendScreen's local function
```

`CustomerSpendScreen` keeps the data layer — `refresh()`, the feature gates, the intro check —
and renders the shell.

This slice changes no behaviour. Its proof is the existing suite staying green: 20 files /
264 tests on `vitest.config.ts` and 6 tests on `vitest.render.config.ts`, both measured green at
baseline `86be8be5` before any change.

### Slice 3 — the segmented shell

One route, `/spend`. `CustomerSectionTabs` under the "GoGoSpend" title, above the scroll, with
three items: **Overview · Records · Import**. No new nav component, and the app's bottom nav is
untouched — the product rule is "Home, Wallet, Profile tabs never move. No 6th tab."

`/spend/all` and `/spend/import` remain real routes, each rendering `/spend` with that segment
pre-selected. Three things depend on them: the Profile menu links by path, the "Bring it in"
card links by path, and `/spend/all`'s sticky month/direction filters (#2526) ride on
`AccountPageShell`'s `stickyHeader`, which `SpendRecords` reuses unchanged.

**Overview is home.** The frame's back control and Android hardware back resolve segment-first:
if the current segment is not Overview, go to Overview; if it is, fall through to the existing
`router.canGoBack()` / `/spend` logic. A deep link straight into `/spend/all` therefore lands on
Records with back going to Overview. Nobody is dropped on Profile, which is what
`spend-subpage-back.test.ts` exists to prevent; that test is rewritten to pin the segment-first
contract rather than the old two-page one.

### Slice 4 — Overview

Top to bottom:

1. **Month pill** — the reference's `August 2026 | This month` pair, replacing the full-width
   dropdown. Source: `/spend/months`, which already returns per-month totals.
2. **Hero — Expenses.** `formatSummaryBaht(summary.expense_minor)`, with
   `↓ 12% vs last month` beneath it from the previous-month summary the screen already fetches.
   Green when spending fell, red when it rose, **absent** when there is no prior month — never a
   zero and never a claim. Then the donut, resized and with the legend restyled. Our legend keeps
   the per-category baht the reference's does not show.
3. **Cashback card, second position.** Two halves, each only as strong as its data:
   - **Earned** — `฿X back this month`, from `type === 'income' && source === 'autolog'`.
     Real money already in the ledger.
   - **Opportunities** — `N purchases this month were at brands that pay cashback`, counted from
     rows carrying `missed_cashback`, each linking to its `href`.
     **A count and a list, never a baht figure.** `matchMissedCashback` returns
     `{ href, offer_name }` (`spend.service.ts:519`) — it records that a live offer exists for a
     merchant, not what it would have paid. There is no rate and no amount, so no total can be
     stated without inventing one.
4. **Cash-flow bars** — money in vs out per ISO week, bucketed client-side from `/spend/txs`
   `occurred_on`. Transfers excluded, matching the pie's existing rule.
5. **Accounts strip** — each `spend_wallet` with name, kind glyph, and the month's net.
   Labelled as a month net, explicitly **not** a balance: balances are the Total Wealth
   sub-project, and a row that looks like a balance but is not would be a lie about money.
6. **View all** → Records segment.
7. **FAB**, bottom-right above the bottom nav, raising the add sheet.

**API additions.** `/spend/summary` gains `cashback_minor` and `missed_offer_count`. Both are
computed in the pass that already walks every row for the pie, so they cost nothing there, and
computing them server-side keeps the card correct when the tx list is paginated. Both are
additive, so no client breaks.

### Slice 5 — the add sheet

RN `Modal` + safe-area insets + `ScrollView`, matching `SpendNewCategorySheet`.

This reverses an explicit owner call of 2026-08-30, recorded in the source as *"Adding comes
first and stays open: no button to press before you can type."* The reversal was approved in
chat on 2026-09-11 on the evidence that the always-open panel pushes the summary card below the
fold — which is how the fabricated `฿0.00` went unseen.

Field order:

1. **Amount**, large, focused on open. **Carries `lineHeight` and `paddingVertical: 0` forward
   verbatim from #2630.** That fix is load-bearing on iOS — without it the field clips its own
   digits, the placeholder nought renders as a bare "u" — and happy-dom has no font metrics, so
   no render test can catch its regression. It must be moved, never retyped.
2. **Description** — today's optional note, promoted.
3. **Camera** — the #2628 three-source slip picker, inline on the description row.
4. **Category icon grid** — 4-column circular tiles from each category's existing emoji and hue,
   replacing the wrapping chip row, which does not scale past six.
5. **Wallet picker** — `spend_wallets`, defaulting to Cash, which is what `addTx` already upserts.
6. **Labels** — the `tags[]` array as add-able chips.
7. **Date** — existing `SpendDatePicker`, with the `CalendarDays` icon from #2630, not the emoji.
8. **Type segment** pinned at the foot: Expense / Income.

**Nested modals.** "+ New category" opens `SpendNewCategorySheet`, itself a `Modal`; raising it
from inside the add sheet stacks two RN Modals, which is fragile on iOS. The add sheet swaps its
own body to the naming step in place instead.

### Transfer is not implementable today

`SPEND_TX_TYPES` includes `transfer` and the pie already excludes transfers, which reads as
"just offer it in the UI". It is not:

- `addTx` takes a single `wallet_name` (`spend.service.ts:397`). A transfer has a source and a
  destination; there is nowhere to put the second.
- `categoryType` resolves anything that is not income to `'expense'` (`spend.service.ts:412`),
  so a transfer would be filed under an expense category.

Shipping the control against this half-API would write transfers with no destination, filed as
expenses. **Transfer is out of this round.** Enabling it later means `to_wallet_name` on
`AddSpendTxInput`, a paired-row or dedicated representation, category handling that does not
force `expense`, and a migration decision for imported transfer rows that already exist.

---

## Testing

The repo's contract applies: RED → GREEN → REFACTOR for changed behaviour, and every check
reported `PASS` / `FAIL` / `SKIPPED` with its exact command.

| Slice | What pins it |
| --- | --- |
| 1 — honest states | Render tests: a rejecting `fetchSpendSummary` renders the retry block and **no `฿` figure**; a rejecting previous-month fetch renders neither a delta nor "No last month to compare"; a rejecting `addSpendTx` renders its failure message **inside the sheet**. The last is the regression test for the defect, and it must assert containment in the sheet subtree, not merely that the string is in the document — document-order is exactly what was wrong. |
| 2 — extraction | The existing suite, unchanged, staying green. Baseline measured at `86be8be5`: `npx vitest run --config vitest.config.ts src/__tests__/spend-*.test.ts` → 20 files / 264 tests PASS; `npx vitest run --config vitest.render.config.ts src/__tests__/spend-uiux-round.render.test.tsx` → 6 tests PASS. |
| 3 — shell | Render test: each segment mounts its screen; back from Records lands on Overview; back from Overview leaves. `spend-subpage-back.test.ts` rewritten to the segment-first contract. |
| 4 — Overview | Unit tests on the pure functions: the delta (including the no-prior-month case, which returns absent rather than 0), the ISO-week bucketing, the `cashback_minor` / `missed_offer_count` reducers. API spec for the two new summary fields. |
| 5 — add sheet | Render tests for save-success and save-failure paths and the in-place category-naming step. **Plus a source-level style assertion that the amount field keeps its `lineHeight` and `paddingVertical: 0`** — the #2630 precedent, because happy-dom lays text out with no font metrics and only the simulator can see that clip. |

Known limits, stated rather than papered over:

- **No render test can see a glyph clip.** Anything about type fitting its line box is pinned as
  a style assertion and verified on the simulator by hand.
- **A green Vitest run is not E2E proof.** `knowledge/testing/` and the `gogocash-app-testing`
  skill both say so.
- Thai copy for every new string goes through `translateCopy(english, "th")` per `gogocash-i18n`.
  Thai strings run materially longer than the English they were measured against, and the icon
  grid and month pill are the two new places where that bites.

## Rollout

`EXPO_PUBLIC_ENABLE_SPEND` already gates the whole feature, and the admin product-access matrix
(`off / allowlist / everyone`) gates it per member. No second flag is needed. Slices land in
order; slice 1 is independently shippable and should ship on its own, ahead of any redesign work.

## Open questions

- Does the Accounts strip belong on Overview at all before balances exist, or does a month-net-only
  wallet row raise an expectation the Total Wealth sub-project then has to satisfy?
- The month pill shows two options; the dropdown it replaces could reach any month. Does a member
  with a year of imported history need a way back to an arbitrary month from Overview, or is that
  the Records segment's job?
