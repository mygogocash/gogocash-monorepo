# GoGoSpend Spendee-grade redesign — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn GoGoSpend from one long scrolling page into a segmented Overview / Records / Import section whose first screen is the month's numbers, with adding moved into a sheet raised by a FAB.

**Architecture:** `CustomerSpendScreen.tsx` (2,549 lines) is first extracted into `src/spend/` components with behaviour unchanged, then each new screen is built against that seam. The route stays `/spend`; `CustomerSectionTabs` switches segments in state. `/spend/all` and `/spend/import` stay real routes that preselect a segment.

**Tech Stack:** Expo Router, React Native + react-native-web, `react-native-svg`, Vitest (`vitest.config.ts` for logic, `vitest.render.config.ts` for RTL/happy-dom), NestJS + Mongoose on the API side.

**Spec:** `docs/superpowers/specs/2026-09-11-gogospend-spendee-redesign-design.md`

**Status:** Slice 1 (honest states) already landed as `1be840dd`. This plan covers slices 2–5.

## Global Constraints

- Money is **integer satang**. Never float. `formatBaht` / `formatSummaryBaht` are the only renderers.
- `occurred_on` is a **Bangkok calendar date** (`YYYY-MM-DD`). Use `bangkokToday()` / `bangkokMonth()`, never a raw `new Date()`.
- Transfers are excluded from every sum and from the pie. `groupSpendTxsByDay` already does this; new reducers must match.
- Every user-facing string goes through `tc(...)` and must survive `translateCopy(english, "th")` — Thai runs materially longer than the English it was measured against.
- **44pt minimum** for anything a finger touches (`CONTROL_HEIGHT = 44`, UI_DESIGN_SYSTEM §1). Documented exceptions only.
- No new npm dependency. Sheets are RN `Modal` + `useSafeAreaInsets` + `ScrollView`, matching `SpendNewCategorySheet`.
- Never reindent or prettier-`--write` `CustomerSpendScreen.tsx` wholesale — the spend screens are prettier-dirty on `main` and a reformat buries the real change. Review with `git diff -w`.
- Commands are run from `apps/app` unless stated.
- Do **not** retype the amount field's `lineHeight` / `paddingVertical: 0` (#2630). Move those lines verbatim.

**A note on this plan's code blocks.** Test code is given in full, because the tests are the contract and getting them wrong is how the `message` defect shipped. Implementation steps give exact files, anchors, signatures and behaviour rather than transcribing every line — the extraction in particular is a mechanical move of known blocks, and pasting 2,500 lines into a plan would make it less reviewable, not more.

---

## Task 1: Extract the spend screen into components

**Files:**
- Create: `apps/app/src/spend/SpendIntro.tsx`
- Create: `apps/app/src/spend/SpendAddPanel.tsx`
- Create: `apps/app/src/spend/SpendSummaryCard.tsx`
- Create: `apps/app/src/spend/spendStyles.ts`
- Modify: `apps/app/src/screens/CustomerSpendScreen.tsx`
- Test: the existing suites, unchanged

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `createSpendStyles(colors: ThemeColors)` moves to `spendStyles.ts` and is exported unchanged.
  - `SpendIntro({ onLeave, styles, tc })` — already this shape as a local function; moved verbatim.
  - `SpendAddPanel(props)` — every piece of add-panel state stays **owned by `CustomerSpendScreen`** and is passed down. This task moves markup, not state. Lifting state is what turns a mechanical move into a behaviour change.
  - `SpendSummaryCard(props)` — same rule.

- [ ] **Step 1: Capture the green baseline**

```bash
npx vitest run --config vitest.config.ts src/__tests__/spend-*.test.ts
npx vitest run --config vitest.render.config.ts
npx tsc --noEmit
```

Expected: 20 files / 264 tests PASS, 193 files / 1617 tests PASS, no type errors. Record the numbers; they are this task's only acceptance criterion.

- [ ] **Step 2: Move `createSpendStyles` to `spendStyles.ts`**

