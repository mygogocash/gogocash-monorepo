# Icons

Every icon in the admin redesign is a Phosphor icon (https://phosphoricons.com) in its regular weight, the set the customer app uses, picked one by one by the owner on 13 Nov 2026. They come in two sets: `FrameIcon` (`apps/admin/src/redesign/frame/frameIcons.tsx`) for the frame, the menu, page headers, buttons and states, and `DashboardIcon` (`apps/admin/src/redesign/dashboard/dashboardIcons.tsx`) for the Platform dashboard's task tiles and change arrows. The preview shows every name at 16, 20 and 24px on the light and the dark surface. The shared vocabulary with the customer app is `docs/design/icon-names.md`.

## When to use

- Beside a label, to help the eye find it: the menu, the dock, buttons, the page header tile, a state box.
- Alone, only inside an icon-only button with an accessible name, or as a picture whose meaning the words next to it repeat.
- Pick the icon by meaning. A page header shows its menu line's icon (or the name its board gives the header tile), so the menu and the page it opens show one picture.
- Never invent a glyph. A new meaning is a pick for the owner from Phosphor, not a new path.

## The rules

- One grid: Phosphor's `viewBox="0 0 256 256"`, one filled path per icon, no stroke. Two pictures join two Phosphor drawings into one shape: `untagged` (a shopping bag with a small cross) and `walletOff` (a wallet with a small cross).
- One colour source: each icon fills with `currentColor` and has no colour of its own, so it follows the text colour around it and the dark theme.
- Decorative by default: both components set `aria-hidden="true"`. The name belongs to the control: an icon-only button or link carries `aria-label` (the kit's `IconButton` makes `label` its `aria-label` and `title`).
- No SVG ids, so two copies on one page never clash.
- Contrast: an icon that stands alone (a header tile, a state box, the rail, the dock, a task tile, an icon-only button, the sign-in eye) meets 3:1 against what it sits on, in light and in dark. Every tile family and the muted, faint and accent inks pass today.
- Names are closed unions (`FrameIconName`, `DashboardIconName`): an unknown name fails typecheck instead of drawing blank.

## Sizes

| Size          | Where                                                                                |
| ------------- | ------------------------------------------------------------------------------------ |
| 12px          | Chips and a locked field's padlock                                                   |
| 14px          | The 28px copy button, breadcrumb chevrons                                            |
| 16px          | Buttons (`Button` `icon` and `trailingIcon`), the 32px icon-only button, filter rows |
| 18px          | Section menu and More sheet links, the 36px icon-only button, dashboard task tiles   |
| 20px          | Page header tile, rail, form field icons, toasts                                     |
| 22px          | The phone dock                                                                       |
| 24px and 28px | State boxes (Brands states, Empty and Could not load)                                |

## Text marks

No arrow, tick or cross is typed as text. A back link draws `arrowLeft`, a forward link ends in `chevronRight` (no board draws a longer forward arrow), a done step and the "Default" pill draw `check`, a failed step draws `close`, a done state draws `checkCircle`. The sweep fails on a typed `← ↑ ↓ ✓ ✔ ✕ ✖ ✗ ✘`, and on a `→` that ends a label or stands alone. A `→` inside a sentence ("Before → after") reads as the word "to" and stays.

## How to add an icon

1. Let the owner pick it from Phosphor (regular weight), then copy that drawing's path from `phosphor-react-native` into `FRAME_ICON_PATHS` (or `DASHBOARD_ICON_PATHS` for a dashboard-only tile), and pin the pick in `frameIcons.test.tsx`.
2. Add its symbol and its figure to this card's `preview.html`; `frameIcons.test.tsx` fails until the card shows every icon from its exact path.
3. If the customer app shows the same meaning, add a row to `docs/design/icon-names.md`.

## How it is pinned

- `apps/admin/src/redesign/frame/frameIcons.test.tsx`: every name of both sets renders a non-empty path inside the viewBox, in `currentColor`, `aria-hidden`, with no id; unknown names are type errors; this card shows every icon at 16, 20 and 24px in light and dark.
- `apps/admin/src/redesign/iconSweep.guard.test.ts`: a sweep of every redesign source file. Icon-only buttons and links have an accessible name; a raw `<svg>` sits only in the icon sets and the charts; every page header shows its board's or its menu line's icon (a header whose title is a record's name maps by file, and a header the rule cannot read fails instead of passing); More actions draws the dots; no arrow, tick or cross is typed as text, and no forward arrow ends a label; every admin name in `icon-names.md` exists.
- `apps/admin/src/redesign/iconPageHeads.test.tsx`: the Withdraw heads, drawn outside PageHeader, show the Withdraw board's wallet, clock and tick in a circle.
- `apps/admin/src/redesign/auth/AuthPasswordField.test.tsx`: the sign-in eye is crossed out while the password is hidden and open while it shows.
- `apps/admin/src/redesign/iconContrast.test.tsx`: standalone icons meet 3:1 in both themes, the rail and the sign-in eye included.

## Do / Don't

- Do reuse a name that already has the meaning (`clock` for waiting, `checkCircle` for done, `crossCircle` for refused, `warning` for needs a look).
- Do keep the icon and its label in one row with `items-center`, and the icon `shrink-0` where a long label could squeeze it.
- Don't colour an icon with a fill or a stroke of its own; set the text colour of its parent.
- Don't draw a raw `<svg>` icon in a page. Charts are the only raw SVG.

## Owner's picks (13 Nov 2026)

- The whole set moved to Phosphor, regular weight, so the admin and the customer app share one icon family. Every pick is pinned in `frameIcons.test.tsx`.
- Menu lines that shared one picture got their own: email (apart from chat), cash flow, flash sale, tracking liveness, untagged orders, referral offer, GoGoPass, sign-in options, membership, GGQ winners, modal pop-ups, inventory, and shop (apart from brand and product).
- Brand is a medal, shop is a shop front, product is a shopping bag. Marketing is a rocket, Settings a gear.
- Each way to sign in shows its own icon on the Sign-in options page. Phosphor draws no LINE logo, so LINE is a chat bubble.
- Where another page used a picture the owner replaced for one menu line (filters with the settings sliders, a flag, the swap arrows, the inbox tray), that page keeps the closest Phosphor version of its old picture.

## Founder decisions (7 Nov 2026, #5739 I2)

- Cashback rate has no admin icon until a board draws one (`icon-names.md`).
- Fee structure draws the receipt on its menu line and its page header.
- The Platform dashboard chart has centred bars (5, 12, 19) everywhere, the menu line included.
- Could not load draws `warning` everywhere: the StateBlock card and the Brands pages.
- The dashboard's `flat` change arrow (a level line) stays.

## Source

- Card #5739 (I1, the icon audit), 7 Nov 2026. Boards: `docs/design/admin-redesign/canvas/project/*.dc.html` (#3957) and the menu drawing (tab 9, #4276).
