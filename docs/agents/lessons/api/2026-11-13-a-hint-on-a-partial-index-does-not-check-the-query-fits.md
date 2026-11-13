# A hint on a partial index does not check that the query fits it: prove eligibility with the planner unhinted

- Lesson: To show a query can use a partial index, run `explain()` on the same filter with no hint. With the partial filter's term in the query the winning plan names the index; without the term it is a `COLLSCAN`. Keep the term in the query, and keep the hint beside it so a missing index fails with an error instead of scanning, but do not expect the hint to refuse a query outside the partial filter.
- Why: In #2229 a spec expected a hinted link read without the `mycashback_linked_ids.0` term to fail against `uniq_user_mycashback_linked_id`. A real replica set ran it: a hint forces the index whether or not the query fits it. Only the planner's own choice proves the term is needed.
- Source: #2229 (`minimise-usermycashbacks.mongo.spec.ts`)
