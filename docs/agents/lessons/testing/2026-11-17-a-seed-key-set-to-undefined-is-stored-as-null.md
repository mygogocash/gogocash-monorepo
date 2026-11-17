# A seed key set to undefined is stored as null, not left out

- Lesson: When a recorded spec seeds a legacy row that lacks a field, build the row without the key, or strip `undefined` values before `insertMany`. Never write `{ destination_hash: undefined }`.
- Why: The driver serializes an `undefined` field as `null`, which is a stored field. A filter such as `destination_hash: { $exists: false }` then misses the row, so a "legacy row without a hash" step silently records the path for a row production never had. #6465 Part 2 strips undefined keys in its one `insert` helper, so a scenario can say `destination_hash: undefined` and mean "the row has no such field".
- Source: #6465 Part 2 (`apps/api/src/involve/involve-mint.recorded.mongo.spec.ts`, `Seeds.insert`)
