# A `$lookup` `$expr` join pairs two rows that both lack the key

- Lesson: An `$expr` equality between a field and a `let` variable (`{ $eq: ['$offer_id', '$$oid'] }`) is true when the key is missing on BOTH rows, so an outer row with no key joins the first joined row that also has none. A port to SQL (`NULL = NULL` is not true) or to a JavaScript map keyed by the value drops that row. When recording or moving such a join, store an outer row with no key and a joined row with no key, and keep the pair in the recording.
- Why: In `GET /admin/get-deep-link-list`, link 10 (no `offer_id`) joins offer 13 (no `offer_id`) and is answered to head office, Thai and region callers (steps 100, 300 and 303 of the new recorded spec), while every link whose `offer_id` has no offer is dropped.
- Source: #6865 (step 2, `apps/api/src/admin/admin-deep-link-list.recorded.mongo.spec.ts`)
