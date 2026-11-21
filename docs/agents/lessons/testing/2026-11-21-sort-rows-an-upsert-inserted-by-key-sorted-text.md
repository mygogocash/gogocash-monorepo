# Sort the rows an upsert inserted by their key-sorted text

- Lesson: `changedRowsIn` (`test-support/recorded-rows.ts`) breaks a tie between two inserted rows without an `_id` on the row as stored, and the server orders an upserted row's fields as it likes, so two such rows can swap places between runs although every value is the same. Re-sort each collection's changes by change and then by the row's text with its keys sorted, after the keys are sorted.
- Why: Two legacy image references journaled by one category save swapped places between a machine-zone record and a Los Angeles re-record (the replay diff: 12 lines out, 12 in); with the re-sort, every re-record of the three specs, in the machine zone and in Los Angeles, was byte-identical.
- Source: #6866 (#6402 Part 24c)
