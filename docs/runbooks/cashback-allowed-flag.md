# Flag a programme as not allowed for cashback (#2874, #3118)

Some partner programmes are approved for us but forbid cashback or loyalty
traffic. Shopee TH KOL (Involve 5030) allows Social Media only (#2874). #3118
reports five more live Involve programmes whose rules list cashback or loyalty
sites as prohibited.

`cashback_allowed: false` on an offer row keeps it out of:

- the shared liveness rule `ACTIVE_OFFER_FILTER` (shop detail, brand pages,
  flash sale, spend, the generic affiliate mint, the tracking-liveness sweep);
- the customer catalogue rule (`GET /offer` browse, the extra-store list and
  the GoGoTrack catalogue's offer-derived rows);
- the home feed and compare;
- the admin dashboard's "mintable offers" count;
- all three Involve mint lookups (Xtra click, manual link activation, owned
  mint). A mint for a flagged programme is refused the same way as for a
  disabled one;
- tracked links made before the flag (#3118): a cached or legacy link handed
  back by `POST /involve/create-affiliate` or `create-affiliate-ai`, a cached
  link handed back by the Shop Now status poll
  (`POST /affiliate/tracking-link/status`), and a stored GoGoTrack activation
  link, are refused with 422 like a new mint. A purchase through a link a
  member already holds keeps crediting while the opt-in
  `PROGRAMME_NO_CASHBACK_HOLD_ENABLED` is off (the default), and is held for
  review when it is on (see "Purchases through links members already hold"
  below);
- GoGoTrack activation (`POST /gototrack/activate` and the agent route) for a
  mapped merchant on the programme;
- manual links that wrap the programme through `provider_offer_id`: their
  activation is refused while an Involve row for the programme (matched by
  `offer_id` or `provider_offer_id`) says No;
- an Involve card relinked in place onto the programme (#3118 follow-up, 28
  Oct 2026): the card keeps its catalogue `offer_id` and mints the programme
  stored in its `provider_offer_id`, so the mint, the cached-link reads above
  and GoGoTrack refuse the card when that programme's own Involve row says
  No, even when the card's own row does not. The backup partner (#2880)
  refuses it too. The card itself stays in browse until its own row is
  flagged (step 4);
- the quest brand list and legacy quest points from the Offer catalogue, as
  for a brand switched off.

It is separate from the admin Live switch on purpose: switching the programme
back on does not bring it back. Absent, `null` or `true` means allowed for
customers, so no row needs a migration and nothing was backfilled.

#3112 adds the admin control: "Partner allows cashback" (Yes / No, nothing
pre-selected) in a programme's Brand info section, saved by a Super Admin.
Every change is written to the admin activity log as
`offer.cashback_allowed.updated` (who, before, after). The question has no
default for going live: approving a programme (Ready for review, a brand's
integration, Create Brand's attach) or switching an Off programme on is
refused with 409 `CASHBACK_ALLOWED_UNANSWERED` until it is answered. A
programme that is already live and was never answered keeps working for
customers exactly as before; saving or switching it off is not blocked.

The brand page shows the stored answer ("Not answered" for a missing field),
but the tracking-liveness list does not know the flag yet. Use the dry run
below to see the real state.

## 1. Dry run (read-only)

From `apps/api`, with a **read-only** production user. Keep the URI in your
shell only: `read -rs MONGO_URI && export MONGO_URI`.

```sh
npm run audit:cashback-disallowed-offers
npm run audit:cashback-disallowed-offers -- --offer=involve:<id>   # any extra programme
npm run audit:cashback-disallowed-offers -- --json > cashback-disallowed.json
```

For each programme it prints its state (`guarded`, `LIVE IN APP - not
flagged`, `hidden now - not flagged`, or `no offer row`), the manual links
that wrap it, and purchase counts by status. The five #3118 programmes are
marked `reported, NOT confirmed`.

`npm run audit:relinked-flagged-programmes` lists the live rows of relinked
cards that wrap a flagged programme (the mint refuses them, but they stay in
browse until you act, see step 4) and counts the hidden cards. Like the
mint, it reads a wrapped programme id stored as a number or as text, and
counts a card as live when any of its Involve rows is live. Ids are masked
to their last 4 characters; names are printed in full.

## 2. Confirm first (#3118)

For a `reported, NOT confirmed` programme, check the partner's live offer page
(allowed promotion methods) while signed in, or get the account manager's
written answer. The description text in our data may be older than the live
page. Only flag a programme once that is confirmed, and record the evidence in
the ticket.

## 3. Flag it

Before you flag: flagging re-prices every legacy quest board computed
afterwards, including points already earned. No brand-scoped quest-impact read
exists yet, so list the quests that store a task for the brand by hand, using
the offer row's `merchant_id`, and record the result in the ticket:

```js
db.quests.find(
  { 'tasks.merchant_id': <merchant_id> },
  { name: 1, start_date: 1, end_date: 1 },
);
```

`npm run audit:quest-overlay-divergence` is not that read: it takes no brand,
and its SAFE verdict does not clear a brand.

Preferred: open the programme in admin (Brands, then the programme's editor),
Brand info, Edit, set "Partner allows cashback" to **No** and save. The change
is audited and takes effect through the same guard.

Fallback (owner, production primary): the dry run prints one `mongosh`
command per unflagged row, keyed by `_id`:

```js
db.offers.updateOne(
  { _id: ObjectId("<_id>") },
  { $set: { cashback_allowed: false } },
);
```

Run it with a read-write user against the production primary. Flag any manual
link the dry run lists as wrapping the programme too. Its activation is already
refused while the Involve row says No; flagging it also takes it out of browse.
The script never runs these commands.

## 4. Verify

Re-run step 1. Each flagged row must read `guarded`. Then read every Involve
row (source `involve` or no source) that names the programme, under its own
id or as the programme a relinked row wraps (stored as a number or as text):

```js
db.offers.find(
  {
    source: { $in: ['involve', null] },
    $or: [
      { offer_id: <offer_id> },
      { provider_offer_id: <offer_id> },
      { provider_offer_id: '<offer_id>' },
    ],
  },
  { source: 1, offer_id: 1, provider_offer_id: 1, cashback_allowed: 1 },
);
```

What a No refuses depends on the row that holds it:

- On the programme's own row (its `offer_id` is the programme id), it
  refuses the programme everywhere: its mint and cached links, every card
  relinked onto it (their mint, cached links and GoGoTrack read the wrapped
  programme's own row), the manual links that wrap it, the in-mint relink
  and the backup partner.
- On a relinked card (its `provider_offer_id` is the programme id, its
  `offer_id` is another id), it refuses that card. When the id is stored as
  a number, the manual-link check, the in-mint relink and the backup partner
  also count it as a No for the programme. It never refuses the programme's
  own mint, or a sibling card that wraps the same programme: those checks
  read only the card's own rows and the programme's own row.

So to refuse a programme, flag its own row. A No on a relinked card is not
enough.

Then check the app: the flagged shop is gone from browse and the home feed,
and its shop page no longer loads the offer. A card relinked onto the
programme is the exception. Browse reads only the card's own row, so the
card stays in browse and the home feed while its own row is unflagged.
Every Shop Now, product-link and GoGoTrack tap on it is refused with 422,
but an Xtra shop tap reads only the card's own row, so it is refused only
once that row is flagged. Run `npm run audit:relinked-flagged-programmes`
and, for each live card row it lists, set "Partner allows cashback" to
**No** on that card as in step 3 (find it by the name the audit prints), or
switch it off when the brand should go. Either takes it out of browse and
stops its Xtra shop taps.

To list every row of a card, find its offer id in admin by the name the
audit prints, then read:

```js
db.offers.find(
  { offer_id: <card offer_id>, source: { $in: ['involve', null] } },
  { _id: 1, source: 1, disabled: 1, status: 1, cashback_allowed: 1, provider_offer_id: 1 },
);
```

## Purchases through links members already hold (#3118 item 5)

Founder decision, 30 Oct 2026: a purchase through a link a member already
holds, to a programme marked No, is held for review. It is neither credited
nor rejected.

The hold ships switched off: `PROGRAMME_NO_CASHBACK_HOLD_ENABLED` (see
`knowledge/delivery/kill-switches.md`). Only the literal `1` or `true`, set
on both `gogocash-api` and `gogocash-worker`, turns it on, and only with the
founder's own go after the dry run's purchase counts (step 1) and, ideally,
the admin Release for this hold (#3118 slice 2, owned by another machine).
While it is off, orders keep crediting as before and nothing below happens.

Switch `gogocash-worker` on first, or both services in one change, and
never `gogocash-api` alone. With only the API on, postbacks hold new orders
and the worker's nightly pull, still off, credits them: an order the partner
reports approved becomes `approved`, a final status, and is never held
again. A value staged with `--skip-deploys` goes live at that service's next
deploy of any kind, so check that both services run the new value. Either
order is fine for switching off.

When it is on:

- Held: an order first stored while the programme's own row says No (Involve
  rows with source `involve` or no source; for another network, that
  network's row). It is stored `quarantined` with `flag_reason:
programme_cashback_not_allowed`, and `programme_cashback_held_at` records
  when the hold began. Every lane holds it: postbacks, the nightly pull and
  admin writes.
- Not held: an order stored before the flag, whatever its status. It keeps
  syncing and paying as before; the hold never reaches back. A No on a
  relinked card alone does not hold the programme's orders (flag the
  programme's own row, step 3).
- The flag has no date, so a purchase made before the flag but first reported
  after it is held too. The reviewer can compare the purchase date.
- Once held, an order stays held on every later write, even after the flag is
  removed. A partner rejection still lands as Rejected. If the partner later
  approves that same order, it stays Rejected (statuses only move forward),
  so it is never credited.
- The member sees the order as On hold. It is not withdrawable and earns no
  quest points, brand bonus or task progress: those count approved orders
  only. Points from orders credited before the flag stay.
- There is no Release or Keep for this hold yet: the admin keeps its own copy
  of the releasable reasons, so that comes with the admin change (#3118).
  Until then held orders stay held while the switch is on.
- Turning the switch off stops new holds, and an order already held is then
  credited by its next partner write, as before the switch. It keeps
  `programme_cashback_held_at`, so turning the switch on again holds it again
  at its next write while it is not final (an approved or rejected order is
  never moved back). Once on, leave it on; off is the emergency undo.
- After a switch-off, only an order a partner still writes gets that next
  write. The nightly Involve re-read covers the last 4 purchase months (this
  calendar month and the 3 before it). The window counts the month an order
  was bought in, not how long it has been held, so an order reported late
  can fall outside it after a week on hold. A held order does not by itself
  keep an older month in the re-read, so a held Involve order bought before
  that window may get no next write. Run the admin page Conversions > Refresh
  from partner (superadmin) for each older month that still has held Involve
  orders. The AccessTrade, Optimise and Impact re-read runs only while
  `PARTNER_REREAD_OTHER_NETWORKS_ENABLED=1`, which is off by default, and
  then reads the last 4 months only; any other held order on those networks
  is credited only by that network's next notice for it.
- An off window can leave another hold's reason on a held order: a
  backdated postback can hold it as `predates_mint`, and an untagged order
  can be held as `unattributed_manual_link`. After the switch is back on,
  that reason stays until the order's next partner write takes it over.
  While the switch is on, a Release of that reason, or a claim attach of
  that untagged order, is refused with `programme_hold` for any order that
  carries `programme_cashback_held_at`, and nothing is written. The admin
  still offers that Release until the admin change (#3118 slice 2), and it
  answers `programme_hold`.
- While the switch is off, a reviewed release of another hold ends this
  hold on that order for good: a row with a release receipt is never held
  for the flag again, even after the switch goes back on. So does a
  claim attach that restores the order to approved, because an approved
  order is never moved back.

Count held orders by programme (read-only):

```js
db.conversions.aggregate([
  {
    $match: {
      conversion_status: "quarantined",
      flag_reason: "programme_cashback_not_allowed",
    },
  },
  {
    $group: {
      _id: { source: "$source", offer_id: "$offer_id" },
      orders: { $sum: 1 },
    },
  },
]);
```

## Rollback

A No left on any row the step 4 read lists still refuses something: on the
programme's own row, the programme and every card relinked onto it; on a
relinked card, that card (and, as step 4 says, the manual-link check, the
in-mint relink and the backup partner for the programme). Unset the flag on
every row the read lists, not only the one you flagged, including every row
of any card you flagged in step 4 (list them with the card read in step 4)
and any manual link you flagged in step 3. Run this once per row, with that
row's `_id`:

```js
db.offers.updateOne(
  { _id: ObjectId("<_id>") },
  { $unset: { cashback_allowed: "" } },
);
```

Unflagging the programme's own row lets the cards relinked onto it earn
again, except a card whose own row still says No.

While the hold switch is on, unflagging stops new holds at once, but orders
already held stay held until they are reviewed or the switch is turned off
(#3118 item 5).

## What flagging does not do

- Orders stored before the flag keep syncing to final and keep paying;
  flagging never reaches back (#3118 item 5). What happens to purchases made
  before the flag (for example the pending KOL conversions, #2874) is a
  separate owner decision. The dry run's purchase counts are the input for it.
- It does not switch the brand off in admin. Do that as well when the brand
  should disappear entirely.
- A mapped GoGoTrack merchant on the programme is still listed and still
  detected; its activation is refused (#3118 follow-up).
- A quest task already stored for the brand is hidden from the quest screens.
  While the hold switch is on, it stops paying for new purchases, because they
  are held (#3118 item 6). Points from orders credited before the flag stay.
