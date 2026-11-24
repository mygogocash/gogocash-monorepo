# Sort keys recursively on output.value when recording upserted lean() rows

- Lesson: Sort keys recursively on `output.value` in `*.recorded.mongo.spec.ts` when a step returns upserted `lean()` rows from MongoDB.
- Why: Re-recording steps 01 to 03 on `main` in #6773 produced key-order-only `diff -ru` noise despite identical parsed JSON values.
- Source: #6773 (6773-15fc560-firstpass.md), 23 Nov 2026
