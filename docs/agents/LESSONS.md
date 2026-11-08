# Agent lessons (read-only archive)

> **Do not add entries here.** Since card #5818 (7 Nov 2026) each new lesson is
> its own file in [`docs/agents/lessons/<area>/`](lessons/README.md), named
> `<YYYY-MM-DD>-<slug>.md`, so parallel PRs never conflict. The entries below
> are kept as they were and stay valid; do not move or rewrite them.

Short, reusable pitfalls for agents working this monorepo. **Read the area
that matches your task before you edit**, here and in the matching folder
under `docs/agents/lessons/`. When you learn something durable in a PR, add
one file in that folder in the **same PR** (or write `none` in the PR
template).

Do not copy skill or knowledge bodies — link them. Keep each entry to three
bullets. Format is enforced by `npm run check:lessons` (warn-only; not a CI
gate). See [agent-lessons](../../knowledge/practice/agent-lessons.md).

Shape of the entries in this archive under each `##` area:

```md
### YYYY-MM-DD — short title
- Lesson: what to do (or not do)
- Why: what breaks if ignored
- Source: #NNNN (optional R-row / note)
```

Areas: `admin` · `api` · `app` · `money` · `CI` · `testing`

---

## admin

### 2026-11-07 — A member's name on member pages is in four places: mask each by its structure, never by its text
- Lesson: On `/withdraw/[id]` (the hub and every `?section=` page) the member's name, or their user ID, is in four places: the hub header, the frame breadcrumb (`useFramePageCrumbs` in `MemberRoute.tsx`), and on a section page the back link to the hub and the member chip "<name> · <username>" beside the title (both `DrillHeader` in `MemberDrill.tsx`). A section page has no hub header. Mask each one by the element that draws it (a landmark, the `h1`'s sibling holding an `aria-hidden` avatar, the link's target), never by what its text or initials look like, and find a member page by `/withdraw/<id>` anywhere in the path or by those structures, so a base path or a moved route still masks. Pin each place with a browser test that uses the real markup, including a member with no username, a Thai name, a digit or `_` username and an emoji.
- Why: Round 2 masked the breadcrumb and back link but left the chip to a rule that needed capital-letter initials. `memberInitials` returns "66" for a user ID, "น้" for a Thai LINE name, "9S", "_T" or "M0", so the chip stayed visible for exactly the members whose heading is not a Latin full name. The round 2 test for a member with no name left the chip out of its markup, so it could not see the gap (#5786 review rounds 2 and 3, M1).
- Source: #5705 (S7, review rounds 2 and 3 M1 on #5786)

### 2026-11-07 — An `h-11` button in a full-height flex column shrinks to its icon: give it `shrink-0`, pin the foot, scroll only the list, and keep the marked item in view
- Lesson: In a column that is `h-dvh` tall (the frame's rail), give every fixed-size child `shrink-0`, keep the column `h-full`, and wrap only the long list in `min-h-0 overflow-y-auto` inside a `w-full` box (a scroll box shrunk to its 44px buttons clips their focus rings). The foot (Settings, the day and night switch, Collapse) then stays in view at any height. Never let the whole column grow and scroll: its foot falls below the fold. But a list that scrolls hides its own end, and macOS shows no scrollbar until you scroll, so also: fade each cut end (`from-ggc-page`), scroll the marked item (pressed or `aria-current`) into view on mount, on change and on resize (set the list's `scrollTop`, never `scrollIntoView`, which also scrolls the page), set `scroll-padding` to the fade's height so focus stops clear of it, and hide the scrollbar (`no-scrollbar`) so a 17px Windows bar does not narrow the list. Check 1366x657, 1280x720 and 800x600 in a real browser, and force `::-webkit-scrollbar{width:17px}` once; happy-dom does no layout, so pin the structure in a test and drive the scroll logic with mocked rects.
- Why: A flex item's automatic minimum is its content (the 20px icon), not its `h-11`, so one more rail button made every rail button 40.9px at 720px and 35.5px at 650px (round 1 M3). The first fix scrolled the whole 761px column, which kept 44px but hid Collapse below about 720px and left 12px of the new switch showing at 1366x657 (round 2 M1). The second scrolled only the section list, which hid Quest and Store, the open page's own section, at 1366x657 and 800x600 with no cue at all, and a 17px scrollbar cut every ring by 3px (round 3 M1 and L1).
- Source: #5787 (card #5705, review round 1 M3, round 2 M1 and round 3 M1)

### 2026-11-07 — A retry's busy state counts a query held in error while it fetches, not only one back in pending
- Lesson: A "being read again" flag for Try again is `(isPending && isFetched) || (isError && isFetching)`. TanStack v5 puts a query with no data back to `pending` on a refetch, but keeps one that still holds data from an earlier read in `error` while it fetches. During that read, hide the failure line (it comes back as a new `role="alert"` node when the read fails again, so it is announced) and keep the button busy (`aria-disabled`, a guarded handler). Test both cache states: render once with the read answering, unmount, make it fail, render again on the same client, then press Try again on a held read.
- Why: The busy flag on #5798 used `isPending && isFetched` only. On the normal revisit path (`refetchOnMount: "always"`, a 30-minute cache) Try again looked idle for the whole retry, a second press sent a second request, and a retry that failed again kept the same alert node, so nothing was announced (review round 2, M1).
- Source: #5798 (review round 2, M1)

### 2026-11-07 — A 5xx says "nothing was saved" only when its code says the server refused before writing
- Lesson: Read a failed write with the error kit (`describeError` in `src/redesign/ui/errorCases.ts`). It says "Not done. Nothing was saved." only for a 5xx whose code is in `REFUSED_BEFORE_WRITE` (sent only before the first write: the admin proxy's `ADMIN_UPSTREAM_*`, Give rewards' `REWARD_BATCH_DISABLED`). Every other 5xx on a write, the API's own envelope included, may have saved: "It may have been saved.", check first, and keep the request key (`requestKey` / `settleRequestKey`). A 409 `IN_FLIGHT` (the same request still running) is read the same way, never as someone else's change.
- Why: The API's envelope is no proof: `policy-media-write.service.ts` answers 500 "Media write committed without an owner result" after its commit, and the error filter writes "Internal server error" for any unhandled throw, one after the commit included. The first cut of the kit drew "Nothing was saved" over that detail, and a 409 "already in progress" dropped the key, so the next Create would have made a second brand (#5720 review round 1, M1 and M2). Add a code to the set only when every path that sends it refuses before writing.
- Source: #5710 (E1, review round 1 M1 and M2 on #5720)

### 2026-11-07 — Decide whether a new live line takes focus after its update is on the page, then place it
- Lesson: When a status line (a wait) may either go into a `role="status"` region or take focus in its own slot, do not decide in render with `document.activeElement`. Render nothing for it on arrival unless focus is already on the body, decide in `useLayoutEffect` (focus on the body, or on a control that is now `:disabled`), and only then place it (`placed` in `ErrorLine.tsx`). Pin it with a `MutationObserver` on the region that must record no added nodes when the press sets `disabled={busy}` in the same update.
- Why: In render, the control the admin pressed is still enabled in the DOM: `disabled={busy}` lands in the same commit as the line. The round 1 fix decided in render, so the line went into the region and moved out in the layout pass, which a final-state assertion never sees (#5720 review round 2, L5).
- Source: #5710 (E1, review round 2 L5 on #5720)

### 2026-11-07 — A link built from window.location in a client component reads it through useSyncExternalStore
- Lesson: When a client component draws an href or text from `window.location`, read it with `useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot)`, never `typeof window === "undefined" ? a : b` in render. Test it by drawing with `renderToString` while `window` is stubbed to undefined, then `hydrateRoot`, and assert the attribute after hydration.
- Why: React does not patch mismatched attributes on hydration, so the server's bare `/signin` stayed on the link and the dev overlay reported the mismatch; a happy-dom render alone has a window and never shows it.
- Source: #5710 (E1, found on the local mock-mode screenshot run)

### 2026-11-07 — A part the page removes while focus is on its button drops focus to the body: move it after the commit
- Lesson: When a kit part closes itself through the page (a toast's Try again or Close message, a line cleared as its Try again runs, a wait that retried on its own), wrap it in `KeepFocus` (`src/redesign/ui/KeepFocus.tsx`). Its `getSnapshotBeforeUpdate` notes what held focus before React changes the page; after the commit, if that element is gone and focus is on the body, it moves focus to the same item's target, the next item's, the dialog around it, or the frame's `main` (`focusablePage`). Pin each button kind with `expect(document.activeElement).not.toBe(document.body)`, plus a replace from the page's own code.
- Why: The browser drops focus to the body when the focused element leaves the page; a press handler cannot fix it, since the page removes the part later, may replace it (a toast that moves region remounts), or may remove it from its own code. Every button in the error kit's toasts and the Toast card's Close message did this (#5720 review round 3, M1).
- Source: #5710 (E1, review round 3 M1 on #5720)

### 2026-11-07 — Merge main before you deliver a follow-up card: the files its checklist names may be newer than your branch
- Lesson: Before asking for review on a PR that delivers a follow-up card, merge `origin/main` and `git grep` every file, field and section the card's checklist names (here `s12-stacked-pages.md` and `HarnessRoute.stacked`). Pin the update with a test that reads that file by section, not only by folder name.
- Why: #5780 branched before #5762 brought the S12 page list and the harness `stacked` field, so it delivered #5767 without touching either. The merge was clean and CI green, and main's page list would have kept calling its ten pages unowned and dense.
- Source: #5780 (review round 1, M1)

### 2026-11-07 — Two PRs add one test helper: keep the merged side's API, then run its callers
- Lesson: When an add/add conflict hits a shared test helper (`redesign/testing/*.ts`), never resolve it by "keep my version, it is a superset" from reading. Merge `origin/main`, keep every export and every return shape main's version has, and run main's callers of it (`git grep` the import) before you push or write the note.
- Why: #5760's note said its `narrowViewport.ts` was a superset of #5758's, but its `stubViewportWidth` returned nothing while main's `MemberWalletPage.test.tsx` used the returned `resize`, so keeping it turned main's test red with a TypeError.
- Source: #5760 (review round 2, H1)

### 2026-11-07 — An auto-fit grid track wider than a phone card is clamped to 100%
- Lesson: Write a redesign grid's `repeat(auto-fit,minmax(<n>px,1fr))` as `minmax(min(<n>px,100%),1fr)` whenever n is wider than a bordered card's body on a 360px phone (276px); `apps/admin/src/redesign/ui/autoFitGridTracks.test.ts` fails an unclamped one. Check a phone layout by each card's right edge too, not only by its controls.
- Why: The invite funnel's 380px track sat in a 340px column at 390, so the frame's `overflow-clip` cut 24px off every card while the page never scrolled, and once the tables became cards their copy buttons sat on the left, inside the viewport.
- Source: #5707 (PR #5761 review round 1, M2)

### 2026-11-07 — Tab order in a mock-admin browser check: drop `next dev`'s portal first
- Lesson: Before asserting the first Tab stop in Playwright against `next dev`, remove `<nextjs-portal>` (the dev tools button) from the page; and give a `sr-only` skip link its `border` only under `focus:`.
- Why: The dev portal takes the first Tab stop (a built admin has none), so a skip-link check reads "nextjs-portal"; a plain `border` beats `sr-only`'s `border-width: 0` and makes the hidden link 2px, which the width harness counts as a visible control.
- Source: card #5705 (S6 frame accessibility)

### 2026-11-07 — A custom hook returns its ref apart from its state
- Lesson: Return a hook's ref under its own name next to the state (`{ scrollerRef, measure, sideways }`) and destructure it; never spread the state into the object that also holds `ref`.
- Why: `react-hooks/refs` (in `lint:ci`) then reads every property of that object as a ref read, so `sideways.cutEnd` in JSX fails with "Cannot access ref value during render" on all seven uses.
- Source: card #5705 (S9 DataTable scroll region)

### 2026-11-07 — Test a stacked card's parts by where they sit, not by their text
- Lesson: In a page test below 768px, read each card part through `stackedCard()` (`redesign/testing/stackedCard.ts`): the whole heading, `status()` in the head, `actions()` in the "Actions for" group and `fact()` on the face; `cardParts()` in the same file also gives the facts in order, More details and the heading level. Never `card.textContent`, `getByText` or `within(card).getByRole("button")` for a part the card names.
- Why: Under happy-dom a closed `<details>` hides nothing, and the kit draws every column the card does not name there with the same header, so a pill or a button moved under More details still matches text and `fireEvent.click`; 17 of 17 page-config mutants on PR #5758 and 30 of 34 on PR #5762 stayed green that way.
- Source: card #5707 (S12, PR #5758 and PR #5762 review round 1 M1)

### 2026-11-07 — happy-dom finds what a closed `<details>` holds: pin a stacked card's parts by place
- Lesson: In a page test, `getByRole` and `getByText` still find a button or a pill folded under a card's closed "More details", so `within(card).getByRole("button", …)` passes whether the action is on the card or folded. Pin each card's status, facts, folded parts and action with `expectCardParts` (`redesign/testing/stackedCards.ts`), and keep card names unique (`expectCards` fails on a repeat).
- Why: 21 of 23 card-part mutants (status pill or primary action folded, a fact swapped, `stacked` removed) survived the page tests of the first Brands and partners S12 PR.
- Source: #5760

### 2026-11-07 — A redesign page header shows its board's icon, else its menu line's
- Lesson: When a redesign page has no board of its own, give its PageHeader the icon of its menu line in `frameNav.ts`; when its board draws a header tile, use that board's icon. `iconSweep.guard.test.ts` reads every PageHeader and fails a mismatch.
- Why: 17 page headers picked their own icon (Products drew a shop front, Sponsors a trophy, Pop-up status a bell), so the menu and the page it opened showed two pictures for one meaning.
- Source: #5739

### 2026-11-07 — A source sweep must list what it cannot read, never skip it
- Lesson: When a parser sweep checks a rule across files, push every element it cannot resolve (a dynamic title, an unknown name) to a list and assert that list is empty or equals a named allowlist. Back a claim about a board ("the board draws X") with a test that reads the board file.
- Why: `iconSweep.guard.test.ts` skipped headers with dynamic titles, so 2 of the PR's 19 header fixes could be reverted with every test green, and a comment said a board drew `chart` when it drew a variant.
- Source: #5739 (PR #5744 review round 1)

### 2026-11-07 — Two page lists drift: derive the second one, and pin an e2e mock gap in CI
- Lesson: A test that walks every admin redesign page takes its URLs and mock gaps from `WIDTH_HARNESS_ROUTES` (`e2e/width-harness/routes.ts`), as the agent-contract sweep does (`redesign/testing/builtPages.ts`); a vitest pin checks each declared `mockGaps` read still answers 404 from `handleMockApiRequest`, and a gap excuses only that 404.
- Why: The sweep's own list and the harness's differed on 3 ids within a day, and the sweep's mock fixes left 4 harness gaps stale; the harness runs outside CI, so only its manual run would have failed, 32 times.
- Source: #5728 (card #5708, review round 2 M1, L1, L4)

### 2026-11-07 — A framed redesign page never scrolls sideways: check its controls too
- Lesson: A width check of an admin redesign page must also test that every visible control sits inside the viewport (one in a sideways scroller counts when the scroller does), as `apps/admin/e2e/width-harness/measure.ts` does, and measure only after animations end.
- Why: The frame's `main` is `overflow-clip`, so a block wider than the column is cut off while `scrollWidth - innerWidth` stays 0; and the DetailPanel slides in, so a panel measured mid-slide reads 300px off-screen at 1280.
- Source: card #5705 (S8)

### 2026-11-07 — A page-level e2e check must prove the page drew before it measures
- Lesson: Before a browser check measures a page on the mock admin, assert the HTTP status, that the browser stayed on that path, and the page's `h1`. Also fail on any `/api/mock/*` response of 400 or more that the route does not declare (`page.on("response")`), as `apps/admin/e2e/width-harness/width-harness.spec.ts` does.
- Why: The first width harness passed a 404 typo URL and seven pages that drew "Mock endpoint not found" where their data should be. Searching the page text for that message found 7 pages. The response listener found 11, because a read made by a side panel, or one whose error is never shown, does not print the message.
- Source: card #5705 (S8), review round 1 of PR #5741

### 2026-11-07 — A responsive mode swap keeps focus only on nodes that keep their slot
- Lesson: When a component draws two layouts from JS (cards below 768px, a table above), render one root with the same child slots in both branches (`{cards ? <ul/> : <Table/>}{cards && inside ? <Pager/> : null}{below ? <Pager/> : null}`) so a shared part such as the pager keeps its node, and record a focus spot (row, column, control index, or pager control) for every part that changes parent. Test each focusable part across the line in both directions, asserting the same element or the same named control, never only "not body".
- Why: Two early returns put the pager below at child 2 in one branch and child 1 in the other, so React remounted it and a focused Next dropped to `<body>` on a phone rotation; the focus tests covered only rows, and a cell with Approve and Reject restored to the first control.
- Source: card #5707 (S11 stacked cards, review round 2 M1 and L1)

### 2026-11-07 — Join conditional class names; never glue them onto a template literal
- Lesson: Build a class list with a condition as `[base, cond ? "a b" : null].filter(Boolean).join(" ")`, not `` `base py-3${cond ? "" : "a b"}` ``, and pin the element's class tokens as an exact set (`className.split(/\s+/)`), not with `toContain` on the string.
- Why: A missing leading space turned the kit DataTable's inside pager into `py-3border-ggc-line border-t`, so every Withdraw, Members and Subscription pager lost its padding and line colour at every width, while a `toContain("border-t")` test stayed green.
- Source: card #5707 (S11 stacked cards, review round 1 M1)

### 2026-11-07 — `vi.mock` does not reach concurrent `import()` calls from one module: mock a statically imported door
- Lesson: When code loads a module on demand (`await import("@/lib/mockApiCore")`) and several calls fire together, Vitest 4 hands every call after the first the unmocked file (it tracks the mock on one shared call stack per importer; its own source says it "will not work if user does Promise.all(import(), import())"). Route such loads through one small module that callers import statically (`answerMockApiInProcess` in `lib/inProcessMockApi.ts`), mock that module, and pin with a source scan that nothing else loads the target. A page-render sweep also records every mock answer and fails on a refusal or error, so a page is never judged on its error block.
- Why: The agent-contract sweep stubbed the session role on `mockApiCore`; page 17's three reads fired together, went out with no role, and the page was swept on "You don't have permission"; 10 other addresses were swept on mock 404s with no one noticing.
- Source: #5728 (card #5708, review round 1 M1)

### 2026-11-07 — A custom axios adapter must reject what `validateStatus` refuses
- Lesson: An adapter that answers in-process (the static review build's `firebaseStaticMockAdapter`) applies `config.validateStatus` and throws an `AxiosError` carrying the response, as axios's own `core/settle.js` does.
- Why: Axios leaves the status check to the adapter; the static adapter returned a mock 404 as data, so pages read `{ message }` as their rows and crashed (`rows.filter is not a function` on Store shops) instead of drawing their error state.
- Source: #5708 (S19, agent-contract sweep)

### 2026-11-07 — State remembered against a page must be dropped on a path change, not only hidden
- Lesson: For UI state tied to the page it was opened on (`{ key, on: pathname }` for a sheet or a rail pick), clear it during render when the path moves (`if (state && state.on !== pathname) setState(null)`; `set-state-in-effect` is an error in `lint:react-contract`), and pin it with open, change the path, change it back, expect closed.
- Why: Comparing `on === pathname` only hides it; Back and then Forward to that page brought the frame's Money sheet back uninvited and the Dialog pulled focus to its first link. A test that changes the path once passes on the bug.
- Source: card #5707 (Dock slice, review round 2 M1)

### 2026-11-07 — A link's onClick that closes a menu must skip Cmd, Ctrl, Shift, Alt and the middle button
- Lesson: Close a menu or sheet from a `Link` only on a plain main-button press (`isPlainClick` in `redesign/frame/plainClick.ts`, the same test Next's Link makes before it navigates).
- Why: A modified press opens a new tab and leaves this page as it is, so closing the sheet and moving focus to `main` left the admin on an unchanged page with the menu gone.
- Source: card #5707 (Dock slice, review round 2 L2)

### 2026-11-07 — A fixed phone dock covers every sticky-bottom bar unless they read its height
- Lesson: Anything fixed to the window's bottom in the redesign frame publishes its height as a CSS variable (`--admin-dock-height`) on the frame and on `<html>`, and every `sticky bottom-*` bar, `fixed bottom-*` toast and viewport-tall panel adds it (`bottom-[calc(var(--admin-dock-height,0px)+1rem)]`). Keep the variable while the dock hides for the keyboard. Pin the class strings with a source guard over both `sticky` and `fixed` (`frame/dockClearance.guard.test.ts`), since happy-dom computes no layout.
- Why: `sticky bottom-4` is measured from the viewport, not the page column, so a frame-level bottom padding does not move it; UnsavedBar, Create brand's bar and the Sign-in options bar would sit under a 64px dock with Save hidden. A toast portalled to the body sits outside the frame and cannot read a variable set only on the frame (review L1), and dropping the frame's bottom space while typing shrinks the page under the caret (review L4).
- Source: card #5707 (Dock slice, review round 1 L1, L4)

### 2026-11-07 — Lift `inert` in a layout effect's cleanup when a passive cleanup returns focus
- Lesson: When a part makes the page around it inert and another effect's cleanup hands focus back to a control in that page, lift the inert in a `useLayoutEffect` cleanup: React runs layout cleanups in the commit, before any passive cleanup, so the control is live when `focus()` runs. Take hold in a passive effect called after the effect that records the opener, so the opener is read before its subtree goes inert. happy-dom 21 refuses `focus()` inside `[inert]`, so a test that checks focus lands on the row after close goes red when the order is wrong.
- Why: The phone sheet (#5707 S10) makes the list inert while the DetailPanel's passive cleanup focuses the row that opened it; with both in passive cleanups the row stayed inert at focus time and focus fell to the body (mutant M2).
- Source: card #5707 (S10)

### 2026-11-07 — Render an inert-walk fixture as a fragment so the test container plays the app's root
- Lesson: A test that checks what a walk "up to the body's child" makes inert must render its fixture as a fragment, so RTL's container (itself a body child) stands where the app's root stands. A fixture with its own root `div` adds a level, and a walk that stops one level early still passes. Likewise, a capture-phase listener that must run before React's handler needs a test where the handler renders inside the click (`flushSync`), because `fireEvent` runs every listener before React renders, so a bubble-phase listener also passes there.
- Why: Review round 1 of the phone sheet (#5777) had a walk mutant (dock, rail and Skip link left live in the real frame) and a bubble-phase mutant (no opener after a Safari tap in a real browser) both survive the sheet tests.
- Source: card #5707 (S10, review round 1 M1)

### 2026-11-07 — Test a shared hold count in every closing order, layout and resize cycle
- Lesson: A kit part that several instances share through a count (here, sheets holding the list `inert`) needs a test for each way the count can go wrong, not one happy path: the first holder closing first, two instances in two containers, a resize that lets go and takes hold again before one closes, and focus already inside when it takes hold. And when a page turns "two panels open at once" into "one at a time", keep what the closed panel held (draft and answer) until it opens again, or the change throws typed work away.
- Why: Round 2 of #5777 found four guards in the sheet's hold that no test reached; one of them moved focus out of a field being typed in on every panel when a window narrowed past 768px. The same round found Admin users' Change countries wiping a typed invite.
- Source: card #5707 (S10, review round 2 M1, L4)

### 2026-11-07 — A refusal of a resent key settles the earlier send only if it answers after the key lookup
- Lesson: When a keyed write is sent again after a send that got no answer, free the key and its "sent with no answer" mark only on a refusal the server answers after it looked the key up (here a 404, a 409 or a coded 403). Keep both on any refusal that can answer before the lookup (the switch, the role, the body, its size), and say the first send may still have gone through, inside the `role="alert"` box that takes focus (a sibling `Notice` has no role and is never read out). A coded "it went through, result withheld" answer is drawn like the success page, with the members' cached reads dropped.
- Why: After #5694 the merge page read the switch-off 403 on Try again as "nothing moved" and dropped the mark, though the first send may have merged; and the coded replay 403 left the pre-merge "After the merge" box, Merge accounts and stale wallet reads on screen.
- Source: #4336 (review L1 and L2 on #5694; round 1 L2 on #5717)

### 2026-11-07 — Dark residue is too bright, not too dim: pin a line between 3:1 and its own word
- Lesson: Test a redesign colour fix in dark with `src/redesign/testing/themeColours.ts` (`drawnColour` reads the class list and tokens.json; `dark:` wins in dark), and for a border assert both `>= 3` on its ground and `<` the contrast of the text it frames.
- Why: A light pastel such as `border-[#F3C2AE]` reads 10:1 on a dark card, so a plain `>= 3` test passes on the bug; only the upper bound fails it. happy-dom loads no CSS, so `getComputedStyle` cannot see either.
- Source: card #5705 (S2)

### 2026-11-07 — Clear `apps/admin/.next` between before and after browser passes
- Lesson: When you swap source files to main and back for before/after screenshots, stop `next dev`, delete `apps/admin/.next` and start again before each pass; then check a class used in one swapped file only.
- Why: Turbopack's dev cache kept a stale Tailwind candidate set after the swap, so `bg-[#FFF8F5]` (used only in `MemberStat.tsx`) had no rule and the before shot drew a transparent card that main does not draw.
- Source: card #5705 (S2)

### 2026-11-07 — A `design-ok:` or `dark-ok:` comment covers the five lines below it, by accident too
- Lesson: Put a suppression comment on or directly above the line it covers, never after it; when you add lines above a raw-hex constant, run `npm run lint:ci` before pushing.
- Why: `PANEL_TEXTAREA`'s `#757575` passed only because the `#F3C2AE` comment above `PANEL_RETURNED` sat within five lines; one added comment line pushed it out and `lint:design-set` failed.
- Source: card #5705 (S2)

### 2026-11-07 — A gate must not accept the comment another gate demands on every hit
- Lesson: When a new lint rule takes a reason comment, accept only its own marker (`dark-ok:` for `check-dark-pairs`), never one that another gate already requires on the same code (`design-ok:`, which the token ratchet asks for on every new raw hex), and make the reason name the value it excuses. Prove it by replaying the gate on the code as it was before the bug was fixed (`git archive <sha>^ <dir>`), reason comments included.
- Why: The first redesign raw-colour rule took `design-ok:`, so it passed 18 of the 22 raw colours it was built to catch, the 1.7:1 Member hub tile included; its planted fixture had dropped the comment the real tile carried, so the test stayed green.
- Source: card #5705 (PR #5753 review round 1, M1)

### 2026-11-07 — A reason comment speaks only in its own words: read it from the marker to the end of its comment
- Lesson: When a gate asks a reason comment to name the value it excuses, read the value only from that comment (after the marker, to the end of the block or `//` run, stopping at any other `*-ok:` marker), never from every comment between the marker and the code, and compare whole values (`#fff` written out is `#ffffff`, not a prefix of `#fff8e1`). Pin it with a fixture that adds a new value under an existing reason with its own `design-ok:` comment naming it.
- Why: Round 1's dark gate joined every comment from a `dark-ok:` line down to the class, so a new swatch's `design-ok: #EAF0FB` comment, written under the existing `MemberTimeline` reason, excused the 1.7:1 tile; and a substring match let a reason for `#FFF8E1` excuse `text-[#fff]`.
- Source: card #5705 (PR #5753 review round 2, M1 and L1)

### 2026-11-07 — Clearing and setting the same error in one press is no change: flush the clear
- Lesson: When a check run at the press (not a server answer) can find the same problem twice, `setError(null)` then `setError(words)` in one handler batch into no change, so the alert stays the same node and is not read out again. Draw the clear first with `flushSync(() => setError(null))` from `react-dom`, then set the words, and pin it with "the second alert is a new node".
- Why: Page 50's question kept "Pick a send time after now." as one node on a second Confirm; the clear-on-start fix of #5683 only works when the words come back in a later render (a server answer).
- Source: #5265 (#5683 review L4)

### 2026-11-07 — A rate budget in front of a queue charges at send time, and counts the waiting calls
- Lesson: When a client-side call budget sits in front of a concurrency queue, charge each call when it gets its slot and goes out, and count the calls still waiting against the same budget, so a backed-up queue cannot release several minutes of calls at once. Pin it with a fake-timer test that backs the queue up and asserts the most sends in any window, not with a test that only fires calls one by one.
- Why: The WebMCP budget charged at enqueue, so a parallel burst sent 60 `search_users` calls to `/user` inside one minute, which is the whole route limit the operator's page shares.
- Source: #5706 (#5731 review r1 M1)

### 2026-11-07 — After a write with no clear answer, keep writes off until the list answers, and re-open what landed
- Lesson: Gate every write control on `busy || loading` (the list read again), not `busy` alone, so a second press cannot repeat a write that may have landed. When the list read again holds exactly what the press sent (same content and send time) in a newer version, re-open it as a confirmed save does and say what the list shows; only edits typed or another record opened since the press stay on screen.
- Why: The classic composer turned Save back on while it re-read the list after an unclear save (a second press created a duplicate draft), and a save that had landed raised "a newer version was saved" beside "may have been saved".
- Source: #5265 (#5683 review L1, L2)

### 2026-11-07 — A utility with its own reduced-motion rule keeps its token out of Tailwind's namespaces
- Lesson: When a custom `@utility` (such as `duration-ggc-*` or `ease-ggc-*`) carries a nested `@media (prefers-reduced-motion: reduce)` block, name its token outside Tailwind's theme namespaces (`--duration-ggc-*`, `--easing-ggc-*`, not `--transition-duration-*` or `--ease-*`), and pin the compiled CSS: one base rule per class, one reduced rule after it.
- Why: A token under `--ease-*` makes Tailwind generate a second `ease-ggc-*` rule with no reduced-motion block, which can land after the kit's media rule and win, so the page keeps moving for an admin who asked it not to (the M3 mutant in #5709).
- Source: #5709

### 2026-11-07 — A reduced-motion duration does not stop movement; the property list does
- Lesson: Under `prefers-reduced-motion`, a duration or curve utility can only shorten or straighten motion. Movement stops only when the transition-property list drops transform (`transition-ggc`'s reduced rule) or the element has `motion-reduce:transition-none`. Say so in the docs, and probe the compiled CSS with Tailwind's own `transition-transform` beside the kit's duration before you claim "every utility" handles it.
- Why: The Motion card said every kit utility swaps movement for a fade, but `transition-transform duration-ggc-medium` still slid for 120 ms in Chromium, and two switch thumbs already moved that way.
- Source: #5709 (#5716 review round 1, L1)

### 2026-11-07 — Re-read the card's comments before each fix push: a founder decision rewrites the guide
- Lesson: Before every push on a card's PR, list the card's comments posted since the PR opened. When one answers a "Founder decision" the card left open, update every persisted place that states the old default (the guide card, both tokens.json copies, the guide README, the PR body) in that push, and pin it with a small doc test.
- Why: The founder chose an expressive feel and the `motion` library 12 minutes before the round 1 push, but the Motion card still said "subtle and fast" and told M2 to build panels and dialogs in CSS, so the next slice would have undone the decision.
- Source: #5709 (#5716 review round 2, M1)

### 2026-11-06 — A failed re-read with cached data says so; key focus on what is drawn, not on the data object
- Lesson: When a query has cached data and its re-read fails (`isError` with `data` still set), draw a line that says the numbers could not be refreshed and when the server counted them (`asOf`), with Try again; on a 403 drop the cached data and show the refusal. Give a count query that must match a list read again on a tab switch `staleTime: 0`, not only `refetchOnMount: "always"` (a key change is not a mount). Run "focus after Try again" effects on a boolean of what is drawn (`counts !== undefined && stale === null`), never on `[data.counts]`.
- Why: The Brands list kept the cached counts with no sign a re-read had failed or been refused, and served cached counts on a TH → SG → TH round trip while the list was read again. The query client shares equal data (`structuralSharing`), so a refetch that returns the same counts keeps the same object and an effect keyed on it never runs: focus fell to `<body>`.
- Source: #5689 (card #3971, review round 1 M1, L1)

### 2026-11-06 — A copy scan finds the comparison, not one way of writing the function
- Lesson: When a test pins that no page keeps its own copy of a shared check, parse the source (`@typescript-eslint/parser`, as `scripts/redesign-guards.mjs` does) and look for the comparison itself in any shape (declaration, arrow, method, inline branch, switch, list), then pin each shape with a source that must be found and one that must not.
- Why: The first 403 scan matched only `function x(...): boolean {`, so an inline `status === 403 ? ... : ...` in Product access and a mark-paid line in Withdraw stayed copies while the pin was green.
- Source: #5363 (L2 on #5655)

### 2026-11-06 — A status worked out from "now" takes its clock from the read, not the mount
- Lesson: When a page derives Scheduled, Running or Ended from dates in a read, compare them with that read's `dataUpdatedAt` (TanStack sets it when the answer lands, a save's `setQueryData` included), never a `useState(() => Date.now())` taken when the page mounted.
- Why: The mount's clock never moves, so a re-read hours later still drew a started bonus period as "Scheduled"; `Date.now()` in render is impure and the lint refuses it.
- Source: #5281 (follow-up L4 from the #5657 review)

### 2026-11-06 — A line that may not take focus goes into a status region already on the page
- Lesson: When a status line can appear without taking focus, keep its `role="status"` region on the page from mount (screen-reader-only while empty, never `display:none` or `hidden`), put the line inside with no role and no `aria-live` (`<Notice live={false}>`, never `aria-live="off"`), and key it by answer so the same words twice are read twice. A line that takes focus goes outside the region (decide focus when the answer lands), so it is read once. A decision made before the commit cannot list everything that update removes, so check it again after the commit in a `useLayoutEffect`: when focus is on `<body>` or on a control that is now `:disabled`, move the line from the region into its focus slot and focus it. Chromium moves focus off a control that turns off only at its next rendering update, so check `:disabled` too, not only `<body>`. Count focus "in the panel" by the page's own panel (a marked box), never any `[role="dialog"]`, which takes in the frame's modal menu drawer. Keep refusals as alerts outside it. Pin it with `line.closest("[role],[aria-live]")` being the region, and with a `MutationObserver` on the region that proves a line that takes focus never passed through it.
- Why: Page 47's green answer line and its "panel closed" line were a `role="status"` drawn with their words; when focus stayed where the admin moved it, a screen reader could read nothing. The first fix put `aria-live="off"` on the line, and in Chromium any `aria-live`, "off" included, makes the line a live region of its own, which fires no event at all: the line was silent in Chrome and Edge. Listing what the update removes then missed one element per round: the rows a read drops (round 2), then the whole table and pager when the read empties the tab (round 3).
- Source: #5226 (follow-up to #5642; review round 1 H1, L2; round 2 M1; round 3 M1, L1, L3)

### 2026-11-06 — Destructure a ref a hook hands back before passing it to JSX
- Lesson: When a hook returns a ref in an object (`useRefusalFocus` in `redesign/ui/RefusalLine.tsx`), destructure it (`const { ref: refusalRef } = useRefusalFocus(refused)`) and pass `ref={refusalRef}`; never `ref={result.ref}`.
- Why: `lint:react-contract` (`react-hooks/refs`) reads `result.ref` in render as a ref access and fails `lint:ci`, though typecheck and every test pass.
- Source: #5363

### 2026-11-06 — A switched-off option locks only ticking it, never unticking it
- Lesson: When the API has a channel or option switched off, lock only a new tick: a record saved with it ticked, or a box ticked before the switch went off, must be able to untick it and tick it back for the rest of the opening (set a flag on the untick made while it is off; clear it on the next opening), and the hint says so. Never turn a box off as it is pressed, or focus falls to the page body.
- Why: Page 50's Edit panel locked a ticked In-app box while In-app was off, so an In-app campaign could be neither sent (the API refuses it) nor changed to push only there; the first fix locked the box once unticked, and Chrome dropped focus to `<body>`. The next fix still locked a box ticked in the panel before the switch went off, and the classic composer locked every unticked box.
- Source: #5265 (follow-up to #5643; #5656 review L1)

### 2026-11-06 — Clear a write's error when the retry starts
- Lesson: Set a panel's error state to null when a write starts, not only on an edit, so a retry that fails with the same words mounts a new alert and the focus effect keyed on the words runs again. Pin it by checking that the second alert is a new node and has focus.
- Why: Page 50's New campaign panel kept its error between presses: a second edge page or the same refusal left the alert node and its text unchanged, so a screen reader read nothing and focus stayed on the button.
- Source: #5265 (#5656 review L2)

### 2026-11-06 — A refused pick never falls through to the decision that pays
- Lesson: When the server turns the admin's chosen card off (a refusal, then a fresh preview), choose nothing and make the admin pick again; never fall through to another card, and start the reason empty whenever the chosen decision changes.
- Why: Page 17's "else Keep, else Release" moved a refused Keep onto Release with the Keep's reason still typed, so one tick and one press would have released the conversion with that reason in Platform activity.
- Source: #5218 (follow-up, review round 1 M1)

### 2026-11-06 — A 200 is an answer only when its body says what happened
- Lesson: For a keyed write the admin may retry (preview, then decide), read the outcome from the status the API always sends (`operation_status`: `completed` or `refused`) and treat any other 200 (no status, an empty body, an unknown word) like a 5xx: keep the request and its key, say it may have been saved, and do not re-read the list.
- Why: Page 17 read a 200 with no status as "Not done" and dropped the key, so the retry after a proxy's empty 200 went out with a new key on a decision that may already have been saved.
- Source: #5218 (follow-up, review round 2 Low 1)

### 2026-11-06 — A write's answer must reach the page showing now, not the mount that sent it
- Lesson: `useMutation` option callbacks still run after the page unmounts, but they call the props and state setters of the mount that sent the write. When the answer must reach the page, hand it to a store kept per query client that the showing page registers with, and keep its line for the next visit while no page shows (`tellAnswer` and `useAnswers` in `redesign/invite-claims/claimHolds.ts`).
- Why: Page 47 moved a decision's reaction out of `mutate()` so a closed panel still heard it, yet an answer that landed after the admin left the page, or after it mounted again, went to the old mount's setters and its words were lost.
- Source: #5226 (follow-up to #5390)

### 2026-11-05 — Read a funnel step by its name, never by its place in the list
- Lesson: When a screen takes one count out of an API list that can grow (funnel steps, statuses), find the row by the name the API pins (`signup_completed`, `link_opened`), never `steps[0]` or `steps[steps.length - 1]`, and keep the mock's list as long as the API's.
- Why: #2761 added three steps after the account, so the classic Invite funnel's "Friends gained" silently counted first approved purchases in production; the classic mock still ended at `signup_completed`, so it looked right locally.
- Source: #5362 (the API made the same fix in `referral-funnel.ts` JOINED_STEP)

### 2026-11-05 — A row on the admin roster is not a row you may manage
- Lesson: Gate admin-user row controls on the API's manage rule (`assertActorCanManageAdmin`), not on the row being listed: outside head office only a country-scoped admin whose countries all sit in the viewer's set, and never Change countries for a country team or on your own row.
- Why: GET /admin shows a non-HQ viewer head-office admins and partly overlapping ones too, so "it is in my list" drew role selects and menus the API then refuses with 403.
- Source: #5159 (slice B, L3)

### 2026-11-05 — A disabled control's reason goes in `aria-describedby`, and names the state it is in
- Lesson: When a button or switch is disabled for a reason, point `aria-describedby` at a `sr-only` span holding that reason (the `SectionActions` pattern) and keep `title` for the pointer; render the span only while it is disabled. Pick the reason from the control's actual state, with a fallback, so a locked control never says nothing or the wrong thing.
- Why: A `title` is not reliably read and a disabled control cannot take focus to show it. The program page's Live switch said why only in its title, and told a program answered No to "Answer Partner allows cashback" first.
- Source: #5526 (same gap as #5512 for Edit)

### 2026-11-04 — One query key, one reader, one shape
- Lesson: Before adding a `useQuery`, `git grep` its key; if another screen already reads it, reuse that hook (`useSystemFeePercent()`, the brands list hook) instead of a second `queryFn` that stores a different shape.
- Why: The Commission page kept a bare number where the hook keeps `ResponseFee[]`, so each screen read the other's entry as no fee and worked rates at the 30% fallback; #5477 broke the same way on the brands list.
- Source: #5538, #5477

### 2026-11-04 — A read view never prints the Fee Structure fallback as the fee
- Lesson: `useSystemFeePercent()` returns the 30% fallback while Fee Structure loads, so any view that prints the fee or works a rate back through it branches on `isPending` (wait) and then `isFallback` (say it is a fallback), not just the draft.
- Why: The program page read view showed "Auto · 30%" and a stored 2.94 as 4.2% until the real 5% landed, and kept 30% as if configured after a failed read.
- Source: #5527 (follow-up to #5512)

### 2026-11-01 — Edit forms send only the fields that changed
- Lesson: An admin edit or toggle must PATCH only the keys the operator changed, one change at a time (rename → `{ name }`; switch off → `{ disabled }`; name vs password as separate saves).
- Why: A full-form resave rewrites unrelated fields from a stale form (UTC windows, currency, password) and can switch records back on.
- Source: #5171, #5172

### 2026-11-01 — A typed value must survive a slower server answer
- Lesson: Do not overwrite an input the operator already typed when a slower GET lands; only fill empty fields from the server, and keep a just-saved value over a stale answer.
- Why: A cold or slow profile GET snapped the name box back to the stored value and Save sent the old name.
- Source: #5172

### 2026-11-01 — Sign-in link params never render free text
- Lesson: Reset/invite `email` (and similar query text) may render or send only when it is a plain address; anything else shows the broken-link page before submit.
- Why: A crafted link printed an arbitrary sentence on the real admin sign-in domain (phishing lever; React escapes markup but not the words).
- Source: #5144 (for #5109)

### 2026-10-31 — Fee coupon writes follow the list Thailand rule
- Lesson: Creating, editing, and switching off fee coupons must honour the same Thailand list/filter rule as the list view.
- Why: A region admin without TH could still mutate a coupon it could no longer list, and see Used counts that belong elsewhere.
- Source: #4829 (R106), #4818

### 2026-07-26 — Admin without API URL is mock-only
- Lesson: Set `NEXT_PUBLIC_API_URL` before trusting admin behaviour; mock ids and commission shapes are not production.
- Why: In-memory `/api/mock` never reaches Mongo or the customer app, and plain-string commissions hide Involve parsing bugs.
- Source: #938; see [mock-mode](../../knowledge/admin/mock-mode.md)

## api

### 2026-11-07 — A WebMCP read with no admin page shares one contract cut-down with the mock, and pins scope on the real service
- Lesson: For an agent-only read built on an existing service answer, put the cut-down in a pure `@gogocash/contracts` function that both the API route and the admin mock call, and keep the tool's own redactor an allowlist at every level. In the HTTP spec, run the REAL service over model fakes (not a stubbed service) so a country admin's and a region lead's scope, and "403 before anything is read", are proven on the route.
- Why: A stubbed service proves only that `access` was passed along; the scope clamp lives inside the service (`insightsCountrySet`), and a mutant that passes `HQ_ACCESS` survives a stub. A hand-copied mock shape drifts from the route the agent reads.
- Source: #5708 (S18 slice 1, mutants M8 and M14)

### 2026-11-07 — An agent's call budget lives in the API's shared rate-limit store, before the route's own limit
- Lesson: A budget for a browser agent (or any client that can open several tabs) belongs in the API's rate-limit layer, keyed on the admin and the route, in the same store `RateLimitGuard` uses (Mongo across replicas), and runs after the sign-in and role guards but before the route's `RateLimitGuard`. Pin it with concurrent requests from several "tabs" and with two app instances sharing one store.
- Why: The in-page WebMCP budget lived in one page load of one tab, so three tabs sent 60 calls to `/user` in a minute; and a refusal placed after the route limit would still spend the page's share of it.
- Source: #5706 (L1 of #5731)

### 2026-11-07 — Keep a code or link valid when its email may have been delivered
- Lesson: After a failed send, give up the emailed code or token only when `emailMayHaveBeenDelivered(error)` is false; otherwise keep it, answer `emailUnconfirmedError(...)`, and pin it with `emailServiceWithFakeResend('accepts-then-times-out')` from `src/email/testing/fake-resend.ts`.
- Why: A send cut off at its time limit (or a 5xx, or a 200 without an id) is often delivered, and deleting the code left the member or admin holding one that no longer worked.
- Source: #5722 (slice 1.3b, #5747 review L3)

### 2026-11-07 — Derive a provider idempotency key from the ledger key and the payload, and retry on the SDK's error result
- Lesson: When a ledger `idempotency_key` backs a provider's `Idempotency-Key` (Resend), send a hash of that key together with the whole request (a random seed when there is no ledger row), not the key itself; and decide retries from the SDK's error result, since the Resend SDK never throws on a network failure: it returns `error: { statusCode: null, name: 'application_error' }`.
- Why: Day-keyed occurrence ids (`ops-daily-report:<day>`) repeat in every environment on the same Resend team, and Resend answers a reused key with another payload with 409 `invalid_idempotent_request`, which drops the second email; a raw key can also hold an address or pass Resend's 256-character limit.
- Source: #5722 (slice 1.3)

### 2026-11-07 — Retries around a provider call that a request waits on need a per-attempt timeout and an overall deadline
- Lesson: When you add retries around a provider call that a request awaits (Resend from the sign-in alert, the OTP request, the withdrawal request), pass an `AbortSignal` per attempt, race the call against the same timer so a client that ignores the signal cannot hold it, and skip a retry when the time left after its wait is too short; pin it with a fake `send` that never resolves under fake timers.
- Why: Without them, a Resend 503 that took 2 s held one send for 7.2 s, and a hung connection would end only at undici's 300-second header timeout on each attempt, about 15 minutes for three.
- Source: #5722 (slice 1.3, review round 1)

### 2026-11-07 — Send a member notification's time as an ISO instant; the copy catalog formats it
- Lesson: Put times in `NotificationEventVars` (`dueAt`, `occurredAt`) as one ISO-8601 instant and let each locale in `notification-copy.catalog.ts` show it on the Bangkok clock; never write a time text or a "UTC" label in the sender. Build member date and time text from `BANGKOK_UTC_OFFSET_MS` and written-out month names, not `toLocaleString` with a time pattern or `timeZoneName`: ICU output differs between Node releases. Pass an OTP email the flow's own lifetime from the constant that sets the stored expiry.
- Why: Senders wrote "2026-11-06 23:30 UTC" in every language, so a Bangkok or Vietnam member read a 06:30 sign-in on the 7th as the night of the 6th; one fixed "5 minutes" told members their 10-minute codes had died. The first fix used `toLocaleString`: Node 26.13 (ICU 79) printed "06:30 น. GMT+7" in Thai, while Node 26.5.1 (CI and the API image) printed "06:30 GMT+7", so CI went red and the proofs showed text production would not send.
- Source: #5722 slice 1.1

### 2026-11-07 — A new index on a schema that builds its own indexes goes in the consumer's ready fence
- Lesson: When a new reader needs an index on a collection whose schema has autoIndex on (`notificationdeliveries`, `opsalertdeliveries`), do not add `.index()` to that schema; export the key and options, build them with `collection.createIndex` in the new reader's once-per-process fence, answer 503 until it succeeds, and pin the plan with `explain` in a `*.mongo.spec.ts`.
- Why: A schema `.index()` there is built by every deploy of every module that registers the model, which is what the repo rule "a deploy never builds an index" forbids; the fence builds it only when the feature is switched on.
- Source: #5724 (slice 3.1, Resend webhook)

### 2026-11-07 — A per-row catch on a list also needs one catch per shared read and one log line per call
- Lesson: When a list makes a per-row field fail soft, find every other optional read that call makes (a single batched read such as the usernames counts too) and catch it the same way. Once a read to the same dependency has failed, start no new read of it in that call: rows already read keep their answer, later rows get the null, and the call logs one line with the first row's id and how many rows it emptied.
- Why: #5696 caught the shop reads per row, but the one username read still failed page 17's whole list, and with the `deeplinks` or `offers` read down each of up to 500 rows retried its own shop and logged its own warning.
- Source: #5185 (#5696 review L1, L4)

### 2026-11-06 — Read the helper before copying "the same rule as X"
- Lesson: When a ticket or a founder answer says a write follows another route's rule, read that route's scope calls before copying them, and build what the answer describes; the fee coupon writes call `assertCanMutateGlobal` and `assertInScope(['TH'])`, so they refuse a Thailand team, while "a Thailand-scoped Super Admin manages the THB tiers" needs `assertCanMutateThbList` alone.
- Why: Copying the coupon calls for the tiers and plans would have refused the very Thailand team the founder's answer allowed, and every spec written from the coupon code would have pinned that refusal.
- Source: #5287 (founder answer, 6 Nov 2026)

### 2026-11-06 — An optional read added to each row of a list fails that row's field, not the list
- Lesson: When a list or preview gains a per-row read only some callers ask for (an `include_review` fact), catch its failure where the row awaits it, send that row's field as null, log the row's id (not the member), and keep every other row and the list's totals. If the field's null already means something else ("the row names no member"), tell the two apart with a field the row already sends, and change the page's words in the same PR. A memoized read that rejects is shared by every row with its key, so each of those rows gets the null and the read is not retried within the call.
- Why: #5370 added the click-proof shop reads with no catch, so one failed `deeplinks` or `offers` read failed page 17's whole Held list and the preview that Release and Keep need; and a plain null would have printed "No member on the row" beside a member the panel showed.
- Source: #5185 (follow-up to #5370's review)

### 2026-11-06 — A typed amount the app shows before sending is read the app's way, or refused
- Lesson: When the app shows the member a figure from the text they typed (a "Check before sending" sheet, a receipt), the server accepts only the shapes that the app's own reading maps to the same number, refuses every other shape, and a spec walks every short string to check each saved value against a copy of the app's expression. Builds already on phones keep their reading until they update, so the server is the side that must match.
- Why: Round 2 of #5660 found the server reading "1.250" as 1250, "12,50" as 12.5 and "฿1,250" as 1250, while the phone's sheet and receipt (`Number(amount.replace(/,/g, "")) || 0`) showed 1.25, 1,250.00 and 0.00: the member approved one figure and the claim stored another.
- Source: #5497 (PR #5660 review round 2)

### 2026-11-06 — Read a client's date and amount by the format the app sends, never `new Date(raw)`
- Lesson: Parse a typed or picked value by the exact format the client sends (the app's date field sends DD-MM-YYYY, the amount as typed), check the calendar day, name the field in each refusal, and pin a test with that exact string.
- Why: `new Date('30-10-2026')` is Invalid Date and `new Date('01-10-2026')` is 10 January, so every missing-order claim was refused for weeks with one message that named no field.
- Source: #5497

### 2026-11-06 — Cap a typed field's length before any pattern reads it, and allowlist the text around a number
- Lesson: Give every free-text field a `@MaxLength` in the DTO and the same cap in the reader before any regex runs (a note too), never use an unanchored `[^x]+$` alternation with `/g`, never strip a currency mark and store the number as your own currency ("$25", "150.000 ₫"), and refuse a third decimal instead of cutting it.
- Why: Round 1 of #5660 found the amount's edge regex quadratic on a 1 MiB multipart field (5 s at 100 KB), "$25" and "150.000 ₫" saved as THB, and "1234.567" stored uncut.
- Source: #5497 (PR #5660 review round 1)

### 2026-11-06 — A keyed write that replays a stored answer is a read: scope it and log it
- Lesson: When a repeat of an idempotency key answers the stored result before any refusal (names, a reason, file names), check the stored record's members against the caller's markets and write a personal-data read row before answering; keep a still-running repeat on its 503, and take the admin's scope with no default (`requireAdminGeoAccess`), never `HQ_ACCESS`.
- Why: The member merge replayed a finished `mergeId` to any Super Admin who sent the pair, outside their markets and unlogged, and its `access ?? HQ_ACCESS` would have let a caller that forgot the scope pass the head-office-only MyCashback rule.
- Source: #4336 (#5601 privacy review, follow-ups 21, 22 and 35)

### 2026-11-06 — A refusal the admin must read as "nothing was sent" carries a contract code, 503s included
- Lesson: When an admin page reads an uncoded 5xx as "may have landed" (page 50's `isWriteRefused`), give every definite refusal on that route a contract code that the error filter passes, kill-switch 503s included (`CAMPAIGN_SENDING_DISABLED`, `CAMPAIGN_INDEXES_NOT_READY`), thrown before any write, with words that say nothing happened; keep the uncoded 5xx for the outcomes nobody knows.
- Why: The campaign send's switch and index 503s wrote nothing but reached page 50 uncoded, so an admin was told the campaign "may have started sending" when nothing was sent.
- Source: #5265 (follow-up to #5413)

### 2026-11-06 — An audit row's "before" comes from the write, inside the transaction
- Lesson: When a save records "from → to" for a setting two admins can change at once, write it with `findOneAndUpdate(..., { session, returnDocument: 'before' })` in the transaction and build the row from that document, not from a read made before the transaction; prove it with a real-Mongo spec that holds one save's write until the other commits.
- Why: The referral payouts hold read its value first, so a stale Resume racing a Pause saw "no change", released the brake and wrote no row: payouts ran while the last row said paused. The unit fakes could not show it.
- Source: #3960 (item 3, review round 1 F1); Top brands did the same in #4962

### 2026-11-06 — An edit that can move a record checks the parent it has now
- Lesson: When an admin edit takes the record's parent from the body (a coupon's `offer_id`), run the country check on the parent the stored record has now, read in the save's transaction, as well as on the parent the body names.
- Why: `updateCoupon` checked only `body.offer_id`, so a Thailand admin moved, rewrote and switched off a Vietnam coupon by sending its id with a Thai offer. Create and delete were safe because each touches only one offer.
- Source: #5603

### 2026-11-06 — A Mongoose pipeline update passes `updatePipeline: true`
- Lesson: An `updateOne`, `updateMany`, `findOneAndUpdate` or `findByIdAndUpdate` on a Mongoose model whose update is an array passes `{ updatePipeline: true }`; a unit fake of that call throws without it, as `bot-fx-outage.service.spec.ts` does, and a real-Mongo spec proves the write. Raw driver calls (`collection.updateOne`) need no option.
- Why: Mongoose 9 throws "Cannot pass an array to query updates unless the `updatePipeline` option is set." before the query runs. Fakes that ignored the options let "Record a use" answer 500 after saving its row and every admin refresh answer 503 (fixed in a separate PR), with green unit tests.
- Source: #5604

### 2026-11-06 — Declare an ObjectId `@Prop` with the schema type
- Lesson: In apps/api write `@Prop({ type: MongooseSchema.Types.ObjectId })` (`Schema as MongooseSchema` from mongoose), and pin it with `Schema.path(field).instance === 'ObjectId'`.
- Why: Under @nestjs/mongoose, `@Prop({ type: Types.ObjectId })` builds a Mixed path that casts nothing, so a string id is stored as a string and an ObjectId query never finds it. `SupportThread.gogocash_user_id` reads as Mixed today.
- Source: #4273 (slice 2)

### 2026-11-05 — Never open a Mongo transaction with two operations at once
- Lesson: Inside `withTransaction`, send the first operation on its own (no `Promise.all` of session reads first), and prove a transaction path on a real replica set with `npm run test:mongo`, not only with a session fake.
- Why: The first operation starts the transaction and two at once both try to, so a replica set refuses one ("Only servers in a sharded cluster can start a new transaction at the active transaction number"); the quest board's referral and social refresh failed on every call while its mocked unit test passed.
- Source: #4940

### 2026-11-05 — An erased-member refusal is a read check and a write filter
- Lesson: An admin write on a member calls `assertMemberNotErased` (`src/user/erased-member-refusal.ts`) after its scope check, adds `NOT_ERASED` to the write's own filter, and answers `erasedMemberRefusal()` when that filter misses; a spec fake of the member read must honour its `.select()`.
- Why: A read check alone lets a purge that commits between the read and the write land the score or the MyCashback link on the erased row, and a fake that ignores the projection passes with `anonymized_at` left out of it.
- Source: #4786

### 2026-11-05 — An admin write's refusal goes on its operator script too
- Lesson: When an admin write gains a refusal, give its CLI twin under `apps/api/scripts/` the same check and the same fenced write (share the function), and guard the script's `main()` so a spec can drive its path.
- Why: Once the admin answers the refusal, the operator falls back to the script's `--apply`, which still wrote the MyCashback link onto the erased member.
- Source: #4786 (review round 1)

### 2026-11-05 — A member's country for a server check is `users.market`, not `users.country`
- Lesson: To judge a signed-in member by country (a product switch, a market rule), read `users.market` and fold only a missing or null market into Thailand, as `marketScopeFilter` does; never read `users.country` or a country the request names.
- Why: The two differ on real accounts: an email, Telegram or MiniPay sign-up has no dial code, so `country` is the default `TH` while `market` comes from the region picker (say `VN`); a phone sign-up with an unlaunched dial code keeps that `country` but lands in `market: TH`. The app reads the switch for the session's `market`, so reading `country` judges those members by another country's switch.
- Source: #4921 (the closed draft #5039 read `country`)

### 2026-11-05 — A field taken out of an upsert's `$set` is seeded in `$setOnInsert`
- Lesson: When a guard removes a field from a sync upsert's `$set` so that a later compare-and-set can decide it, put the same value in `$setOnInsert`. Decide the guarded write in the database (a filter on the row's own `_id`), not from the earlier read.
- Why: A row deleted between the guard's read and the upsert is inserted again with no value for that field. On #5438 a re-inserted program would have had no currency and read as THB. The compare-and-set on `_id` also keeps the currency when an admin saves a cap after the read.
- Source: #5438

### 2026-11-05 — A required parameter does not stop an explicit `undefined` in apps/api
- Lesson: apps/api compiles with `strictNullChecks: false`, so dropping a default such as `access = HQ_ACCESS` only catches calls that leave the argument out; a call that passes `undefined` still compiles. Pair the required parameter with a run-time check (`requireAdminGeoAccess`) and search for `undefined` in that position.
- Why: When `access` became required on 45 admin methods, tsc listed 393 calls and missed 43 spec calls that passed `undefined` to get the old head-office default.
- Source: #5291 (item 4)

### 2026-11-01 — Email change ends other sessions and retires the old password
- Lesson: After an email change, retire password sign-in on the old main login whatever `provider` says, bump sessions so other devices sign out, and return a fresh token pair so this device can stay signed in.
- Why: A Google rewrite of `provider` left the old password live; other devices kept a valid session after the inbox moved.
- Source: #5162, #5168, #5174 (for #4430)

### 2026-11-01 — Read-modify-write reorders must not drop a concurrent add
- Lesson: List/section reorder that read-modify-writes must bump a version (or equivalent) on concurrent add so the save fails closed (409) instead of overwriting the new row.
- Why: Discover `addItem` without `$inc: { __v: 1 }` let a reorder `save()` drop a concurrent add as a silent overwrite or 500.
- Source: #5181

### 2026-11-01 — Raised body-size limits stay scoped and kill-switched
- Lesson: Raise JSON body limits only for one exact method+path, only through the admin forwarder, behind an off-by-default kill switch, with a hard concurrency cap; fail closed when the secret is missing on a deployed API.
- Why: A global or always-on raise opens parse-cost DoS before auth; Nest guards run after the body is read.
- Source: #5139

### 2026-10-31 — Prefer coded exceptions on duplicate-key races
- Lesson: Duplicate-key losers on identity/social-link paths must throw the same coded exception as the pre-check path (message alone is not enough).
- Why: Clients and CS triage on `code`; a bare message looks like an unclassified 500/race.
- Source: #4556, #4564; see [guard-ordering](../../knowledge/identity/guard-ordering.md)

### 2026-10-31 — Notice delivery finality is the stored line
- Lesson: After a crash mid-notice, read finality from the stored delivery line; idempotent delivery claims use a unique index that is never released.
- Why: Retrying as if the claim were free re-sends or races the unique index; the stored line is the source of truth.
- Source: #4887

## app

### 2026-11-07 — Deleting a pending entry that asks for a device check moves the check into `proofsBeforeProductionBuild`
- Lesson: When an alignment change deletes an entry from `pendingBeforeProductionBuild` in `apps/app/expo-sdk-alignment.json` whose reason asks for a device check (as `react-native-screens` did: "device-check tabs and stacks"), add a `proofsBeforeProductionBuild` entry naming both platforms and a matching step under "Native build preconditions" in `docs/store-release-checklist.md` in the same change. The app suite pins the reviewed proof set and fails on a proof the checklist does not name.
- Why: #5805 round 1 M-1: screens 4.28.0 -> 4.30.1 deleted its pending entry and the check lived only in the PR body, so once the Android-only smoke was recorded, the gate would have let the first iOS 1.0.13 store binary through with no device evidence for the navigation move, and OTA cannot fix native code.
- Source: #5805 (card #5161, review round 1 M-1)

### 2026-11-06 — The iOS tracking status has three values in JS, not four
- Lesson: Model the ATT answer as `granted`, `denied` or `undetermined`; expo-tracking-transparency reports iOS "restricted" as `denied`, so an analytics enum or a test that expects `restricted` describes a value the app never sees.
- Why: The plan listed allow, deny, restricted and already decided; a `restricted` bucket would always read zero and hide restricted devices inside `denied` without saying so.
- Source: #4009

### 2026-11-06 — "JS only" is not "ships by OTA" while main's app version is ahead of the stores
- Lesson: Before a PR, card or plan says a JS change ships by OTA, compare main's `version` in `apps/app/app.config.js` with what the stores serve (`npm run store:live-version`); `runtimeVersion` follows `appVersion`, so on `OTA reaches nobody` say the change waits for that native release, or offer the founder a cherry-pick onto a release lane at the store's version.
- Why: #5665 said the ATT answer event would reach 1.0.8+ iPhones by OTA, but main was 1.0.13 (#5161) while both stores served 1.0.12, so the event would have sent nothing in the window #4954 planned to measure.
- Source: #4009 (#5665 review round 2, M1)

### 2026-11-06 — Granular web chunks cut only what the root layout does not import
- Lesson: With `experiments.chunking.mode: "granular"` and the single-page web export, `index.html` links only the runtime and `entry`; every route then fetches its own `__shared-*` chunks. Measure the JavaScript a route downloads before it shows (resource timing up to "ready"), not the `<script>` tags, and look at what the root layout and providers import: that code is still downloaded by every route.
- Why: The script tags drop from 1,562 KB to 238 KB with Brotli, but home still downloads 1,355 KB before it shows (1,586 KB before), because Sentry, contracts, Firebase, PostHog, Reanimated and the icon set load from the root.
- Source: #4148

### 2026-11-06 — A header the API reads goes on the plain sign-in fetches too
- Lesson: `MobileApiClient` headers never reach the sign-in requests (`auth/firebaseLogin`, `lineLogin`, `telegramLogin`, `telegramMiniApp`, `minipaySiwe` are plain fetches), so spread a new header into each one; and keep what they import free of sign-in modules (`api/clientBuildHeader.ts` reads MiniPay from `auth/miniPayRuntime.ts`, never `minipaySiwe`).
- Why: The member sign-in log stored null platform and app version on every row because only the client sent `X-GoGoCash-Client`; reading MiniPay through `minipaySiwe` would have made a `firebaseLogin` require cycle.
- Source: #5364

### 2026-11-05 — A new GoGoLink server reason goes into the app's parser in the same PR
- Lesson: When you add a value to the API's `GOLINK_DECISION_REASONS` or statuses, add it to `SERVER_DECISION_REASONS` (or the status set) in `apps/app/src/api/golinkPreview.ts` with a `parseGoLinkServerDecision` test, and make the client fallback reach the same outcome.
- Why: The parser returns null for a value it does not know, so the app drops the whole decision and runs its own resolver; no test fails, and installed builds keep doing that until they update.
- Source: #4951

### 2026-11-01 — Analytics must drop sign-in codes and cookies
- Lesson: PostHog/GA4 must scrub sign-in codes, tokens, oobCode, invite ids, and app cookies from every channel (initial URL, vitals, replay, heatmaps, ingest relay) — not only `before_send`.
- Why: `before_send` never sees `$initial_current_url`, web-vitals URLs, or Cookie/Referer on `/ingest`, so invite and LINE return codes leaked on every later page.
- Source: #5052

### 2026-10-31 — Cloud VM Node and Mongo caveats before local proof
- Lesson: Use the nvm Node (>=24), not `/exec-daemon` Node 22; start local Mongo as replica set `rs0`.
- Why: Native ABI mismatch and `MONGO_URI` with `replicaSet=rs0` fail closed without that setup.
- Source: #4881; see [cursor-cloud](../../knowledge/delivery/cursor-cloud.md)

### 2026-11-04 — Wallet reason English is shared with the API
- Lesson: To reword a wallet reason or take-back line for members, map the existing English to new words in the app (see `screens/guide/wallet/walletBrandWords.ts`); never change the English in `walletTransactions.ts`.
- Why: The same English is stored on the API's take-back lines and read by admin, so a reworded key stops translating those lines and breaks API and admin tests.
- Source: #5487 (owner 2026-11-04)

### 2026-11-04 — Catalog English must be unique across keys
- Lesson: After adding `mobile-overlay.*.json` lines, scan the English file for a value held by more than one key and rename the new English if it clashes.
- Why: `tc()` looks up by English text, so two keys with one English value show one of the two Thai readings on both screens, with no test failing.
- Source: #5487 ("Taken back" clash)

### 2026-11-04 — No prettier --write in apps/app
- Lesson: apps/app has no prettier config; never run `prettier --write` there (defaults rewrap to 80), and never with a glob. If it happens, `git merge-file --theirs HEAD-copy prettier(HEAD) prettier(current)` keeps only the real edits.
- Why: One glob rewrapped five untouched files and grew a 20-line change to 420 lines of churn.
- Source: #5487

## money

### 2026-11-07 — A write that copies the row back must guard every field it copies, not only the state it checked
- Lesson: When a reviewed write spreads the row it read (`...stored`) into the lifecycle, its `onlyIfStoredMatches` must also pin what it copies back that decides money: the original status it restores and the amounts and currency (`releaseWriteGuard`, `claimAttachWriteGuard`). Add equality only for a value of the schema's type, because Mongoose casts the filter value and a legacy string amount would never match. Answer the loser by re-running the same row checks on the row as it is now.
- Why: The open-hold guard covered status, reason and receipt only. A network rejection that landed during the click-proof read kept the row held and set its original to `rejected`; the stale copy wrote `approved` back and the order was payable again.
- Source: card #5185 (PR #5746 review round 1, M1)

### 2026-11-07 — A check made before a slow read is only a guess; put it in the write
- Lesson: When a money write checks the row, then does a slow read (a shop read, a lookup), then writes through the conversion lifecycle, pass the check as `onlyIfStoredMatches` so it becomes a clause of the write (legacy update filter; task-v2 in-transaction read plus compare-and-set), and answer the loser from the row as it is now. Prove it with a real-Mongo probe that lines both calls up at the slow read (`release-quarantined-race.mongo.spec.ts`).
- Why: The conversion table's Release read the click proof between its checks and its write, so two presses both released: two `released: true` answers and two audit rows on the legacy writer, and a `lifecycle_rejected` stamp on a released row on task-v2. A lock on one route misses the other routes that write the same row.
- Source: card #5185 (#5740 review L4)

### 2026-11-06 — A new member refusal on a reward writer needs its row code and its key-refusal code
- Lesson: When a reward credit gains a refusal (a coded 403 from `commitWalletAdjustment` or the single give), also map its code in `notGivenCodeOf` (list rows and later payouts), in `recordRefusedRow`, and in `rewardKeyRefusalCode`, with the contract codes (`ADMIN_V2_REWARD_NOT_GIVEN_CODES`, `..._SCHEDULE_NOT_GIVEN_CODES`, `..._KEY_REFUSAL_CODES`) and the admin's words in the same PR.
- Why: An unmapped refusal reads as a commit of unknown result, so a list row answers `failed` (send the same key again, forever) and the single give's refused key is never recorded, so a money approver can never release it.
- Source: #5376

### 2026-11-07 — A refusal that comes from a read, not from the row, lives in the stored preview
- Lesson: When Release depends on something the server read at preview time (the held click proof) and not on a field of the row, put the refusal in the stored preview's summary and make the decide refuse what its preview did not offer (`previewedReleaseRefusal`). Run that read on every preview: never let a client flag such as `include_review` decide whether the gate runs.
- Why: The decide cannot rebuild a failed read from the row, so without the stored refusal it releases on proof nobody saw; and a gate that runs only when the client asks for the facts is skipped by any caller that leaves the flag out (the classic Held panel).
- Source: #5185 (founder decision, 7 Nov 2026)

### 2026-11-06 — A refusal answered after the key's finished record was found needs its own code
- Lesson: When a keyed write finds its key already settled and then refuses to replay it (a scope, role or state check on the stored result), send that refusal with its own allowlisted code, so the client keeps the key and does not say "nothing moved". Keep every refusal that answers before the key lookup uncoded: it says nothing about an earlier send.
- Why: Clients free a key on an uncoded 4xx. The member merge's replay 403 (an account's market or the admin's scope changed after a merge whose answer was lost) made the page drop the mergeId and read a committed merge as "nothing moved".
- Source: #4336 (review L1 on #5671)

### 2026-11-06 — A run with no stored outcome says "unknown", and a refused request ends nothing
- Lesson: A request id whose run was ended as stale (`abandoned`) answers the outcome its late finish stored (`late_outcome`), or, with none, words that say it may already have been applied; it says "failed" only for a stored failure. In a shared runner, refuse first, then end: a used request id is checked against its operation, target and admin before its own stale run is ended, and a new request id takes a stale lock over only after its preview passes.
- Why: After #5663, held Release/Keep, MyCashback and claim attach told their own request id "This attempt failed earlier" for a run cut after its write committed, or one whose late finish completed; and a request refused for its preview, or a reused request id, still ended another admin's stale run.
- Source: #5211 (follow-ups L1 and L2 to #5663's round 2 review)

### 2026-11-06 — A run's finish write is guarded on `status: 'running'`
- Lesson: When a stale run can be ended (`abandoned`) while it may still be live, write its finish with `{ idempotency_key, status: 'running' }` and keep a late result beside it (`late_outcome`), never over the terminal status; end stale runs once in the shared runner (`runApply`), not in each caller.
- Why: A month refresh still going at 91 minutes was told "failed earlier" by its own request id, then its late finish turned `abandoned` into `completed`; three callers had copies of the stale end and three siblings had none, so their cut runs said "still running" for ever.
- Source: #5211 (review round 1, L2 and L4)

### 2026-11-06 — A writer that reads a row and writes it back leaves out the fields it does not own
- Lesson: When a field becomes editable (a Keep's note change), grep every writer that reads the row and hands it back whole (`{ ...stored, ... }` into `lifecycleService.ingest`) and `delete` that field from its payload; only its owner writes it. Pin each such writer on real Mongo with the edit landing between its read and its write.
- Why: The reviewed release from the conversion table and the claim attach take no held lock and wrote back the `hold_keep` they read, so a note change in between was silently undone and the record and Platform activity disagreed. `upsertConversion` was safe only because `storeConversion` strips it.
- Source: #5218 (round 3 delta, Low 1)

### 2026-11-06 — An edit to an admin decision compares what the admin saw, then sets a version
- Lesson: When a second admin action may change a stored decision (a Keep's note), refuse it when the stored value differs from the one in the admin's preview, and write it with a compare-and-set on a version field, so of two edits at once one lands and the other is refused; give each edit its own audit entry and leave the first decision's time and actor alone.
- Why: The run lock alone serialises two edits but lets the second overwrite a note its admin never saw; a content-only check misses an A to B to A change. Pin both on real Mongo with two edits at once.
- Source: #5218 (round 3, founder option B)

### 2026-11-06 — An admin decision on a partner-written row lives in its own field, never in `raw`
- Lesson: Store a decision an admin makes on a conversion (a Keep, a release receipt) in a top-level field that `INTERNAL_ATTRIBUTION_FIELDS` strips from every partner payload, and pin on real Mongo that a postback replay keeps it; a copy in `raw` is forensic only.
- Why: Every Involve postback replaces `raw` and copies its query there, so the Keep's `raw.hold_kept_*` stamp vanished on the next replay (a second Keep opened again) and a query could plant one.
- Source: #5218 (follow-up, review round 1 L4)

### 2026-11-06 — Moving a row's owner keeps the form it was stored in
- Lesson: To re-point a member's rows (a merge, a repair), read and write through the native collection (`model.collection`), match both stored forms of the id (the ObjectId and its 24-hex string, #2867), and write the new owner in the form each row had; never pass both forms through a Mongoose filter on an ObjectId path.
- Why: Mongoose casts the hex string to an ObjectId, so the string rows are silently left behind; and balance reads match one form only (`checkWithdraw` reads `user_id` as an ObjectId), so changing a row's form makes money start or stop counting for the member.
- Source: #4336 slice B2 (`member-merge-record-movers.ts`)

### 2026-11-06 — A money number whose unit is read from elsewhere stores its unit with it
- Lesson: When a cap or limit is a bare number whose currency is worked out from another field that a sync can change (a program cap read in `program.currency`), record the unit with the number, on the record and in every history version, and judge the number by that unit, never by the field that moved.
- Why: On #5438 a dry-run sync saved the partner's currency, so the purchase hold read 500 THB caps as USD and logged the wrong purchases; and a history version with no currency stamped a 500 THB cap on a USD purchase.
- Source: #5438 (slice 2 review round 1, M1 and M2)

### 2026-11-06 — Claim a "done" mark before the email or entry it guards
- Lesson: When a mark on a record (`reported_at`, `entry_at`) is what stops an email or a history entry from going twice, set it with a compare-and-set before the send or append, give it back if that fails, and never write it after. Pin it with a writer whose mark write throws.
- Why: On #5438 slice 3 the mark was written after the send; when the mark failed, a later run with a new ops-alert occurrence id emailed the same change again and wrote a second history entry.
- Source: #5438 (slice 3 review round 3, L1)

### 2026-11-05 — A partner reward with no unit gives the member-rate limit nothing to check
- Lesson: Store a partner's fixed reward as `CCC n.nn` (cut with `cutMoney2`, never rounded) only for the reward types the founder named and only when the program's own `currency` gives the unit, and let the backfill call the mapper's rule. The two can still read different currencies (the sync the feed's, the backfill the stored row's), so make any gap fail toward a check by hand.
- Why: Since #5498 a value without `%` on an AccessTrade or Impact row is neither a percent nor an amount, so a member cash plan there had no ceiling; writing a per-click (CPC) reward as an amount would turn a click into a cash limit.
- Source: #5541 (R158)

### 2026-11-06 — A scan that replays old rows judges a cut-off at now
- Lesson: When a sweep or backlog passes each row's own timestamp into a check against a deadline such as `arrival_grace_end_at`, compare the later of that timestamp and now (`questRefreshGraceInstant`), and pin it with a real-Mongo run of the sweep over a row older than the deadline.
- Why: The quest point gap scan passed each row's `updatedAt`, so a September row first reached in November still read as inside September's grace and would have rebuilt a closed, rank-paid board row. The winners page pairs payouts by `rank:user_id`, so a reorder invites a second THB prize.
- Source: #4940 (review round 1)

### 2026-11-05 — Count withdrawal requests, not rows
- Lesson: To count or total withdrawals as requests in an aggregation, match the request rows only (`parent_withdraw_id: null`, plus `notSelfVoidedMongoFilter()`), then `$lookup` their live MyCashback halves by `parent_withdraw_id`, whatever their market, keeping a half only while its trimmed, lower-case status is still to be sent (pending or `awaiting_payout_details`, the ledger's `isUnsentReservedWithdrawStatus`), not merely reserved.
- Why: A companion is its own row, so a plain `$sum: 1` counts one request twice; matching halves by the request's exact status or market drops a padded-status or pre-#1890 half; a rejected or returned half is back in the member's balance, and an approved or paid one has already left.
- Source: #4965 (answers #5130 review M1)

### 2026-11-04 — A new stored money field needs a real-Mongo pin
- Lesson: When a money record gains a field (here `walletadjustments.not_for_order`), declare it with `@Prop` and pin it in a `*.mongo.spec.ts` that reads the stored row back. Unit fakes store whatever the writer passes, so they stay green when Mongoose strict mode drops an undeclared field on save.
- Why: Mutation check on #4179: with the `@Prop` removed every unit spec passed and only the real-Mongo pin failed; the key still replayed, so the loss was silent.
- Source: #4179

### 2026-11-01 — Every value-giving admin action refuses a frozen wallet
- Lesson: Create Reward, Add extra cashback (credits), and Give points now must refuse a frozen wallet inside the same write lock; do not add a new credit path that skips the check. Debits/take-backs may still commit.
- Why: Three admin money paths still paid into frozen wallets after the earlier rewards refusal. Founder rule: [R121](../../.claude/skills/gogocash-founder-decisions/references/precedents.md).
- Source: #5137 (R121; for #5124)

### 2026-10-31 — Measure before non-THB referral money moves
- Lesson: Run the founder read-only USD referral purchase count before allowing or promoting USD bonuses; park other THB-labelled splits until the count exists.
- Why: R108/R110 — measure-first before money moves; nothing shows a non-THB bonus today.
- Source: #4829 (R108, R110)

### 2026-10-31 — Split referral insights and payout ledger by currency
- Lesson: Bonus paid / payout ledger lines must not show another currency under a THB label; other-currency lines sit below the THB footer.
- Why: Screen readers and operators hear the unit next to the figure; mixed units under THB mislead payouts.
- Source: #4829 (R107, R109), #4822, #4826

### 2026-10-31 — New money sums use MinorUnits helpers, not raw reduce
- Lesson: Prefer `@gogocash/contracts` `MinorUnits` / `sumByCurrency`; do not add raw `.reduce` over amount/fee/balance fields. Do not refactor locked `withdraw/*`, rewards, referral, or auto-pick without a founder gate.
- Why: Currency mix and float drift; `scripts/lint-money-arithmetic.mjs` ratchets new hits while grandfathering the baseline.
- Source: #4889

### 2026-10-31 — Never sum money across currencies
- Lesson: THB totals only THB rows; other currencies stay separate A–Z and are never converted into THB; unreadable currency is its own bucket; when every row is THB the bytes stay identical to the prior all-THB path; normalise with `$toUpper` before grouping.
- Why: Mixed-currency sums invent money; case drift (`thb`/`THB`) double-counts or splits the same unit. Guardrail candidate: money-arithmetic lint / `MinorUnits` (open #4889).
- Source: #4798, #4822, #4826, #4839, #4859, #4844 (for #4361/#4378); #4831 (case)

### 2026-10-31 — Voided MyCashback companion is not live
- Lesson: Companion queries must use shared `liveCompanionMongoFilter` (`mycashback_voided_at: null`). Voided halves never appear in details, return, approve, paid, or paged lists.
- Why: Voided companions still look like live money without the filter. Guardrail candidate: shared test helper / lint for withdrawal-companion queries missing the live-companion filter.
- Source: #4810, #4852, #4807, #4882, #4891 (for #4809)

### 2026-10-31 — Add satang once at line level
- Lesson: Convert or add satang once per line; do not re-add satang after a field has already been summed in minor units.
- Why: Double satang scaling inflates totals after aggregation.
- Source: #4859

## CI

### 2026-11-07 — An exact Alpine `pkg=x.y.z-rN` pin breaks cold builds once Alpine supersedes it
- Lesson: Before you add or change an exact apk pin in a Dockerfile, check the live branch index (`https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/APKINDEX.tar.gz`) for every pinned package on that line, run `docker build --no-cache` of that stage, and wait for a green `Docker cache (Depot) / Bake Railway images on Depot` on the PR head; `CI / CI gate` does not build images.
- Why: A branch's APKINDEX keeps only the newest revision. Alpine replaced zlib 1.3.2-r1 with 1.4-r0, so `zlib=1.3.2-r1` failed every cold build with `breaks: world[zlib=1.3.2-r1]` (apk exit 3). A warm cache hid it on main, and the PR that edited the line went build red while its gate stayed green.
- Source: #5784 review round 1 (H1, card #5783)

### 2026-11-06 — Count a granular web route from Metro's async-import lists
- Lesson: With Expo granular chunking, a route's first load is the `index.html` scripts plus every chunk in the `"paths":{"<module id>":[...]}` list that loads the route and each layout above it (the list names the module's own chunk first); stop with an error when a granular route or layout chunk has no list.
- Why: Counting only the chunks whose source map names the route or a layout missed the 130 to 150 `__shared` chunks each route loads, so Home read 318 KB instead of about 1,570 KB and five web budgets had about 1.4 MB of headroom.
- Source: #3359 review round 2 (H2), after #5668 (`scripts/perf-budgets.mjs`)

### 2026-11-06 — Key a per-push diff workflow on the commit, and fail closed on an empty filter
- Lesson: A workflow that path-filters each push against its own pre-push commit must use `concurrency: group: <name>-${{ github.head_ref || github.sha }}`, and the step that reads `dorny/paths-filter` outputs must exit 1 when an output is neither `true` nor `false`.
- Why: Keyed on `github.ref` with `cancel-in-progress`, a newer preview push cancelled the older push's run and measured only its own diff, so the older change went unmeasured; and `${WEB_CHANGED:-false}` turned a renamed filter step into skipped builds that looked green.
- Source: #3359 review round 1 (`.depot/workflows/perf-budgets.yml`)

### 2026-11-06 — Read Metro web source maps through their sections
- Lesson: To find which customer web chunk holds a file, read `sources` inside each `sections[].map` of the `.js.map` (Metro writes indexed maps), and size bundles only after removing the `//# sourceMappingURL` and `//# debugId` lines a source-map export adds.
- Why: A top-level `sources` lookup finds nothing in a Metro map, so every route looked absent; sizing with the comment lines left in overcounts every file against a production build.
- Source: #3359 (`scripts/perf-budgets.mjs`)

### 2026-11-06 — Run a whole-tree test suite after the parallel run, not inside it
- Lesson: When a `node --test` file scans whole trees in child processes, chain it after the shared run (`node --test <others> && node --test <heavy>`) and test the CLI on fixture repos, not the real tree; a ratchet that a rewrite command can grow needs that command to refuse growth over the previous baseline (and a ceiling only a reviewed change can raise), or the first fix leaves a gap the next rewrite fills with new findings and a green check.
- Why: Adding the token audit's suite to the delivery job's parallel run starved `mongo-r2-backup.test.mjs`, whose child has a 3 s budget, on the 4-vCPU runner, and the CI gate went red on a PR that never touched backups. In round 2 a baseline fixed from 3 to 1 under a ceiling of 194 took 5 new literals through `--write-baseline` with exit 0.
- Source: #3357 (PR #5662 review rounds 1 and 2: H1, M1)

### 2026-11-07 — A number every fix must edit merges wrong when two fixes land
- Lesson: In a ratchet, never make each fix edit one shared number (a ceiling that must equal the baseline, a total, a count): two PRs make the identical edit, git merges it as one with no conflict, and main goes red under a number that is now too high. Keep the shared cap above the baseline and lower it in a separate ratchet change; stop growth in the rewrite command instead (never over the previous file or the copy at HEAD); and when one line can still be lowered by two fixes, write something per change into it (here the file's hash) so the second merge conflicts. Prove it with a test that merges two fix branches with real `git merge`.
- Why: Round 2 made `--check` fail unless `ceilings.app` equalled the baseline, so two drift fixes each changed `"app": 5323` to `5322`; both merged cleanly and main held 5,321 under 5,322, failing the admin lint, the app suite and the delivery suite for every later PR.
- Source: #3357 (PR #5662 review round 3: M1)

### 2026-11-07 — The raise path needs the same care as the fix path: stamp it with what it agrees to
- Lesson: When a ratchet lets a reviewed change raise a cap, make the raise write something unique to that change (here `"app": { "max": N, "raisedFor": "<hash of the exact new baseline>" }`, printed by the refused rewrite), never only the new number, and give new baseline rows the file hash as changed rows have. Then pin it with a test that merges two growth branches with real `git merge` and expects a conflict.
- Why: Round 3 fixed the fix path, but two agreed growths each changed the ceiling from N to N+1, git merged the identical edit once, and main ended over its ceiling; a ceiling lowered in the same change also counted as agreement, and a raise committed before the rewrite was refused for good.
- Source: #3357 (PR #5662 review round 4: M2, L2)

### 2026-11-07 — A source scan treats every token definition as a token, not only the ones in `@theme`
- Lesson: When a literal scan skips token definitions, list every place tokens are defined (in the admin, `@theme` and the `.dark` rule that `ggcTokens.css.test.ts` pins to tokens.json) and skip custom properties set there, with a test both ways (`--color-x: #123` in `.dark` does not count, `.dark .foo { color: #123 }` does).
- Why: The `.dark` block counted as 44 findings "to migrate" that never could be, and #5729's new dark scrim token turned the ratchet PR's CI gate red on the merge ref.
- Source: #3357 (PR #5662 review round 4: H1, M1)

### 2026-11-06 — A check that must agree with another check imports its reading code
- Lesson: When one source scan must see a file exactly as another gate does, move the gate's reading functions into a module with no side effects and import them in both; pin the agreement by running both on one fixture, not by comparing function text.
- Why: The token audit kept text copies of the design-set gate's comment masking and chunk extraction; a test kept the text equal but not the `design-ok:` window or how the copies were called, so the two could disagree with every test green.
- Source: #3357 (design-token ratchet), #5046 review LOW

### 2026-11-06 — A guard script's run test compares real paths, and a test runs its command line
- Lesson: In a Node script that is both imported by tests and run by a build, write the run test as `realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url))` in a try/catch (see `scripts/check-hidden-code.mjs`), never ``import.meta.url === `file://${process.argv[1]}` ``; and add a test that spawns `node <script>` and checks its exit code, including from a symlinked folder.
- Why: `import.meta.url` is a percent-encoded URL of the real path, so from a checkout path with a space, Thai, `%` or `#`, or through a symlink, the script did nothing and exited 0; tests that import the function stayed green with the run test replaced by `if (false)`.
- Source: #4148 review (same class as #5307)

### 2026-11-06 — Give `risk-tier.mjs --files` one argument per path
- Lesson: Feed `scripts/risk-tier.mjs --files` from `git diff -z --name-only --no-renames origin/main...HEAD | xargs -0 -n 100`, never from an unquoted shell variable such as `--files $FILES`.
- Why: zsh does not split an unquoted variable, so the script got all eight paths as one name with newlines in it, matched no rule and printed `Risk tier: low` and `founder-lock: ok` for a medium-tier API change.
- Source: #3960 (brand coupon transaction slice)

### 2026-11-01 — Auto-merge refuses founder-locked paths and fails closed
- Lesson: Automerge must refuse any PR that touches a founder-locked path (`scripts/risk-tier.mjs --founder-locked`); if the changed-file list cannot be computed or exceeds 100 files, treat it as locked and leave the PR open.
- Why: Label-only squash merge could land withdraw/risk-tier changes without a founder merge. Fail-open on a broken check would re-open that hole.
- Source: #5038

### 2026-11-01 — Claim a card before a second PR
- Lesson: Before starting a card, stop if an open PR says `Part of #n` or a `claimed:` label exists; do not stack another PR on an open PR for the same card.
- Why: Parallel sessions opened duplicate PRs for one card (including #5017 after #5005 on #3885, and #5011 after #4993 on #3668).
- Source: #5017, #5011; see [card-claim-lock](../../knowledge/practice/card-claim-lock.md)

### 2026-10-31 — Images Depot scan can fail while DevSecOps is green
- Lesson: Treat a red `Images (Depot → GHCR) / Candidate · scan · promote digest` as possibly Trivy fresh-DB / ignore-expiry noise before rewriting product code; check `.trivyignore.yaml` and the Images workflow note.
- Why: Images warms a fresh DB every run; DevSecOps can restore a same-day cache and miss a brand-new advisory. Fail-closed on purpose — do not “fix” with `continue-on-error`.
- Source: #4879; see [ci-workflows](../../knowledge/delivery/ci-workflows.md), [security-baseline](../../knowledge/practice/security-baseline.md)

### 2026-10-31 — Run npm ci before push on Cloud snapshots
- Lesson: Always `npm ci` at the start of a Cloud lane so knip and lockfile tools match CI (snapshot knip can false-fail `@svgr/webpack`).
- Why: Pre-built VM snapshots drift from the lockfile; pre-push knip then fails for the wrong reason.
- Source: #4881; W44 lanes brief

### 2026-10-31 — Closing keywords: say Part of, not Do not close
- Lesson: Write `Part of #N` (or omit closing language). Never write `Do not close #N` — GitHub still parses it as a closer. Before marking a PR ready, `gh pr view --json closingIssuesReferences` must be `[]` unless closing is intentional.
- Why: #4882 auto-closed #4809 from negated closing prose.
- Source: #4882

### 2026-10-31 — Gradle heap via gradle.properties, not ORG_GRADLE_PROJECT_
- Lesson: On Depot, raise daemon heap in `~/.gradle/gradle.properties`. `ORG_GRADLE_PROJECT_org.gradle.jvmargs` does not raise daemon heap. On EAS, pass heap through platform `GRADLE_OPTS`.
- Why: The `ORG_GRADLE_PROJECT_*` env form is a project property, not daemon JVM args — OOM persists while looking "configured".
- Source: #4788

## testing

### 2026-11-07 — A "who sends this" source scan must parse, and must prove removing the sender goes red
- Lesson: Scan the API's source with `apps/api/src/test-support/source-scan.ts` (swc, already a devDependency): `valueStrings` skips types, property names, `case` labels and comparisons, and `emailSendSites` ties each send to its method. Add a test that edits the real source in memory to remove the only sender and expects the scan to come back empty.
- Why: A text regex counted the `withdrawal.*` type union as a sender and checked files, not sends, so removing the only `withdrawal.approved` sender or the admin password reset send left the catalog specs green while the admin page said "Sent".
- Source: #5723 (review round 1, M1 and L5)

### 2026-11-07 — Run a rate-limit guard's spec on an async store too
- Lesson: A guard that calls `rateLimitStoreFor(...).tryConsume` must also be tested with a store that answers a tick later (`laterTickMemoryStore`), and with the production `MongoRateLimitHitStore` over a fake collection (`fakeMongoRateLimitStore`). Both are in `src/test-support/async-rate-limit-stores.ts`.
- Why: `MemoryRateLimitHitStore` answers at once, but production's Mongo store answers with a Promise. So the guard's `isThenable` branch is the one that refuses in production. A mutant that made that branch let every call through passed all 80 WebMCP budget and rate-limit tests. A `RateLimitGuard` mutant that skipped the second bucket (the client ceiling after a member's or login subject's bucket) on the async path passed in the same way.
- Source: #5706 (review round 1, M1)

### 2026-11-07 — Test a redaction allowlist with a row copied from the route's real projection
- Lesson: When a tool or export keeps only allowlisted fields of an API row, build its test fixture from the route's own `$project` or schema field names (`conversion_status`, `datetime_conversion`, `amount_total`), not from the names the redactor expects.
- Why: The Admin MCP conversion redactor read `status`, `amount` and `createdAt`, and the withdrawal one `amount`, fields those rows never carry, so every conversion reached the agent with no status, amount or date and every withdrawal with no amount, while fixtures written with the same wrong names kept the tests green.
- Source: #5706 (S16)

### 2026-11-07 — Jest stalls at 0% CPU when watchman is overloaded; pass `--no-watchman`
- Lesson: On a busy machine, run targeted API specs as `npm test -- --no-watchman <specs>`; with fake timers, keep `nextTick` and `queueMicrotask` real (`doNotFake`) when a loop steps the clock with `advanceTimersToNextTimerAsync`.
- Why: A 6-spec run sat for 7 minutes waiting on watchman and took 9 s without it; a faked `queueMicrotask` job counts in `getTimerCount()` but is never run while no timer is due, so the stepping loop spun until the 5 s test timeout.
- Source: #5722 (slice 1.3b)

### 2026-11-07 — A spy on `Storage.prototype` does nothing under happy-dom
- Lesson: To test code with browser storage blocked under happy-dom, replace the global with `Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new DOMException("…", "SecurityError"); } })` (or a `value` whose methods throw) and put the saved descriptor back in `afterEach`; never `vi.spyOn(Storage.prototype, "getItem")`.
- Why: happy-dom's `localStorage` is a Proxy that binds each method onto the instance, so the prototype spy never runs and the "storage throws" test passed with the unguarded read still in place. Chrome also throws on reading `localStorage` itself, which a method spy cannot reproduce.
- Source: card #5705 (S5)

### 2026-11-07 — Query by role one role string at a time in happy-dom
- Lesson: Give Testing Library's `queryAllByRole` a role string, never a function (`(role) => set.has(role)`); loop over the roles you need. Pin any "finds nothing" accessibility check with a planted breach it must find.
- Why: A function role becomes an invalid CSS selector inside Testing Library; happy-dom rejects it, and the agent-contract check's unnamed-control rule found nothing on 93 pages until a planted unnamed button showed it was blind.
- Source: #5708 (S19, agent-contract sweep)

### 2026-11-07 — A second `jest.spyOn` on the same method is the first spy, calls and all
- Lesson: Before asserting `not.toHaveBeenCalled()` on a spy made mid-test, check whether the test already spied that method (a `failNextRead()` helper, say); if so, assert its count so far and `mockClear()` it, or keep one spy for the whole test.
- Why: `jest.spyOn` on a method that is already a spy returns that spy, so earlier calls count. The real-Mongo release spec read "2 calls" for a release that made none, and only failed because the count was exact.
- Source: card #5185 (conversion-table Release)

### 2026-11-07 — happy-dom's matchMedia never reports a window that narrows from a desktop
- Lesson: To test a component that follows `window.matchMedia(...)` across a resize, stub `matchMedia` with a strict fake that keeps its own width, answers only the query the component uses and notifies listeners whose answer changed (`DataTable.stacked.test.tsx`), instead of `window.happyDOM.setViewport`.
- Why: happy-dom 21's `MediaQueryList` starts each change listener from "no match" whatever the width, so a listener added while wide never hears the window narrow; desktop-to-phone tests fail on code that works in every browser, and phone-to-desktop tests pass by accident.
- Source: card #5707 (S11, the DataTable's stacked cards)

### 2026-11-06 — Pin a Bangkok-day read with a viewer zone east of Bangkok
- Lesson: A stored deadline at Bangkok midnight (17:00Z) minus 1 ms reads the same day in Bangkok, UTC and Los Angeles, so the three-zone loop never catches a day printed in the viewer's zone. Add a test that stubs `vi.stubEnv("TZ", "Asia/Tokyo")`, asserts the pin took (`new Date(stored).getDate()` is the next day), and expects the Bangkok day.
- Why: The Withdraw piece printed the payout-details deadline in the viewer's zone, and every existing test, run in Bangkok, UTC and LA, stayed green; only a viewer at UTC+8 or beyond sees the day after the one the member was told.
- Source: #4356

### 2026-11-06 — Run the API's jest with `--no-watchman` in a worktree
- Lesson: In a worktree under `.claude/worktrees/`, run `npm test -- --no-watchman <specs>` in apps/api, as `npm run test:mongo` does.
- Why: Watchman watches the whole primary checkout, every worktree included; its recrawl kept a two-spec run silent for over 20 minutes, while the same run with `--no-watchman` finished in minutes.
- Source: #5211 (follow-up, month Apply start entry)

### 2026-11-06 — A "nothing found" source scan must also prove it finds something
- Lesson: Next to the "no file breaks the rule" assertion, assert that the same scan finds the allowed file's own hits (and reaches every code folder), and run the scanner on a throwaway folder that breaks the rule in every import form.
- Why: A walker that skips folders or a pattern that matches nothing returns an empty list, so the main assertion passes without reading anything; on #3353 four of eight mutants were caught only by those two extra tests.
- Source: #3353 (phosphor import guard, mutants M1 to M8)

### 2026-11-06 — Pin focus after a Try again's read answers, and during it when nothing was cached
- Lesson: To test where focus goes after Try again, hold the read with a promise, click, and assert focus after the read answers (success, 403 and 5xx each); a TanStack refetch over cached data keeps `isError` true, so the button stays mounted and focused until then. With nothing cached (the first read failed), the refetch puts the query back to `pending`, so the button leaves at the click: assert focus during the held read too, and test both cases.
- Why: A test that checks focus right after the click passes while the browser drops focus to the body a moment later (page 44's editor shipped that way), and a fix tested only over cached data left focus on the body for the whole read after a first-read failure (#5657 review L1).
- Source: #5281 (follow-ups from the #5389 round-2 review, and #5657 review L1)

### 2026-11-06 — `rerender` needs a new element to render the page again
- Lesson: To make a page read a mocked hook's new value later (a list re-read that lands after the outcome), call `rerender(page())` with a fresh element from a function, never the element object you passed to `render`.
- Why: React skips an identical element, so the page kept the old list and the focus test failed on the wrong line, not on the behaviour it pins.
- Source: #5218 (follow-up, focus after a Release)

### 2026-11-06 — happy-dom focuses any element, so pin `tabindex` on a focus target
- Lesson: When a test checks that focus moved to a line or heading (not a control), also assert `toHaveAttribute("tabindex", "-1")` on it; `document.activeElement` alone is not proof.
- Why: happy-dom's `focus()` moves focus to a `<p>` with no tabindex, where a browser leaves it on the body; on #5363 the mutant that removed `tabIndex={-1}` from the refusal line survived the focus test on two pages.
- Source: #5363 (follow-up slice, mutants M7 and M25)

### 2026-11-06 — Seed a row that today's rules refuse through the native collection
- Lesson: When a real-Mongo spec needs a stored value that a rule or the schema refuses today (a value saved before the rule tightened), write it with `model.collection.insertOne`, not `model.create`, and say why in a comment.
- Why: `create` runs the schema's validators (`min`, `maxlength`), so the seed throws before the code under test runs; the referral hold spec's `inviter_max_conversions: 0` failed this way while its unit fake, which stores anything, passed.
- Source: #3960 (item 3, the payouts hold reason)

### 2026-11-05 — A page's permission parity test reads the guards, not only the service
- Lesson: When a page copies an API write rule, its parity test also pins the controller's `@Roles`, `@RequirePermission` and (absent) `@MoneyApproval`, RolesGuard's rank path, `ROLE_RANK` and `UI_ROLE_TO_API`, and the scope helpers, and compares the page's answer with the one worked out from them for every role and scope kind.
- Why: The fee coupon test pinned only the service; a `@Roles('superadmin')` floor, an added `@MoneyApproval()`, `admin` mapped to support or a country team allowed each passed all 122 page tests.
- Source: #5158 (review k5158-r1 L2)

### 2026-11-05 — A mocked `usePermissions` keeps `can` stable
- Lesson: When a test mocks `usePermissions`, build `can` once inside the `vi.mock` factory and return that same function, as the real hook's `useCallback` does.
- Why: The sidebar memoises its menu on `can`; a new `can` each render rebuilt it every render, and with an active page the submenu effect never settled, so the worker ran out of memory instead of failing.
- Source: #5537

### 2026-11-01 — Tests should run the real code path
- Lesson: Prefer the live helper or full fixture table (real sign-out, every callbackUrl row) over a mock that freezes one happy path; kill mutants that delete the production call.
- Why: Mocked sign-out and a single `/quest` callback left the live BFF revoke/marker and open-redirect guard unpinned while tests stayed green.
- Source: #5145, #5187

### 2026-11-01 — Admin API shapes stay in lockstep with mocks via contract-parity tests
- Lesson: When an admin API response shape changes, update the mock and add or extend a `*.contract-parity.test.ts` in the same PR so mock and live stay identical.
- Why: Drift lets redesign screens pass on mock while production shows session leftovers or missing fields (`GET /admin/profile`, GoGoPass reads, merge preview).
- Source: #5146, #5140, #5165

### 2026-10-31 — RED must fail the intended behaviour
- Lesson: Prove the new test fails for the missing behaviour on main (or a mutant), not for missing deps, syntax, or unrelated breakage — then make it green.
- Why: False-red tests ship as theatre and hide real regressions.
- Source: #938; see [lock-in-loop](../../knowledge/practice/lock-in-loop.md), CLAUDE.md §7

### 2026-10-31 — Mongo session fakes only rerun labelled MongoError
- Lesson: Test fakes must follow the real driver: a Mongo session fake reruns only errors labelled `MongoError`; pin that with a mutation-check test.
- Why: Rerunning every throw hides real non-Mongo failures and green-washes retry logic.
- Source: #4753, #4849, #4805

### 2026-10-31 — E2E writers only on loopback throwaway Mongo
- Lesson: Specs that write may use only loopback `QA_LOCAL_MONGO_URI` against a throwaway DB — never the API process `MONGO_URI`.
- Why: Writing through the shared API URI can mutate preview/staging/production-shaped data from a "test".
- Source: #4805
