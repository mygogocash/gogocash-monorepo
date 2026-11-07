# S12: stacked rows on every queue and list page (#5707)

Founder decision 7 Nov 2026 (Q1): below 768 px every queue and list page draws
its rows as cards. Dense report tables keep sideways scroll. Each page opts
into the kit `DataTable` with the `stacked` prop (S11, #5742): a heading, an
optional status pill, two to four facts and the row's primary action. Every
part is the column's own cell, so a phone keeps the same data and the same
actions as the table. One PR per section chain; this file is the page list,
and each chain ticks its own section.

Every redesign folder that draws a kit `DataTable` is named below, owned by a
chain or listed as unowned. `adminDesignMix.harnessRoutes.test.ts` fails when
a folder with a table is missing from this file.

How a page adopts it:

1. Add a `stacked` object next to the page's columns.
   - `title` names the record so two cards never share a heading ("Shopee TH
     order 1234567890120001"). When a plain title can repeat (a brand name in
     a file, a shop with two offers), build it with `distinctTitles`
     (`redesign/ui/distinctTitles.ts`), which adds the row's own suffix only to
     the titles that repeat.
   - `headingLevel: 2` when no h2 sits between the page's h1 and the list; the
     default 3 sits under the list's h2 title.
2. Test at 390 px. Set the width with `redesign/testing/narrowViewport.ts`
   (`stubPhoneWidth` restores only `matchMedia`; `stubViewportWidth` can also
   resize a mounted page). Read each part from its own slot with
   `redesign/testing/stackedCard.ts`: `stackedCard(list, title)` (status,
   actions and facts by column key, and the heading nests under the list's
   title) or `cardParts(card)` (the heading and its level, the status beside
   it, the facts in order, More details, the "Actions for" group). Never find
   an action, a status or a fact with `within(card).getBy...`: the kit draws
   every column the card does not name under the closed More details with the
   same header, so such a test stays green when a part drops out of its slot.
   At 1280 px: the table and no cards.
3. Add `stacked: "<list name>"` to the page's entry in
   `e2e/width-harness/routes.ts` when the mock draws rows on load. The harness
   then checks cards below 768 px and the table from it.
4. `npm run test:e2e:width` at 390 and 768, light and dark: no sideways scroll.

## Money queues (#5762)

The frame's Money and Conversions sections, plus the Partners queues. The pin
in `adminDesignMix.harnessRoutes.test.ts` (`S12_MONEY_FOLDERS`) fails when a
table in these folders drops `stacked`, or when a Money or Conversions menu
page with a table is in no chain.

| Page                                                      | Folder                | List name                           | Card heading                                | Facts                                                    | Action                                       |
| --------------------------------------------------------- | --------------------- | ----------------------------------- | ------------------------------------------- | -------------------------------------------------------- | -------------------------------------------- |
| Withdrawal requests (`/withdraw`)                         | `withdraw`            | the view's title ("All requests")   | Withdrawal request from {member}, {id}      | Member, Transfer, Pay to, Created                        | Review or View                               |
| Referral payouts, paid and waiting (`/referral-payouts`)  | `referral-payouts`    | Paid bonuses, Waiting or voided     | Bonus for conversion {id}                   | Inviter, Friend, Conversion ID, Bonus                    | View                                         |
| Referral payouts, not paid                                | `referral-payouts`    | Not paid                            | Bonus for conversion {id}                   | Inviter, Friend, Bonus owed, Why not paid                | View                                         |
| Given rewards (`/reward`)                                 | `rewards`             | Given rewards                       | Reward to {member}, {id}                    | Paid date, Member, Amount, Reason                        | Cancel, only on a scheduled payout           |
| MyCashback contested (`/users/mycashback/contested`)      | `contested`           | MyCashback accounts, Search results | MyCashback account {buyer ID or account ID} | Phone, Email, Balance                                    | See who claims it, for an admin who may link |
| Transactions (`/transactions`)                            | `transactions`        | Transactions                        | {what} {id} (h2)                            | When, Member, Amount                                     | View                                         |
| Held conversions (`/conversion/held`)                     | `held`                | Held conversions                    | Held conversion {id}                        | Shop, Why held, Payout, If released                      | Review or View                               |
| Missing conversions (`/missing-orders`)                   | `missing`             | Claims                              | {brand} order {order id}                    | Filed, Member, Brand and order, Sale amount              | Review or View                               |
| Untagged orders (`/conversion/untagged`)                  | `untagged`            | Shops                               | {shop}, {partner} (h2)                      | Partner, Untagged orders, Against the week before, Alert | none (Open brand waits on the server)        |
| Conversion lists (`/conversion`)                          | `conversions`         | Conversions                         | Conversion {id} (h2)                        | Shop, Member, Order, Commission                          | View                                         |
| Created conversions (`/conversion?tab=created`)           | `created-conversions` | Created conversions                 | Created conversion {id} (h2)                | When, Shop, Member, Amount                               | none (read only)                             |
| Refresh from partner, changes (`/conversion/refresh`)     | `refresh`             | Changes                             | {from} to {to}                              | Conversions, Commission                                  | none                                         |
| Refresh from partner, IDs read again                      | `refresh`             | Read again                          | Conversion {id}                             | Conversion ID, Result                                    | none                                         |
| Commission (`/brands?tab=commission`)                     | `commission`          | Partner networks                    | {partner}                                   | Programs sent, Live in GoGoCash, Last synced             | none                                         |
| MyCashback users (`/users/mycashback`)                    | `mycashback-users`    | MyCashback users                    | MyCashback account of {name}, {id}          | Email, Phone, Balance                                    | View                                         |
| Bulk attach Impact links (`/brands/bulk-attach-tracking`) | `bulk-attach`         | Dry run, Skipped rows               | {name in the file}                          | Brand found, Impact campaign, Rate, What happens         | none (Create brand stays in What happens)    |
| Stuck tracking links (`/stuck-reservations`)              | `stuck-links`         | Stuck tracking links                | Stuck link {id} (h2)                        | Shop, Member, Can it be cleared                          | Clear, for an admin who may clear            |

Headings marked (h2) sit straight under the page's h1; the others sit under an
h2 list or step title, so they are h3. A heading that would repeat in its list
adds the row's own ID or place: Missing (claim ID), Untagged (offer ID, and a
shop with no name is "Offer {id}"), Referral payouts (bonus ID), MyCashback
contested (account ID) and Bulk attach ("entry {n} in the file").

