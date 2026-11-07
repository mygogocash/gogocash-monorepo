# Icons

Every icon in the admin redesign is a line icon from one of two sets, drawn path for path from the approved boards: `FrameIcon` (`apps/admin/src/redesign/frame/frameIcons.tsx`) for the frame, the menu, page headers, buttons and states, and `DashboardIcon` (`apps/admin/src/redesign/dashboard/dashboardIcons.tsx`) for the Platform dashboard's task tiles and change arrows. The preview shows every name at 16, 20 and 24px on the light and the dark surface. The shared vocabulary with the customer app is `docs/design/icon-names.md`.

## When to use

- Beside a label, to help the eye find it: the menu, the dock, buttons, the page header tile, a state box.
- Alone, only inside an icon-only button with an accessible name, or as a picture whose meaning the words next to it repeat.
- Pick the icon by meaning, from the board for that place. A page header shows the icon its own board draws in the header tile; a page with no board of its own shows its menu line's icon, so the menu and the page it opens show one picture.
- Never invent a glyph. A meaning no board draws is a design question for the founder, not a new path.

## The rules

- One grid: `viewBox="0 0 24 24"`, a 1.75 stroke (2 in buttons, 2.5 for the More actions dots, 3 for the dock's More), round caps and joins, every point at least 1px inside the edge so no stroke clips.
- One colour source: each icon draws in `currentColor`, with `fill="none"` and no colour of its own, so it follows the text colour around it and the dark theme.
- Decorative by default: both components set `aria-hidden="true"`. The name belongs to the control: an icon-only button or link carries `aria-label` (the kit's `IconButton` makes `label` its `aria-label` and `title`).
- No SVG ids, so two copies on one page never clash.
- Contrast: an icon that stands alone (a header tile, a state box, the rail, the dock, a task tile, an icon-only button, the sign-in eye) meets 3:1 against what it sits on, in light and in dark. Every tile family and the muted, faint and accent inks pass today.
- Names are closed unions (`FrameIconName`, `DashboardIconName`): an unknown name fails typecheck instead of drawing blank.

## Sizes

| Size | Where |
|---|---|
| 12px | Chips and a locked field's padlock |
| 14px | The 28px copy button, breadcrumb chevrons |
| 16px | Buttons (`Button` `icon` and `trailingIcon`), the 32px icon-only button, filter rows |
| 18px | Section menu and More sheet links, the 36px icon-only button, dashboard task tiles |
| 20px | Page header tile, rail, form field icons, toasts |
| 22px | The phone dock |
| 24px and 28px | State boxes (Brands states, Empty and Could not load) |

## Text marks

A few marks are typed characters, not icons, because their own card or board draws them that way. They render in a fallback font (DM Sans has no dingbats), so they sit off the icon grid. No other arrow, tick or cross is typed as text: a back link draws `arrowLeft`, a done mark draws `check` or `checkCircle`.

| Mark | Where | Drawn by |
|---|---|---|
| ✓ | ProgressSteps and NumberedSteps: a done step's dot | the ProgressSteps card, the Missing board's steps |
| ✕ | ProgressSteps: a failed step's dot | the ProgressSteps card, the Missing board's steps |
| ✓ | Member withdrawals: the default bank account's "✓ Default" pill | MemberC.dc.html |

Moving them onto `FrameIcon` (`check`, `close`) is a design question for the founder.

## How to add an icon

1. Trace it from the board that draws it, onto the 24px grid, and add it to `FRAME_ICON_PATHS` (or `DASHBOARD_ICON_PATHS` for a dashboard-only tile) with a comment naming the board.
2. Add its symbol and its figure to this card's `preview.html`; `frameIcons.test.tsx` fails until the card shows every icon from its exact path.
3. If the customer app shows the same meaning, add a row to `docs/design/icon-names.md`.

## How it is pinned

- `apps/admin/src/redesign/frame/frameIcons.test.tsx`: every name of both sets renders a non-empty path inside the viewBox, in `currentColor`, `aria-hidden`, with no id; unknown names are type errors; this card shows every icon at 16, 20 and 24px in light and dark.
- `apps/admin/src/redesign/iconSweep.guard.test.ts`: a sweep of every redesign source file. Icon-only buttons and links have an accessible name; a raw `<svg>` sits only in the icon sets and the charts; every page header shows its board's or its menu line's icon (a header whose title is a record's name maps by file, and a header the rule cannot read fails instead of passing); each board icon it names is read from that board's own tile; More actions draws the dots; no arrow, tick or cross is typed as text outside the marks above; every admin name in `icon-names.md` exists.
- `apps/admin/src/redesign/withdraw/WithdrawHeader.test.tsx`: the Withdraw heads, drawn outside PageHeader, show the Withdraw board's wallet, clock and tick in a circle.
- `apps/admin/src/redesign/auth/AuthPasswordField.test.tsx`: the sign-in eye is crossed out while the password is hidden and open while it shows.
- `apps/admin/src/redesign/iconContrast.test.tsx`: standalone icons meet 3:1 in both themes, the rail and the sign-in eye included.

## Do / Don't

- Do reuse a name the boards already give the meaning (`clock` for waiting, `checkCircle` for done, `crossCircle` for refused, `warning` for needs a look).
- Do keep the icon and its label in one row with `items-center`, and the icon `shrink-0` where a long label could squeeze it.
- Don't colour an icon with a fill or a stroke of its own; set the text colour of its parent.
- Don't draw a raw `<svg>` icon in a page. Charts are the only raw SVG.

## Open design questions

- Cashback rate has no admin icon yet (`icon-names.md`).
- Fee structure: the menu line draws a tag (tab 9), the Fee board's header draws a receipt (tab 8). The header follows its board today.
- Platform dashboard: the Dashboard board (tab 7) draws its header chart with centred bars (5, 12, 19); the menu's `chart` (tabs 1 and 9) has bars at 5, 11 and 17. The header uses the menu's drawing today.
- Could not load: the StateBlock card draws `warning`; the Brands states board draws `crossCircle` for a list that failed. Both stay as their cards draw them.
- The dashboard's `flat` change arrow (a level line) is not on the Dashboard board, which draws only up and down.

## Source

- Card #5739 (I1, the icon audit), 7 Nov 2026. Boards: `docs/design/admin-redesign/canvas/project/*.dc.html` (#3957) and the menu drawing (tab 9, #4276).