Cut the whole `function createSpendStyles(colors: ThemeColors) { ... }` body out of `CustomerSpendScreen.tsx` into `apps/app/src/spend/spendStyles.ts`, export it, and import it back. Move the module-level layout constants it reads (`INTRO_*`, `PANEL_*`, `CONTROL_HEIGHT`, `SEGMENT_TRACK_PADDING`, `EDIT_BUTTON_HEIGHT`, `SAVE_BUTTON_HEIGHT`, `AMOUNT_TYPE_LIFT`, `ENTRY_GROUP_*`) with it and re-export any the screen still uses. Change no values.

- [ ] **Step 3: Verify nothing moved but the file boundary**

```bash
npx tsc --noEmit
npx vitest run --config vitest.render.config.ts src/__tests__/spend-uiux-round.render.test.tsx
```

Expected: no type errors, 6 tests PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendScreen.tsx
git commit -m "refactor(spend): move the spend stylesheet into its own module"
```

- [ ] **Step 5: Move `SpendIntro` out**

It is already a standalone function taking `{ onLeave, styles, tc }`. Move it to `SpendIntro.tsx` with its `INTRO_*` constants and its comments intact, and import it.

- [ ] **Step 6: Run the intro's own tests**

```bash
npx vitest run --config vitest.config.ts src/__tests__/spend-intro.test.ts
npx vitest run --config vitest.render.config.ts src/__tests__/spend-uiux-round.render.test.tsx
```

Expected: PASS.

- [ ] **Step 7: Move the add panel's markup into `SpendAddPanel.tsx`**

Cut the JSX from the panel's opening `<View style={styles.panel}>` through its closing tag — including the Save button and the feedback line moved there in `1be840dd`. Every value it reads (`amount`, `category`, `entryDate`, `note`, `txType`, `busy`, `message`, `slipHint`, `ownCategories`, `starters`) and every callback (`onSave`, `onSwitchType`, `setAmount`, …) becomes a prop. Declare the prop type explicitly; do not spread the screen's state object.

- [ ] **Step 8: Move the summary card's markup into `SpendSummaryCard.tsx`**

Same rule, including the `monthUnreachable` branch from `1be840dd`.

- [ ] **Step 9: Verify the extraction changed nothing**

```bash
npx tsc --noEmit
npx vitest run --config vitest.config.ts src/__tests__/spend-*.test.ts
npx vitest run --config vitest.render.config.ts
```

Expected: identical to Step 1 — 264 and 1617 PASS. **Any diff in these numbers means this stopped being an extraction.**

- [ ] **Step 10: Commit**

```bash
git add apps/app/src/spend apps/app/src/screens/CustomerSpendScreen.tsx
git commit -m "refactor(spend): split the spend screen into intro, panel and summary card"
```

---

## Task 2: The segmented shell

**Files:**
- Create: `apps/app/src/spend/SpendSectionShell.tsx`
- Modify: `apps/app/src/screens/CustomerSpendScreen.tsx`
- Modify: `apps/app/app/spend/all.tsx`, `apps/app/app/spend/import.tsx`
- Modify: `apps/app/src/__tests__/spend-subpage-back.test.ts`
- Test: `apps/app/src/__tests__/spend-section-shell.render.test.tsx`

**Interfaces:**
- Consumes: `CustomerSectionTabs` from `@mobile/components/CustomerSectionTabs`.
- Produces:
  - `export type SpendSegment = "overview" | "records" | "import"`
  - `SpendSectionShell({ segment, onSegmentChange, children })`
  - `CustomerSpendScreen({ initialSegment }: { initialSegment?: SpendSegment })` — defaults to `"overview"`.

- [ ] **Step 1: Write the failing test**

```tsx
// apps/app/src/__tests__/spend-section-shell.render.test.tsx
import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Overview is home. The strip makes the three look like peers, but the back
 * contract stays a tree: back from Records returns to Overview, and only back
 * from Overview leaves GoGoSpend. A deep link into /spend/all lands on Records
 * and still has Overview above it, so nobody is dropped on Profile — which is
 * what spend-subpage-back has always existed to prevent.
 */
