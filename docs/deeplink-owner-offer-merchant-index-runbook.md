# Deeplink owner/offer/merchant index rollout (#1466)

`deeplink_owner_offer_merchant_v1` is a non-unique, non-partial index on
`deeplinks { user_id: 1, offer_id: 1, merchant_id: 1 }`. It supports the
existing predicates used by `hasIssuedMint`, `findLegacyGeneralDestination`,
and the Involve Xtra click upsert. It does not change attribution behaviour.

## Controlled window

1. Announce the production window and the rollback owner.
2. Run the default dry-run command against the intended target and retain the
   sanitized target plus index readback in the change record. Do not print the
   Mongo URI or environment values. A `blocked` result means the collection has
   a non-simple default collation that the proposed index would inherit; the
   migration exits before creating anything and requires a separate reviewed
   index plan.
3. Capture `deeplinks` collection size and `explain("executionStats")` for
   each of the three exact predicates before applying.
4. Apply only after the target name has been independently confirmed:

   ```sh
   npm run migrate:deeplink-owner-offer-merchant-index -- --apply \
     --confirm-target=<hosts>/<database> --confirm-rollback-plan
   ```

5. Read back the named index. Re-run the three explains and record the named
   `IXSCAN` from each selected `winningPlan`/winning execution stage (never a
   `rejectedPlans` candidate), `totalDocsExamined`, and p95 latency
   before/after. The apply window is not complete without all three selected
   IXSCAN receipts and p95 comparison.

## Rollback

If the post-index receipt shows regression, announce the rollback, pause the
window, and run this _only against the confirmed target_:

```javascript
db.deeplinks.dropIndex("deeplink_owner_offer_merchant_v1");
```

Then read back `db.deeplinks.getIndexes()` and capture the three explains
again. Do not use rollback to address an attribution defect: this migration
does not change predicates, and any such defect is a separate incident.
