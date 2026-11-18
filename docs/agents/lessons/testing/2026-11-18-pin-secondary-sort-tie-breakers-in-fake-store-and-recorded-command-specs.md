# Pin secondary sort tie-breakers in fake-store and recorded-command specs, not only on real MongoDB

- Lesson: When a query's sort keys match a prefix of a compound index that ends in the tie-breaker key, dropping the secondary sort tie-breaker is an equivalent mutant on real MongoDB because the index scan already returns rows in tie-break order; kill the mutant with the indexless fake-store contract or the recorded exact-command spec.
- Why: On `#6753` mutant `A15` (`{ retain_until: 1 }` for `{ retain_until: 1, _id: 1 }`) and on `#6755` (`OfferSchema` compound indexes `{ offer_name_display: 1, offer_name: 1 }` and `{ extra_point: -1, offer_name: 1, _id: 1 }`), dropping the tie-breaker survived the real-MongoDB contracts and died in the fake and recorded-command specs.
- Source: #6753 ([6753-c01e018]), #6755 ([6755-09d0ab4])