describe("GoGoSpend shell > Overview is home", () => {
  it("given a tap on Records > then the records screen shows", async () => {
    renderSpend();
    fireEvent.click(await screen.findByText("Records"));
    expect(await screen.findByText("View all")).toBeNull();
    expect(await screen.findByLabelText("Spend records")).toBeTruthy();
  });

  it("given Records is open > then back returns to Overview, not Profile", async () => {
    renderSpend();
    fireEvent.click(await screen.findByText("Records"));
    fireEvent.click(await screen.findByLabelText("Back: GoGoSpend"));
    expect(await screen.findByText("View all")).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
  });

  it("given a deep link to /spend/all > then Records opens with Overview above it", async () => {
    renderSpend("records");
    expect(await screen.findByLabelText("Spend records")).toBeTruthy();
    fireEvent.click(await screen.findByLabelText("Back: GoGoSpend"));
    expect(await screen.findByText("View all")).toBeTruthy();
  });
});
```

Copy the mock harness (expo-localization, expo-router, featureFlags, appChrome, useAuthGuardSession, spendResource, spendTelemetry, intro store) verbatim from `spend-honest-states.render.test.tsx`, and add a `renderSpend(initialSegment?)` helper that renders `CustomerSpendScreen` with that prop.

- [ ] **Step 2: Run it to confirm it fails**

```bash
npx vitest run --config vitest.render.config.ts src/__tests__/spend-section-shell.render.test.tsx
```

Expected: FAIL — no element with the text "Records".

- [ ] **Step 3: Build the shell**

`SpendSectionShell` renders `ProfileSubPageFrame` with `title="GoGoSpend"`, then `CustomerSectionTabs` with `items=[{id:"overview",label:tc("Overview")},{id:"records",label:tc("Records")},{id:"import",label:tc("More ways to add")}]`, then `children`. Pass the frame an `onBackPress` that resolves segment-first:

```tsx
const onBackPress = useCallback(() => {
  if (segment !== "overview") {
    onSegmentChange("overview");
    return;
  }
  if (router.canGoBack()) {
    router.back();
    return;
  }
  router.replace("/profile");
}, [onSegmentChange, router, segment]);
```

- [ ] **Step 4: Wire the screen**

`CustomerSpendScreen` takes `initialSegment`, holds `const [segment, setSegment] = useState(initialSegment ?? "overview")`, and renders the matching body inside the shell. `app/spend/all.tsx` renders `<CustomerSpendScreen initialSegment="records" />`; `app/spend/import.tsx` renders `initialSegment="import"`. Give the records body `accessibilityLabel="Spend records"`.

- [ ] **Step 5: Run the test**

```bash
npx vitest run --config vitest.render.config.ts src/__tests__/spend-section-shell.render.test.tsx
```

Expected: PASS.

- [ ] **Step 6: Rewrite the back-contract test**

`spend-subpage-back.test.ts` currently reads the two sub-page source files and asserts each passes `onBackPress` and uses `router.canGoBack()`. Those screens no longer own their back row — the shell does. Rewrite it to assert `SpendSectionShell.tsx` contains the segment-first branch and the `canGoBack` fallback, keeping its comment about never landing on Profile.

- [ ] **Step 7: Run everything**

```bash
npx tsc --noEmit
npx vitest run --config vitest.config.ts src/__tests__/spend-*.test.ts
npx vitest run --config vitest.render.config.ts
```

Expected: all PASS.

- [ ] **Step 8: Commit**

```bash
git add apps/app/src/spend/SpendSectionShell.tsx apps/app/src/screens/CustomerSpendScreen.tsx apps/app/app/spend apps/app/src/__tests__
git commit -m "feat(spend): segment GoGoSpend into Overview, Records and More ways to add"
```

---

## Task 3: `cashback_minor` and `missed_offer_count` on the summary

**Files:**
- Modify: `apps/api/src/spend/spend.service.ts:276-313` (the `summary` reducer)
- Modify: `apps/app/src/spend/spendResource.ts:7-22` (`SpendSummary`)
- Test: `apps/api/src/spend/spend-summary-cashback.spec.ts`

**Interfaces:**
- Produces: `SpendSummary` gains `cashback_minor: number` and `missed_offer_count: number`. Both are additive and optional on the client type (`?`) so an older API still renders.

- [ ] **Step 1: Write the failing API test**

```ts
// apps/api/src/spend/spend-summary-cashback.spec.ts
describe('spend summary > cashback and missed offers', () => {
  it('counts only autolog income as cashback', async () => {
    // rows: an autolog income of 38000, a manual income of 50000,
    // an expense of 123456
    const body = await service.summary(userId, '2026-09');
    expect(body.cashback_minor).toBe(38000);
    expect(body.income_minor).toBe(88000);
  });

  it('counts merchants with a live offer, and never states an amount', async () => {
    const body = await service.summary(userId, '2026-09');
    expect(body.missed_offer_count).toBe(2);
    expect(body).not.toHaveProperty('missed_cashback_minor');
  });
});
```

The second assertion is deliberate. `matchMissedCashback` returns `{ href, offer_name }` and carries no rate — a baht total cannot be computed and must not appear.

- [ ] **Step 2: Run it**

```bash
npm test -w gogocash-api -- --testPathPatterns=spend-summary-cashback
```

Expected: FAIL — `cashback_minor` undefined.

- [ ] **Step 3: Implement**

In the existing `for (const row of txs)` loop in `summary`, accumulate `cashback += row.amount_minor` when `row.type === 'income' && row.source === 'autolog'`. After the loop, call the existing `matchMissedCashback` with the month's merchants and set `missed_offer_count` to the number of rows whose merchant matched. Return both.

- [ ] **Step 4: Run it**

```bash
npm test -w gogocash-api -- --testPathPatterns=spend-summary-cashback
```

Expected: PASS.

- [ ] **Step 5: Add the route to the inventory guard**

No new endpoint is added, so the route inventory is unchanged — but re-run it, because it is the guard that caught the last additive change in CI rather than locally:

```bash
npm test -w gogocash-api -- --testPathPatterns=route
```

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/spend apps/app/src/spend/spendResource.ts
git commit -m "feat(spend): total autolog cashback and count live offers on the month summary"
```

