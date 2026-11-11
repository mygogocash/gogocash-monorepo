---
name: gogocash-admin-redesign-page
description: >
  Pre-flight checklist for building, fixing or reviewing an admin redesign v2
  page. Use when editing apps/admin/src/redesign/**, wiring a
  NEXT_PUBLIC_ADMIN_DESIGN_MIX piece (isAdminDesignMixOn), starting a Ready
  card for an admin page, answering a fresh-review round on one, or before
  asking for that review. Covers pinned tests, the query cache, races and late
  answers, real API shapes and "Waiting on the server", money cut and currency,
  Bangkok time, country-scoped Super Admins, focus and live regions, unknown
  outcomes, 403s and PR hygiene.
---

# Admin redesign v2 page: pre-flight

On 2 Nov 2026 the 19 redesign page PRs averaged 3.5 fresh-review rounds, and
every one failed round 1 on the same defect types (#5307). Work through this
list before the first review, and open every page PR as a Draft (last
section). Classic-admin pitfalls (mock mode, FormData headers, 24-hour time):
`gogocash-admin`. Copy, sizes and states: the
[redesign guide](../../../docs/design/admin-redesign/guide/README.md) and the
page's boards.

## Before you draw

- **Wire the piece; do not register it.** Every piece is already listed in
  `ADMIN_DESIGN_MIX_PIECES` (`apps/admin/src/config/adminDesignMix.ts`). The
  route switches with `if (isAdminDesignMixOn("<piece>")) return <Page />;`
  (see `app/(admin)/(others-pages)/membership/page.tsx`). The mix fails
  closed, so the classic page must stay untouched with the piece off.
- **A page at a new path** also needs its menu line in
  `redesign/frame/frameNav.ts`. If it replaces a classic menu line (Winners,
  Rank prizes), add it to `PIECE_ROUTED_PATHS`, keyed by the classic path. If
  it has no classic line (Quest tasks, #5128), give it its own line in
  `FRAME_SECTIONS` and add that path to `PIECE_GATED_PATHS`, which hides the
  line while the piece is off (widen the map's `"quest-tasks"` type). Several
  PRs edit these lists at once (#5189 conflicted with #5186), so merge
  `origin/main` before you push.
- **Only the panel goes in `DetailPanelDock`.** Never wrap the whole page in
  it: #5189 (round 5, High) did, and the page could not scroll in the real
  frame. See the note in `redesign/rank-prizes/RankPrizesPage.tsx`.
- **Read the server first.** For every column, frame and action, find the
  field in the API controller, DTO and service. Write down the `@Roles(...)`
  guard, whether the write is global or per country, and what comes back on
  403, 409 and a timeout. Most findings after round 1 were server facts the
  reviewer found before the author did.

## The checklist

Each item gives the rule, the PR that taught it, and the pattern to copy.
Short paths are under `apps/admin/src/`.

**1. Pin behaviour with tests.** Every guard has a test that goes red when it
breaks. Assert behaviour bound to inputs, not that text exists, and never use a
`waitFor` that cannot fail. The mutants that keep surviving: a save that skips
the re-read (no `invalidateQueries`); a filter change that keeps the page
number; "Clear filters" that keeps one filter; the double-submit guard removed
(two clicks, two POSTs); a refusal not shown in the dialog; a list error drawn
as the empty state; the editor's remount key removed; a role gate tested only
against `viewer`.
- **Why:** #5186 had 10 of 21 mutants survive 84 tests; #5204 dropped the
  editor key and 56 tests stayed green.
- **Pattern:** break each guard on purpose, one at a time, from a backup copy
  (not `git checkout`), run the page's tests, and restore. A mutant that does
  not compile proves nothing. List the kills in the rules-to-tests table
  (last section).

**2. Re-read on every visit.** `makeQueryClient()` sets `refetchOnMount: false`,
a 2-minute `staleTime` and a 30-minute `gcTime`. A query that feeds a write, a
count sentence, or state another page changes needs `refetchOnMount: "always"`
(plus `staleTime: 0` when a write is built from it). After a write, `await
queryClient.invalidateQueries({ queryKey })` before you say it worked. With
`keepPreviousData`, frames, Export and sentences check `isPlaceholderData`.
- **Why:** #5138 said "Quest not found" after Launch (stale list); #5249's
  tests on library defaults passed, and 4 of 43 failed under `makeQueryClient()`.
- **Pattern:** `refetchOnMount: "always"` as in
  `redesign/rank-prizes/RankPrizesPage.tsx`; the awaited re-read as in
  `redesign/conversions/ConversionListsPage.tsx`, which awaits it inside
  `mutationFn`, so `onSuccess` sets the notice only after the re-read. Await it
  in `mutationFn`, or first in `onSuccess`, never after the notice is set.
  Tests render inside a
  `QueryClientProvider` with `makeQueryClient()` from `@/lib/query/queryClient`
  (`renderPage` in `redesign/mycashback-users/MyCashbackUsersPage.test.tsx`).
  Never `new QueryClient(` in a redesign test. For error paths keep
  `makeQueryClient()` and only zero the delay:
  `client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retryDelay: 0 } })`
  (`redesign/campaigns/MemberEmails.test.tsx`). Never turn retries off in page
  code to make a test pass.

**3. One write at a time; answers land on their own row.** Lock writes across
the page and across remounts, turn controls and pickers off while one runs, and
reuse the same idempotency key (`mergeId`, request id) on a retry. A late
answer must never land on a row or panel opened since.
- **Why:** #5160 remounted mid-write and sent a second POST with a new
  `mergeId`; #5190's panel kept the old row after Read again.
- **Pattern:** a shared `mutationKey` with `useIsMutating({ mutationKey })`
  (`redesign/campaigns/useCampaignsData.ts`), not a `useState` flag a remount
  resets. Key editors by row (`key={row.id}`), pass `recordId` to
  `DetailPanel`, and read the panel's row from current query data by id. Test:
  a double click sends once; open A, save, open B, resolve A: B is unchanged.

**4. Real API shapes; grey only what the server lacks.** Fixtures copy what the
server sends: names, casing, nulls and missing keys. Grey a drawn part with
`<StateBlock variant="waiting">` ("Waiting on the server") only when the server
really lacks it, and file the server ticket. A number the server does not have
yet is `variant="notYet"`, never 0. Never fake a value, and never dash a field
the API already serves.
- **Why:** #5283 (High) crashed the whole page because the API sends plans with
  no `status`; #5249 (High) greyed "Open member" though `/withdraw/<id>`
  already resolves it; #5252 showed "—" in every Updated cell on the live API.
- **Pattern:** `redesign/ui/StateBlock.tsx`. Mappers tolerate missing optional
  keys; one test renders the page from a real-shape sample with them removed.

**5. Money: cut, never round; one currency at a time.** Cut to 2 decimals
(#3106). Print each amount with its own currency, never add across currencies
(R102), and print an amount whose currency is missing with no code, never as
THB, unless the server itself stores a blank as THB.
- **Why:** `formatMoney` in `apps/admin/src/redesign/format.ts` cuts to 2
  decimals toward zero. A missing currency argument still defaults to `"THB"`.
  `formatMoney(1234.567)` is `1,234.56 THB`, `formatMoney(49.995)` is
  `49.99 THB`, and `formatMoney(-1.239)` is `-1.23 THB`
  (`apps/admin/src/redesign/format.test.ts`). The same cut holds above 68
  million: `formatMoney(74835839.85)` is `74,835,839.85 THB`. The only half-up
  is inside `minorOfDecimal`: the 9th decimal digit, a millionth of a satang,
  rounds half-up before the cut to whole satang, so `0.7 + 0.1` prints
  `0.80 THB` and float noise does not drop a satang. That guard does not turn
  `1.239` into `1.24`. #5186's earlier formatter printed 1234.567 as
  `1,234.57`. #5276 (High) printed a USD receipt as "3.50 THB" and summed it
  with THB.
- **Pattern:** `formatMoney(amount, currency)` from
  `apps/admin/src/redesign/format.ts`, always with the record's own
  `currency` passed explicitly. Never call `formatMoney(amount)` with the
  currency left out: the `"THB"` default is how #5276 happened. Passing it
  explicitly is not enough on its own: `currency = "THB"` is a default
  parameter, so `formatMoney(amount, record.currency)` with an `undefined`
  `record.currency` still prints THB. An undefined currency must never fall
  through to the THB default. Narrow it first (`record.currency ?? ""`, or
  `money()`), and test the undefined case. When the currency can be blank,
  print no code (as `money()` below does) instead of letting it fall back to
  THB. `formatMoney(cutMoney2(amount), currency)`
  prints the same text; `cutMoney2` is from `@gogocash/contracts`. `money()` in
  `redesign/referral-payouts/referralPayoutsModel.ts` prints no code when the
  currency is blank. Totals: group by currency, then `sumMoneyLines(lines)` per
  group (`poolWords` in `redesign/rank-prizes/rankPrizesModel.ts`; its
  `prizeCurrency` reads a blank as THB only because the server stores a blank
  prize currency as THB). No `toFixed` on an uncut value, prefills included:
  `toFixed` rounds. Test 1234.567 and a mixed THB and USD list.

**6. Bangkok days, viewer timestamps, three zones.** The kit shows timestamps
in the viewer's own zone by design (`redesign/format.ts`). Only days, months,
windows, "today", "this month" and file-name dates use Bangkok, through the
Bangkok helpers, never `toLocale*`, `getDate()`, `getMonth()`,
`getFullYear()` or `toISOString().slice(0, 10)`.
- **Why:** dev Macs run in Bangkok, CI in UTC and reviewers in Los Angeles.
  #5186 (High) read "Quest 31/08/2026" under UTC and CI went red twice; #5284
  (High) put window dates in the viewer's zone.
- **Pattern:** `bangkokDayKey(date, { format: "DD/MM/YYYY" })`,
  `bangkokMidnight`, `nextBangkokMidnight` and `bangkokDayStartUtcMs` from
  `@gogocash/contracts`; `bangkokYearMonth` from `@/lib/scoreHistoryRange`.
  Shown timestamps use the kit (`formatDateTimeLine`, `DateTimeCell`), so test
  instants must read the same day in every zone (local noon). Then run all
  three zones; `set -e` stops on the first red run and exits non-zero:
  `(set -e; for tz in Asia/Bangkok UTC America/Los_Angeles; do TZ=$tz npm test -w gogocash-admin -- src/redesign/<page>; done)`

**7. Roles: a country Super Admin is not global.** A country-scoped Super Admin
never edits global settings such as THB tiers, fee set-up, scoring or product
access (founder decision, 2 Nov 2026). Hide each control the API refuses for a
role, and say why in one sentence.
- **Why:** #5273 gave a country-scoped Super Admin Add, Edit and Delete on the
  global THB tiers; #5186 showed Pay into wallet, which the API refuses.
- **Pattern:** `usePermissions()` gives `apiRole`, `canMutateGlobal`, `isHq`
  and `can`. A global write needs the role and the scope:
  `isSuperadminApiRole(apiRole) && canMutateGlobal`
  (`redesign/membership/MembershipPage.tsx`), or
  `meetsApiRoleFloor(apiRole, floor) && canMutateGlobal` (`@/lib/rbac`) for a
  lower API floor. `meetsApiRoleFloor` alone checks rank only, never the
  country scope: that is the #5273 bug. Test the matrix (viewer, support,
  approver, HQ Super Admin, country Super Admin) by mocking `usePermissions`
  with `apiRole`, `isHq` and `canMutateGlobal`, as
  `redesign/membership/MembershipPage.test.tsx` does.

**8. Focus, live regions, 36px.** After every outcome (success, refusal,
timeout, Escape) focus lands on something visible, never `<body>`. Outcome
notices are live regions. Boxed controls are 36px.
- **Why:** #5191 dropped focus to body after Apply, and its notice was not a
  live region; #5190 claimed 36px while its buttons were 24 and 28px.
- **Pattern:** `DetailPanel` and `ConfirmDialog` return focus to the opener.
  When the action removes the opener, focus a `tabIndex={-1}` heading or the
  notice (`headingRef` in `redesign/bulk-attach/BulkAttachPage.tsx`, `doneRef`
  in `redesign/referral-program/ReferralProgramPage.tsx`). `Notice
  tone="confirmation"` and `Toast` are `role="status"`. `Notice` takes no
  `role`, so a failure is `<p role="alert">` in the server's words, not a
  `Notice` (`ErrorLine` in `redesign/brands/parts.tsx`). Kit `Button` sizes
  are all `h-9`. Test
  `expect(document.activeElement).not.toBe(document.body)` after each outcome.

**9. Never claim what the server did not confirm.** Sentences come from the
response, not the intent. A refusal saved nothing. A timeout, network error or
5xx "may have saved": say so, keep writes off, and read again first. Counts say
what they count and in which scope.
- **Why:** #5191 told a timeout "Nothing was written" while the run went on;
  #5289 asked to close sign-ups without saying it also stops withdrawals.
- **Pattern:** `redesign/rank-prizes/rankPrizesModel.ts` ("may have been saved:
  no clear answer came back") and
  `redesign/referral-program/useReferralProgramData.ts`.

**10. Fix the siblings too.** Before pushing any fix, grep for every other site
with the same pattern (other rows, panels, paths, shared helpers, the API
guard), and fix them or list them in the PR body.
- **Why:** the biggest round driver. #5196 fixed the phone path; the email
  path failed the next round, then its fallback.
- **Pattern:** `git grep -n "<pattern>" -- apps/admin/src/redesign apps/api/src`,
  then a "Sibling sites" list in the PR body.

**11. A 403 shows the server's words, with no Try again.** Retrying cannot
change a refusal. Keep Try again for timeouts and 5xx. Never draw a 403 as
"Could not load" or as an empty list.
- **Why:** #5194 offered a non-Super Admin a Retry that cannot work; #5203 drew
  a 403 as "Could not load" plus Try again.
- **Pattern:** the kit's `isRefusal(error)` (`redesign/ui/refusal.ts`, the
  one 403 check; a page never keeps its own copy, not even an inline
  `status === 403`, and never names another helper `isRefusal` or
  `refusalWords`: `refusal.test.ts` fails on either) draws `<RefusalLine error={error} />` (`redesign/ui/RefusalLine.tsx`:
  the server's words in one grey announced line); anything else gets
  `<StateBlock variant="error">`. That variant always draws Try again, so it
  is the wrong part for a 403. When Try again can come back refused, put
  `useRefusalFocus(refused)`'s `ref` on the line and call its `retried` from
  Try again, so focus lands on the words (pages 46 and 47, Product access,
  #5363).

**12. Keep the PR current.** After every fix round, update the body's test
counts, size claims, screenshots (taken on the current head) and sibling list.
If the PR conflicts, merge `origin/main`. Check CI ran on the head before
asking for a review.
- **Why:** #5190's body said "65 tests" (85) and "36px" (24 and 28); #5189
  conflicted with main with no CI on its head, which cost a whole round (round
  4 of 6).
- **Pattern:** `gh pr view <n> --json mergeable,headRefOid` for the conflict.
  For CI, poll the check-run named `CI / CI gate` on the head SHA, as in
  `gogocash-ship-pr` section 4. Never trust `statusCheckRollup`: a new PR's
  rollup starts empty and reads as all green.

## Before you ask for review

- Run `npm run typecheck -w gogocash-admin`, `npm run lint:ci -w gogocash-admin`
  and the item 6 loop.
- **Rules-to-tests table.** Write it before the first push and put it in the
  body when you open the PR. Update it before every fix-round push. One row for every rule drawn on the page's boards or
  spec, with the test that pins it and whether a mutant was tried (item 1).
  A rule with no test is a gap: fix it or say so in the row.

  | Rule (board or spec) | Test that pins it | Mutant tried |
  | --- | --- | --- |
  | Clear filters resets every filter | `<file>`: `<test name>` | Yes, killed |
  | A 403 shows the server's words, no Try again | none yet | No |

  The reviewer then checks a list instead of finding untested rules one round
  at a time: #5284, #5189, #5275 and #5283 took 5 or 6 rounds that way.
- **Every redesign page PR opens as a Draft** and stays one until its fresh
  review passes and `CI / CI gate` is green. Mark it ready only right before
  the merge (`gh pr merge --match-head-commit`): cursor[bot] merges green PRs
  that are ready, and #5138 merged that way before its review failed.
