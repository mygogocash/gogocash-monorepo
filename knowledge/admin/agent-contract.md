---
type: Policy
title: Admin agent contract
description: The accessibility tree is the agent API. The four page rules every admin redesign page keeps, the axe rules behind them, and the two sweeps that hold every page to them.
tags: [audience:internal, admin, a11y]
timestamp: 2026-11-11T00:00:00Z
---

# Admin agent contract

A browser AI agent that opens an admin page and acts on it works from the
page's **accessibility tree**, as a screen reader does: roles, accessible
names, landmarks, headings and the focus order. Class names and pixels are not
part of it. So the accessibility tree is the agent API. A control with no name
in that tree cannot be asked for by name, and a page with two `main` landmarks
does not say which one is the page.

The contract below is that idea in testable form (#5708, S19). It holds for
every built redesign page. It is separate from [WebMCP](./webmcp.md): a WebMCP
tool returns data and never writes, while the tree is how an agent operates
the page itself, under the operator's session and the API's role checks.

## The four rules

Each rule is read from the tree the way an agent reads it. The rules live in
`agentContractFindings` (`apps/admin/src/redesign/testing/agentContract.ts`).

1. **One `h1`.** The page says what it is, once. `PageHeader` draws it. The tab
   title starts with it (`<h1> · <record> | GoGoCash Admin`,
   `frame/documentTitle.ts`), and a page the menu lists is headed with the
   menu's own label (`testing/pageTitles.ts`; the exceptions are
   `HEADING_OVERRIDES`).
2. **One `main` landmark.** In the frame it is `<main id="admin-content">`
   (`frame/AdminFrame.tsx`), the target of "Skip to content". The sign-in pages
   are drawn outside the frame, and their shell is the `main`
   (`auth/AuthShell.tsx`).
3. **Every control has an accessible name.** The roles checked are button,
   checkbox, combobox, link, listbox, menuitem (and its checkbox and radio
   forms), option, radio, searchbox, slider, spinbutton, switch, tab and
   textbox (`CONTROL_ROLES`). An icon-only button needs an `aria-label`.
4. **No positive `tabindex`.** The keyboard order follows the page as drawn.

An element hidden from the tree (`aria-hidden`, `hidden`, `display: none`) is
not part of the contract, as it is not for an agent.

## The axe rules behind them

axe-core is a dev-only dependency of `apps/admin` (founder decision 9,
7 Nov 2026). `AXE_CONTRACT_RULES` lists the axe rules that belong to the
contract: names, roles, ARIA validity, the `main` landmark, the `h1` and the
focus order. A page never breaks one of them, with no exception, and an element
axe cannot settle under one counts as a breach. Any other axe rule may carry a
known gap, listed with the element, why it happens and where the fix belongs,
and a gap that no longer happens fails the sweep until its line is removed, so
the lists only shrink.

## How it is enforced

Two sweeps judge the same pages. The page list is `WIDTH_HARNESS_ROUTES`
(`apps/admin/e2e/width-harness/routes.ts`), the list the width harness uses
too, so a new page needs one entry. See
[widths and themes](../../docs/design/admin-redesign/guide/widths-and-themes.md).

| | Vitest sweep | Playwright axe sweep |
| --- | --- | --- |
| Run | the admin test suite; `npx vitest run src/redesign/testing/agentContract.sweep.test.tsx` in `apps/admin` runs this sweep alone | `npm run test:axe -w gogocash-admin` |
| In CI | yes, in the admin test suite (`npm run test:coverage -w gogocash-admin`) | no. Wiring it is a `.depot/**` change the founder merges |
| Where | happy-dom, the mock API, every design-mix piece on, signed in as Super Admin | real Chromium on the mock admin, at 390 and 1280 px, in light and dark |
| Judges | the four rules, the tab title, and axe's default rules less `AXE_NOT_JUDGED` | axe's WCAG 2.1 A and AA tags, serious and critical findings, with `color-contrast` on |
| Exceptions | `KNOWN_GAPS` in the test; none for a contract rule | `AXE_ALLOWLIST` in `e2e/width-harness/axe-allowlist.ts`: rule, selector text, reason and issue |

- **Judged on its loaded state.** A read the mock refuses or fails fails the
  page, unless the read is one of that page's declared `mockGaps` and the mock
  answers it 404. A viewer's answer would draw "You don't have permission" in
  place of the page, so every read answers as the signed-in Super Admin.
- **What the vitest sweep cannot judge.** `color-contrast` needs painted
  colours and `html-has-lang` needs the root layout, and a test DOM has
  neither (`AXE_NOT_JUDGED`). The Playwright pass keeps both on.
- **The WCAG 2.1 tags.** `wcag2a`, `wcag2aa`, `wcag21a` and `wcag21aa`
  together (`AXE_WCAG_21_A_AA_TAGS`), because `wcag21aa` alone leaves out the
  2.0 rules that 2.1 still requires.
- **The allowlist is exact.** An entry names the rule and a piece of the
  node's selector, and a full run fails when an entry matches nothing. axe
  names one node by whichever class is unique on that page, so allow the node
  you mean (see
  [the lesson](../../docs/agents/lessons/admin/2026-11-10-axe-names-one-node-by-whichever-class-is-unique.md)).
- **Both sweeps plant a breach and expect it to fail.** The vitest sweep plants
  an unnamed button, a second `h1`, a positive `tabindex` and text outside every
  landmark. The Playwright sweep plants a nameless icon button on `/fee`, and
  `AXE_PLANT_UNNAMED=1` plants one on every page it visits.
- **Overlays.** The command palette is judged by the same rules in
  `frame/CommandPalette.sweep.test.tsx` (every state of its member and record
  lookup, on the in-process mock) and, in Chromium with contrast on, by
  `e2e/width-harness/palette-lookup.axe-sweep.spec.ts`, which
  `npm run test:axe -w gogocash-admin` runs at 390 and 1280 in light and dark.

## Writing a page an agent can use

- Draw the heading with `PageHeader` inside the frame, so the page has one `h1`
  and one `main`. Do not add a second of either.
- Name every control by its visible text, a label or an `aria-label`. Icon-only
  buttons carry an `aria-label` and a matching `title`
  ([the design guide's iconography rule](../../docs/design/admin-redesign/guide/README.md)).
- Name a repeated control by its record. The kit `DataTable`'s stacked cards
  give each card a heading, and put its actions in a group named
  "Actions for <record>". A table that scrolls sideways is a region named
  "<title>, scrolls sideways".
- Give each landmark of one kind its own name (axe `landmark-unique`). The
  frame draws three `nav` elements named "Sections" (the desktop rail, the
  tablet rail and the phone dock) and CSS shows one at any width, so a test DOM
  with no stylesheet counts all three. That is a listed gap in the vitest
  sweep, and the Playwright pass judges it. On `/brands` and `/conversion` the
  frame's section menu and the `DataTable`'s page links both name their `nav`
  "<name> pages", which is also listed.
- Open a side panel as a `dialog`: focus moves in, and returns to the control
  that opened it when the panel closes.
- Add the page to `WIDTH_HARNESS_ROUTES`: its address with mock ids, its `h1`,
  its design-mix pieces, and `mockGaps` for reads the mock cannot answer yet.
  `src/config/adminDesignMix.harnessRoutes.test.ts` fails when a page that
  switches on the design mix has no entry, and when a declared gap no longer
  answers 404.

## Related

[webmcp](./webmcp.md) (the tools an agent calls for data),
[mock-mode](./mock-mode.md) (the sweeps run on the mock),
[widths and themes](../../docs/design/admin-redesign/guide/widths-and-themes.md).