---

## Task 4: Overview — month pill, delta, cashback card

**Files:**
- Create: `apps/app/src/spend/SpendOverview.tsx`
- Modify: `apps/app/src/spend/spendFrontPage.ts`
- Test: `apps/app/src/__tests__/spend-overview.test.ts`, `apps/app/src/__tests__/spend-overview.render.test.tsx`

**Interfaces:**
- Produces:
  - `export function spendCashFlowWeeks(rows: SpendTxRow[], month: string): Array<{ week_start: string; in_minor: number; out_minor: number }>`
  - `export function spendWalletNets(rows: SpendTxRow[]): Array<{ wallet: string; net_minor: number }>`

- [ ] **Step 1: Write the failing unit tests**

```ts
// apps/app/src/__tests__/spend-overview.test.ts
import { describe, expect, it } from "vitest";
import { spendCashFlowWeeks } from "@mobile/spend/spendFrontPage";

describe("spendCashFlowWeeks", () => {
  it("buckets a month into its ISO weeks, newest last", () => {
    const weeks = spendCashFlowWeeks(
      [
        { occurred_on: "2026-09-01", type: "expense", amount_minor: 10_000 },
        { occurred_on: "2026-09-02", type: "income", amount_minor: 40_000 },
        { occurred_on: "2026-09-09", type: "expense", amount_minor: 5_000 },
      ] as never,
      "2026-09",
    );
    expect(weeks[0]).toMatchObject({ out_minor: 10_000, in_minor: 40_000 });
    expect(weeks[1]).toMatchObject({ out_minor: 5_000, in_minor: 0 });
  });

  it("leaves transfers out of both sides, like the pie does", () => {
    const weeks = spendCashFlowWeeks(
      [{ occurred_on: "2026-09-01", type: "transfer", amount_minor: 90_000 }] as never,
      "2026-09",
    );
    expect(weeks.every((w) => w.in_minor === 0 && w.out_minor === 0)).toBe(true);
  });

  it("returns a bucket per week even when nothing happened in it", () => {
    const weeks = spendCashFlowWeeks([], "2026-09");
    expect(weeks.length).toBeGreaterThanOrEqual(4);
  });
});
```