Left as they were, with the reason (pinned in
`adminDesignMix.harnessRoutes.test.ts`):

- Give points (`/points`, `give-points`): the "Points given" list is greyed
  and holds no rows (the API keeps no grant list, #4970), so there is no card
  to draw.
- The Purchases table inside the Referral payouts side panel
  (`referral-payouts/BonusPanel.tsx`): a three-column table in a panel, which
  S10 turns into a full-screen sheet; not a queue.

## Members (#5758, merged)

`admin-users`, `credit-score`, `gogopass`, `member` (benefits, conversions,
freeze, login, profile, referral receipt, referrals, repair inviter, scoring,
wallet, withdrawals), `membership` (members and tiers), `roles`,
`subscription`.

## Brands and partners (#5760)

`brands` (list and the brand page's programs), `coupons`, `create-brand`
(group links), `fee` (fee change history and the withdrawal fee table; the
frame files Fee structure under Money), `fee-coupons`, `legal`,
`marketplace-shops`, `markets`, `no-offer-brands`, `partner-apps`,
`program-rules`, `sponsors`, `terms`, `tracking-links`, `tracking-liveness`.

## Marketing and quests (#5761)

`campaigns` (campaigns and member emails), `flash-sale`, `invite-claims`,
`invite-funnel` (the funnel; the friends table in `JourneyPanel.tsx` is a side
panel table, which S10 turns full-screen), `page-banners`, `popup-status`,
`quest-list`, `quest-winners`, `rank-prizes`, `referral-program`,
`rejection-notes` (waiting and saved notes; the frame files it under
Conversions; the greyed "Saved notes" table in `RejectionNotesPage.tsx` holds
no rows while its route is not live).

## Dense reports: scroll stays

`dashboard` (the Share table) and `executive-overview`: dense report tables
keep their minimum width and scroll sideways, unless a chain decides
otherwise.

## Unowned: no chain takes these yet (#5767)

These still draw a table that scrolls sideways at 390 px:

- `product-access` (`/product-access`): the product access lists.
- `store-overview`, `store-orders`, `store-products`, `store-inventory`,
  `store-shops`, `store-banners` (the Store pages under `/catalog`).
- `alert-routing` (`/notifications?tab=ops`): the Alerts table.
