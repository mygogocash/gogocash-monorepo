# #3108 — remaining hold-path removals (out of this PR)

This PR ships the highest-leverage slice: **persist team decisions across
re-reads**, harden the held screen into **Unclaimed / to check**, and leave
**attach-member** to [#3103](https://github.com/mygogocash/gogocash-monorepo/issues/3103)
/ [PR #3334](https://github.com/mygogocash/gogocash-monorepo/pull/3334).

Owner decision (2 Oct 2026): no order may leave the flow. Prevent each hold at
the source; only untagged / unowned orders stay on the team Unclaimed list.

| Hold reason | Prevention (still open) | Notes |
| --- | --- | --- |
| `unmatched_attribution` | Secured member tag on every link (#3109); accept a valid secured tag even if the mint row is missing | Release honor in this PR stops re-quarantine after a reviewed release |
| `unattributed_manual_link` | Same tag work; Unclaimed list + claim-attach (#3103 / #3334) | List API expanded here; attach action is #3334 |
| `activation_receipt_unresolved` | GoGoTrack / GoGoLink frozen ("Soon"); tap ID gets its own slot so `aff_sub2` is never misread (#3109) | Do not unfreeze until main flow works |
| `amount_out_of_range` | Keep Pending; show amount when partner corrects; alert team | Do not quarantine forever |
| `merchant_order_identity_conflict` / `canonical_dedupe_conflict` / `legacy_dedupe_conflict` | One order key = partner + shop + order number + partner item/record id; exact repeats merge; multi-item ≠ duplicate | Related: #3093 identity fence |
| `immutable_attribution_conflict` / `immutable_datetime_conversion_conflict` / `provider_version_payload_conflict` | Follow the partner (it owns the money), keep history; member tag never changes | Alert team; stay Pending |
| `concurrent_write_conflict` | Automatic retry | No admin surface |
| `conversion_pricing_deferred` | Save + keep Pending; price when FX returns (#3097) | Separate PR |
| `guest` / `unattributed_guest_click` | Cannot happen once Shop Now forces sign-in | Guest volume today is expected anonymous traffic |

## Explicitly not in this PR

- Removing or rewriting each quarantine reason at the source (table above).
- Customer wallet "Pending review" UX (#3095 / PR #3336).
- Claim-attach admin write path + Lazada cohort script (#3103 / PR #3334).
- Admin screen chrome rename (Conversion management → Unclaimed) — Phase 2
  screen block; API already returns `list_kind: 'unclaimed'` and exposes
  `GET /admin/money-operations/unclaimed-conversions`.

Refs #3108
Refs #3273