- [ ] **Step 2: Run to confirm failure**

```bash
npx vitest run --config vitest.config.ts src/__tests__/spend-overview.test.ts
```

Expected: FAIL — `spendCashFlowWeeks is not a function`.

- [ ] **Step 3: Implement the reducers in `spendFrontPage.ts`**

Bucket by the Monday of each ISO week inside the month. Skip `type === "transfer"` entirely. Emit an entry for every week the month touches so the chart keeps a stable x-axis on an empty month.

- [ ] **Step 4: Run to confirm pass**

```bash
npx vitest run --config vitest.config.ts src/__tests__/spend-overview.test.ts
```

Expected: PASS.

- [ ] **Step 5: Write the failing render test**

```tsx
// apps/app/src/__tests__/spend-overview.render.test.tsx
describe("GoGoSpend Overview > the month's numbers lead", () => {
  it("shows the expense hero and the delta against last month", async () => {
    // this month 123456, last month 100000 -> +23%
    renderOverview();
    expect(await screen.findByText("฿1,234.56")).toBeTruthy();
    expect(await screen.findByText(/23%/)).toBeTruthy();
    expect(await screen.findByText("vs last month")).toBeTruthy();
  });

  it("states cashback earned as money and offers as a count, never as baht", async () => {
    renderOverview({ cashback_minor: 38_000, missed_offer_count: 2 });
    expect(await screen.findByText("฿380.00")).toBeTruthy();
    const offers = await screen.findByTestId("spend-missed-offers");
    expect(offers.textContent).toContain("2");
    expect(offers.textContent).not.toContain("฿");
  });

  it("says nothing about cashback when none was earned and no offer matched", async () => {
    renderOverview({ cashback_minor: 0, missed_offer_count: 0 });
    expect(screen.queryByTestId("spend-cashback-card")).toBeNull();
  });
});
```

The third case matters: an empty cashback card on every screen teaches members to ignore it.

- [ ] **Step 6: Run to confirm failure, then build `SpendOverview.tsx`**

Stack per the spec: month pill, hero + delta + donut, cashback card, cash-flow bars, accounts strip, View all. Reuse `spendDonutArcs` and `monthOverMonthPercent` unchanged. Render the delta only when `monthOverMonthPercent` returns non-null **and** `lastMonthFailed` is false.

- [ ] **Step 7: Run both suites**

```bash
npx vitest run --config vitest.config.ts src/__tests__/spend-overview.test.ts
npx vitest run --config vitest.render.config.ts src/__tests__/spend-overview.render.test.tsx
npx tsc --noEmit
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add apps/app/src/spend apps/app/src/__tests__
git commit -m "feat(spend): lead Overview with the month's spend and what it paid back"
```

---

## Task 5: The add sheet and the FAB

**Files:**
- Create: `apps/app/src/spend/SpendAddSheet.tsx`
- Modify: `apps/app/src/spend/SpendOverview.tsx` (the FAB)
- Modify: `apps/app/src/screens/CustomerSpendScreen.tsx`
- Delete: `apps/app/src/spend/SpendAddPanel.tsx` usage on Overview
- Test: `apps/app/src/__tests__/spend-add-sheet.render.test.tsx`, `apps/app/src/__tests__/spend-add-sheet-style.test.ts`

- [ ] **Step 1: Write the failing render tests**

```tsx
describe("GoGoSpend add sheet", () => {
  it("opens from the FAB and saves what was typed", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    await act(async () => {});
    fireEvent.click(await screen.findByText("Food"));
    fireEvent.click(await screen.findByText("Save"));
    await waitFor(() => expect(spendApi.addSpendTx).toHaveBeenCalledTimes(1));
    expect(spendApi.addSpendTx).toHaveBeenCalledWith(
      expect.objectContaining({ amount_minor: 24050, category: "Food" }),
    );
  });

  it("names a new category in place, never as a second modal over the sheet", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    fireEvent.click(await screen.findByText("+ New"));
    // one sheet on screen, showing the naming step
    expect(await screen.findByLabelText("Category name")).toBeTruthy();
    expect(screen.queryByLabelText("Amount in baht")).toBeNull();
  });

  it("offers Expense and Income only — transfer has no destination wallet yet", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    expect(await screen.findByText("Expense")).toBeTruthy();
    expect(await screen.findByText("Income")).toBeTruthy();
    expect(screen.queryByText("Transfer")).toBeNull();
  });
});
```

