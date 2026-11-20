# A compound sparse unique index gives a recording a real duplicate key through a stored null

- Lesson: A sparse compound index leaves a row out only when EVERY indexed field is missing. So the sparse unique `{ target: 1, market: 1 }` indexes a page banner that has a `target` and no `market` as `market: null`, and a stored `market: null` already holds that slot. A lookup for `{ target, market: { $exists: false } }` does not see the null row, and the upsert that follows meets a real E11000. Seed such a row to record a duplicate-key path (and the cleanup its catch runs) without a hand-built error.
- Why: In #6402 Part 24b, step 318 records the page banner save's 500 and the deletion of its staged upload from a real duplicate key. The schema comment says sparse keeps untagged rows off the index, which holds only for the single-field home banner index `{ market: 1 }`.
- Source: #6859 (#6402 Part 24b)
