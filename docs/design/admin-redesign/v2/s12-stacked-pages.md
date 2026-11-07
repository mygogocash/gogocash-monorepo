# S12: stacked rows on every queue and list page (#5707)

Founder decision 7 Nov 2026 (Q1): below 768 px every queue and list page draws
its rows as cards. Dense report tables keep sideways scroll. Each page opts
into the kit `DataTable` with the `stacked` prop (S11, #5742): a heading, an
optional status pill, two to four facts and the row's primary action. Every
part is the column's own cell, so a phone keeps the same data and the same
actions as the table. One PR per section chain; this file is the page list
and each chain ticks its own section.

How a page adopts it:

1. Add a `stacked` object next to the page's columns. `title` names the record
   so two cards never share a heading ("Shopee TH order 1234567890120001").
2. Test at 390 px (`stubPhoneWidth` in `redesign/ui/phoneWidthTestKit.ts`):
   cards in row order, the action present, no table; at 1280 px the table and
   no cards.
3. Add `stacked: "<list name>"` to the page's entry in
   `e2e/width-harness/routes.ts` when the mock draws rows on load. The harness
   then checks cards below 768 px and the table from it.
4. `npm run test:e2e:width` at 390 and 768, light and dark: no sideways scroll.

## Money queues (this PR)

| Page | Route | List name | Card heading | Facts | Action |
| --- | --- | --- | --- | --- | --- |
| Withdrawal requests | `/withdraw` | the view's title ("All requests") | Withdrawal request from {member}, {id} | Member, Transfer, Pay to, Created | Review or View |
| Held conversions | `/conversion/held` | Held conversions | Held conversion {id} | Shop, Why held, Payout, If released | Review or View |
| Missing conversions | `/missing-orders` | Claims | {brand} order {order id} | Filed, Member, Brand and order, Sale amount | Review or View |
| Untagged orders | `/conversion/untagged` | Shops | {shop}, {partner} | Partner, Untagged orders, Against the week before, Alert | none (Open brand waits on the server) |
| Created conversions | `/conversion?tab=created` | Created conversions | Created conversion {id} | When, Shop, Member, Amount | none (read only) |
| Conversion lists | `/conversion` | Conversions | Conversion {id} | Shop, Member, Order, Commission | View |
| Transactions | `/transactions` | Transactions | {what} {id} | When, Member, Amount | View |
| Refresh from partner (changes) | `/conversion/refresh` | Changes | {from} to {to} | Conversions, Commission | none |
| Refresh from partner (IDs read again) | `/conversion/refresh` | Read again | Conversion {id} | Conversion ID, Result | none |
| Commission | `/brands?tab=commission` | Partner networks | {partner} | Programs sent, Live in GoGoCash, Last synced | none |
| Given rewards | `/reward` | Given rewards | Reward to {member}, {id} | Paid date, Member, Amount, Reason | Cancel, only on a scheduled payout |
| Referral payouts (paid and waiting) | `/referral-payouts` | Paid bonuses, Waiting or voided | Bonus for conversion {id} | Inviter, Friend, Conversion ID, Bonus | View |
| Referral payouts (not paid) | `/referral-payouts` | Not paid | Bonus for conversion {id} | Inviter, Friend, Bonus owed, Why not paid | View |
| MyCashback users | `/users/mycashback` | MyCashback users | MyCashback account of {name}, {id} | Email, Phone, Balance | View |
| Bulk attach Impact links | `/brands/bulk-attach-tracking` | Dry run, Skipped rows | {name in the file} | Brand found, Impact campaign, Rate, What happens | none (Create brand stays in What happens) |
| Stuck tracking links | `/stuck-reservations` | Stuck tracking links | Stuck link {id} | Shop, Member, Can it be cleared | Clear, for an admin who may clear |

Left as they were, with the reason (pinned in
`adminDesignMix.harnessRoutes.test.ts`):

- Give points (`/points`): the "Points given" list is greyed and holds no rows
  (the API keeps no grant list, #4970), so there is no card to draw.
- The Purchases table inside the Referral payouts side panel: a three-column
  table in a panel, which S10 turns into a full-screen sheet; not a queue.

## Other sections (other chains, proposed grouping)

A chain may move a page to another section or keep a dense report table
scrolling; say so in its own PR.

- Members: `admin-users`, `member/*` (profile, wallet, withdrawals, referrals,
  benefits, login, conversions, scoring, freeze), `membership`, `credit-score`,
  `invite-claims`, `invite-funnel`, `referral-program`, `contested`,
  `gogopass`, `subscription`.
- Brands and partners: `brands` (list, programs), `no-offer-brands`,
  `program-rules`, `tracking-links`, `tracking-liveness`, `partner-apps`,
  `marketplace-shops`, `markets`, `create-brand` (group links), `fee`,
  `fee-coupons`, `rejection-notes`.
- Marketing and quests: `campaigns`, `quest-list`, `quest-winners`,
  `rank-prizes`, `sponsors`, `coupons`, `flash-sale`, `page-banners`,
  `popup-status`, `store-*`, `terms`, `legal`, `alert-routing`, `roles`.
- Home and reports (dense report tables: scroll stays unless a chain decides
  otherwise): `dashboard` (Share table), `executive-overview`.
