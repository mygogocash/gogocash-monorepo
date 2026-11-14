# Icon names: app and admin

One vocabulary for the icons both the customer app and the admin show, so
designs, tickets and code name the same picture the same way (#3353). When a
design or ticket says "the wallet icon", use the names in the row below.

## Where icons come from

- **Customer app (`apps/app`).** Every icon is a phosphor glyph imported from
  the wrapper `@mobile/theme/icons` (`apps/app/src/theme/icons.tsx`). The
  wrapper exports each glyph under the name screens use, so the app name and
  the phosphor glyph can differ (`BadgePercent` draws phosphor `SealPercent`).
  No other file imports the icon library; the guard test
  `apps/app/src/__tests__/phosphor-import-boundary.test.ts` scans every app
  file and fails on one that does. To add a glyph, add one line to the
  wrapper's map.
- **Admin redesign (`apps/admin/src/redesign`).** Every icon is drawn by
  `FrameIcon` (`apps/admin/src/redesign/frame/frameIcons.tsx`). Since 13 Nov
  2026 they are Phosphor too, regular weight, each one picked by the owner,
  so the admin and the app share one icon family. The Platform dashboard adds its own tile
  and arrow icons through `DashboardIcon`
  (`apps/admin/src/redesign/dashboard/dashboardIcons.tsx`). Both take a
  `name`; the admin column below lists those names. The Icons guide card
  (`docs/design/admin-redesign/guide/components/Icons/`) shows every name at
  16, 20 and 24px in light and dark, with the rules the audit pins (#5739): a
  page header shows the icon its own board draws, otherwise its menu line's
  icon; icons draw in `currentColor` and are `aria-hidden`; icon-only buttons
  carry the name.
- **Classic admin.** The 57 SVG files in `apps/admin/src/icons/`, loaded by
  `@svgr/webpack` (the `turbopack.rules` and `webpack()` entries in
  `apps/admin/next.config.ts`), serve only the classic pages; no redesign file
  imports them. They are deleted, with the loader settings and the
  `@svgr/webpack` dependency, once no page uses them (#4392).

## Shared names

| Concept                   | App (`@mobile/theme/icons`) | Phosphor glyph  | Admin (`FrameIcon` name) | Seen in                                                                                                                                                                                                                                                                                             |
| ------------------------- | --------------------------- | --------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wallet                    | `Wallet`                    | `Wallet`        | `wallet`                 | App: the dock's Wallet tab. Admin: the Money section and Withdraw requests. The app's wallet balance card uses `WalletCards`, the same glyph; the admin dashboard's `DashboardIcon` `money` is the same drawing.                                                                                    |
| Cashback earned           | `Coins`                     | `Coins`         | `coins`                  | App: FAQs "How to get cashback", Withdraw rules. Admin: Give rewards, Give points.                                                                                                                                                                                                                  |
| Cashback rate             | `BadgePercent`              | `SealPercent`   | none yet                 | App: the shop page's rates card. The admin has no rate icon; add one to `FrameIcon` from a board before using it.                                                                                                                                                                                   |
| Brand                     | `Storefront`                | `Storefront`    | `store` (a medal)        | App: the desktop header's shops link, the default brand tile on missing-order pages. Admin: the Brands section and Brands page; the admin's shop front is `shop` (Shops, Marketplace shops). `Store` in the app is the same glyph; prefer `Storefront`.                                             |
| Status: waiting           | `Hourglass`                 | `Hourglass`     | `clock`                  | App: the Pending, MyCashback and withdrawable cards in Wallet, the review tab of missing orders. Admin: Held conversions, the withdraw Pending page; the dashboard's `DashboardIcon` `clock`.                                                                                                       |
| Status: done              | `CheckCircle`               | `CheckCircle`   | `checkCircle`            | App: missing order sent. Admin: the withdraw Transferred page, a found link in Create brand, drawn as Phosphor `Checks` (two ticks), not `CheckCircle` (owner kept it, 14 Nov 2026). Admin toasts draw `check`, a single tick.                                                                      |
| Status: refused or failed | `XCircle`                   | `XCircle`       | `crossCircle`            | Admin: a Member ID or link not found, drawn as Phosphor `Prohibit`, not `XCircle` (owner kept it, 14 Nov 2026). Every "Could not load" box, the kit's StateBlock and the Brands pages, draws `warning` (founder decision, 7 Nov 2026). The app shows `XCircle` today only as a clear-field button.  |
| Status: needs attention   | `AlertCircle`               | `WarningCircle` | `warning`                | App: a screen that could not load (`CustomerRouteState`). Admin: the menu lines and page headers of MyCashback contested and No-offer brands, the Missing conversions menu line (its page header draws its board's magnifier with a minus, `searchMinus`); the dashboard's `DashboardIcon` `alert`. |
| Day and night switch      | none yet                    | none yet        | `sun`, `moon`            | Admin: the switch under Settings on the rail and in the phone More sheet (#5705 S5b). The icon shows the mode a click moves to: a moon while light, a sun while dark.                                                                                                                               |

Names in the app column are wrapper exports, never phosphor imports. If a new
shared concept needs an icon, add a row here in the same PR that adds the
glyph to either side.
