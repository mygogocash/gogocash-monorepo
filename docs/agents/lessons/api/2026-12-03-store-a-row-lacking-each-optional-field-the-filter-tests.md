# Store a row lacking each optional field the filter tests

- Lesson: In a shared port contract, for every optional field a row filter tests by equality, store a row that lacks it, once with the key absent and once with the value null, alone in its ledger, and expect the answer of "no match" (`'unmatched'` or `null`) with the row unchanged. A mock that asserts the query shape does not bind the next store.
- Why: #7417's three ledger methods filter on `provider_message_id`, which is optional and sparse-indexed, and every contract row carried it. A filter that also matched a missing or null id (`$in: [id, null]`, or SQL `OR provider_message_id IS NULL`) passed the fake and all five MongoDB specs and died only to mock query-shape assertions. It would have written a bounce onto an unrelated member's row and marked that member's address.
- Source: #7417
