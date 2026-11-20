# Give every member a users contract stores its own `id_firebase`

- Lesson: A port contract that stores members in a real `users` collection made with the schema's own indexes must give every member it seeds a distinct `id_firebase`. `UserSchema` declares `id_firebase` as `required` and `unique` with no `sparse` and no partial filter, so two members that lack it both index as null and the second insert fails with E11000. The in-memory fake has no index and passes. Seed with a helper such as `bare(n, fields)` that adds `id_firebase: synthetic-firebase-<n>` beside the fields under test.
- Why: #6402 Part 23a's contract stores bare members to pin that a field the member lacks is absent from a row. Reading `user.schema.ts` (the `id_firebase` prop and the sparse or partial unique indexes beside it) before the first MongoDB run caught it; only `id_firebase` is unique without a filter.
- Source: #6856 (#6402 Part 23a, `apps/api/src/admin/credit-scores/credit-scores.port.contract.ts`)