- [ ] **Step 2: Write the style assertion that no render test can make**

```ts
// apps/app/src/__tests__/spend-add-sheet-style.test.ts
import fs from "node:fs";

/*
 * #2630: at 36px with no explicit line box iOS clipped the field's own digits
 * — the placeholder nought rendered as a bare "u". happy-dom lays text out
 * with no font metrics, so only the simulator can see that clip and only a
 * source assertion can stop it being retyped away.
 */
it("keeps the amount field's line box and kills its default padding", () => {
  const source = fs.readFileSync("src/spend/SpendAddSheet.tsx", "utf8");
  expect(source).toMatch(/lineHeight: CONTROL_HEIGHT \+ AMOUNT_TYPE_LIFT/);
  expect(source).toMatch(/paddingVertical: 0/);
});
```

- [ ] **Step 3: Run both to confirm they fail**

```bash
npx vitest run --config vitest.render.config.ts src/__tests__/spend-add-sheet.render.test.tsx
npx vitest run --config vitest.config.ts src/__tests__/spend-add-sheet-style.test.ts
```

Expected: FAIL.

- [ ] **Step 4: Build the sheet**

RN `Modal` + `useSafeAreaInsets` + `ScrollView`. Move the panel's fields across in the spec's order; the amount field's two style lines are **moved, not retyped**. The category chip row becomes a 4-column grid of circular tiles from each category's existing emoji and hue. Add a wallet row defaulting to Cash and a labels row writing `tags[]`. The type segment is Expense / Income only. `+ New` swaps the sheet's own body rather than stacking a second `Modal`.

- [ ] **Step 5: Add the FAB to Overview**

`accessibilityLabel="Add a transaction"`, minimum 56pt, pinned bottom-right clear of the bottom nav's safe-area inset.

- [ ] **Step 6: Run everything**

```bash
npx tsc --noEmit
npx vitest run --config vitest.config.ts src/__tests__/spend-*.test.ts
npx vitest run --config vitest.render.config.ts
```

Expected: all PASS.

- [ ] **Step 7: Verify on the simulator**

The one check no test can make. Build and run per the `gogocash-ios-build` skill, then confirm by eye: the month's numbers are above the fold with no scrolling; the FAB raises the sheet; the amount's digits are not clipped at their top; the Thai locale does not wrap the month pill or the category tiles.

- [ ] **Step 8: Commit**

```bash
git add apps/app/src
git commit -m "feat(spend): add from a sheet so the month's numbers own the first screen"
```

---

## Self-Review

**Spec coverage.** Slice 2 → Task 1. Slice 3 → Task 2. Slice 4 → Tasks 3 and 4. Slice 5 → Task 5. Slice 1 landed as `1be840dd`. The spec's two open questions (the Accounts strip before balances exist; reaching an arbitrary month from Overview) are **not** resolved by this plan and are carried forward as-is — Task 4 ships the strip as a month-net row explicitly labelled as such, and the month pill keeps the existing dropdown reachable from Records.

**Type consistency.** `SpendSegment` is used identically in Task 2's shell and the two route files. `spendCashFlowWeeks` and `spendWalletNets` keep the names given in Task 4's Interfaces block. `cashback_minor` / `missed_offer_count` are spelled the same in Task 3's API test, the client type, and Task 4's render test.

**Known risk.** Task 1 is the one task with no new test of its own — by design, since a behaviour-preserving extraction is proved by the *existing* suite not moving. That makes Step 1's recorded baseline load-bearing: without those exact numbers there is nothing to compare Step 9 against.
