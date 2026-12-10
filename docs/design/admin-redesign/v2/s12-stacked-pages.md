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
   `redesign/testing/stackedCards.ts`: `stackedCard(list, title)` (status,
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
| Transactions (`/transactions`)                            | `transactions`        | Transactions                        | {what} {id} (h2)                            | Date, Member, Amount                                     | View                                         |
| Held conversions (`/conversion/held`)                     | `held`                | Held conversions                    | Held conversion {id}                        | Shop, Why held, Payout, If released                      | Review or View                               |
| Unclaimed orders (`/conversion/unclaimed`)                | `unclaimed`           | Unclaimed orders                    | Unclaimed order {id}                        | Shop, Status, Payout, Claims                             | Attach or View                               |
| Missing conversions (`/missing-orders`)                   | `missing`             | Claims                              | {brand} order {order id}                    | Filed, Member, Brand and order, Sale amount              | Review or View                               |
| Shop orders watch (`/conversion/shop-orders-watch`)       | `shop-orders-watch`   | Judged shops; Runs                  | {shop}, {partner} (h3); Run of {day} (h3)   | Orders, Orders per tap, Drop, Score; Mode, Outcome, Judged, Flagged | none; the day opens its run |
| Test orders (`/conversion/test-orders`)                   | `test-orders`         | Test orders                         | {shop} test order (h3)                      | Date, Phone, App version, Order number                   | Set result or View                           |
| Untagged orders (`/conversion/untagged`)                  | `untagged`            | Shops                               | {shop}, {partner} (h2)                      | Partner, Untagged orders, Against the week before, Alert | none (Open brand waits on the server)        |
| Conversion lists (`/conversion`)                          | `conversions`         | Conversions                         | Conversion {id} (h2)                        | Shop, Member, Order, Commission                          | View                                         |
| Created conversions (`/conversion?tab=created`)           | `created-conversions` | Created conversions                 | Created conversion {id} (h2)                | Date, Shop, Member, Amount                               | none (read only)                             |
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

`deletion-requests` (10 Dec 2026) was built after the chain merged, with
stacked cards from its first commit.

## Brands and partners (#5760)

`brands` (list and the brand page's programs), `coupons`, `coupon-insight`
(one coupon's confirmed redemptions), `create-brand`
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

## Store, Home and Settings (#5780)

The pages follow-up #5767 left unowned: the Store pages under `/catalog`,
Product access, the two Home pages and Alert routing; Transactional emails
joined with its 30-day counts (#5723 slice 2.3). The pin in
`adminDesignMix.harnessRoutes.test.ts` (`S12_STORE_HOME_SETTINGS_FOLDERS`)
fails when a table in these folders drops `stacked`, when a folder leaves this
section, or when a harness entry whose mock draws rows names no list.

| Page                                                              | Folder                 | List name           | Card heading                          | Facts                                            | Action                                                  |
| ----------------------------------------------------------------- | ---------------------- | ------------------- | ------------------------------------- | ------------------------------------------------ | ------------------------------------------------------- |
| Platform dashboard, Top brands (`/dashboard`)                     | `dashboard`            | Top brands          | Brand {name}                          | Conversions, Share, Total payout                 | none                                                    |
| Platform dashboard, By partner                                    | `dashboard`            | By partner          | Partner {name}                        | Conversions, Share, Total payout                 | none                                                    |
| Executive overview (`/executive`)                                 | `executive-overview`   | Top brands by sales | Brand {name}                          | Sales, Share of sales, Commission, Conversions   | none (Change, not sent yet, under More details)         |
| Product access (`/product-access`)                                | `product-access`       | {product} list      | Member {email, phone or ID} (h4)      | Member, Added                                    | Remove, for an admin who may edit the list              |
| Alert routing (`/notifications?tab=ops`)                          | `alert-routing`        | Alerts              | {alert}                               | What it is about, Copied roles                   | none (read only)                                        |
| Transactional emails, Last 30 days (`/notifications?tab=catalog`) | `transactional-emails` | Last 30 days        | {message}                             | Email, Push, LINE, Last sent                     | none (read only; In app under More details)             |
| Store overview, Orders to do (`/catalog`)                         | `store-overview`       | Orders to do        | Order {number}, with its status       | Member, Amount                                   | The next step, for an admin who may move orders         |
| Store overview, Sold out                                          | `store-overview`       | Sold out            | Sold out {product}                    | SKU, Available                                   | Open stock                                              |
| Store banners (`/catalog/banners`)                                | `store-banners`        | Store banners       | Banner {title}, with its status (h2)  | Place, Opens, Device, Priority                   | Edit and Archive, for an admin who may change the store |
| Shops (`/catalog/shops`)                                          | `store-shops`          | Shops               | Shop {brand}, with its status (h2)    | Members see it, Help email                       | Edit and Hide, for an admin who may change the store    |
| Products (`/catalog/products`)                                    | `store-products`       | Products            | Product {title}, with its status (h2) | Shop, Price, Available                           | Edit, for an admin who may change the store             |
| Inventory (`/catalog/inventory`)                                  | `store-inventory`      | Inventory           | {product} · {size} ({SKU}) (h2)       | In stock (the field), Held for orders, Available | none (an unsaved count survives the 768 px swap)        |
| Store orders (`/catalog/orders`)                                  | `store-orders`         | Store orders        | Order {number}, with its status (h2)  | Member, Total, Made                              | Open, and the next step for an admin who may move it    |

Headings marked (h2) sit straight under the page's h1; Product access's sit
under the list's h3, so they are h4; the others are h3 under an h2. Store
overview and Alert routing have no visible title over their lists, so each
list has a visually hidden h2 ("Orders to do", "Sold out", "Alerts") that its
cards sit under.

A heading that would repeat in its list adds the row's own words (`tieBreak`):
Top brands and Executive (the partner and the offer ID, "involve offer 1"; two
offers can share a shop name, and a conversion with none is "Unknown offer"),
By partner (the partner ID), Product access (the user ID, "ID 64f2…"), Alert
routing (the event key), Sold out and Products (the SKU, "SKU GH-EAR-001",
else the product's slug), Store banners (its place, device and language; one
banner title runs per place, device and language) and Shops (the shop slug).

The card leaves off a column that only repeats its heading (`titleColumn`), so
More details never opens on the heading alone: Top brands and By partner (the
name and its logo), Executive (the brand and its logo; Change still waits under
More details), Alert routing (the alert) and Sold out (the product).

List or dense report: all three Home tables are lists (decided in #5780).
Each row is one brand or partner with three or four values, at most five rows,
so a card shows every value, while their minimum widths (380 px for Top brands
and By partner, 760 px for Top brands by sales) are wider than a 390 px
window's content box and the tables scrolled sideways in their frames. The
dashboard's share grid also asked for a 380 px track, which cut off View all;
it now fits a 390 px window (`minmax(min(380px,100%),1fr)`, on main since
#5761).

Width harness: every entry above has `stacked: "<list name>"` except
`/product-access`, whose mock draws no allowlist rows on load (its cards are
pinned by render tests). `/dashboard` checks Top brands; By partner draws from
the same component.

## Dense reports: scroll stays

None now. The Home tables were listed here until #5780 decided they are
lists (above). A table that keeps its minimum width and sideways scroll below
768 px is named here with its folder and the reason.
