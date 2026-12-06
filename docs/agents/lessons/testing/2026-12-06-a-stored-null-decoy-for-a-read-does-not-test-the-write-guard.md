# A stored-null decoy seeded for a read does not test the write that guards on the same field

- Lesson: When a port write is guarded on a field being absent (`{ field: { $exists: false } }`), send that write to a row that stores the field as `null` in a refusal case, and assert the answer and the unchanged row, even when the shared world already seeds that row as a decoy for the read. A decoy covers only the methods the contract calls on it.
- Why: On #8031 the world seeded `KEYED_NULL` (`order_number_keys: null`) and `unkeyedRows` met it, but `keyOnce` was never sent to it. The guard written as `{ _id: id, order_number_keys: null }` (mutant M09) passed both contract legs and PR A's replay by answer; one `keyOnce(KEYED_NULL, ...)` line in the refusal case made it fail on both legs with "Expected: false, Received: true". The general rule for presence fences is in `2026-12-02-seed-a-stored-null-and-a-missing-field-separately-for-a-presence-fence.md`.
- Source: #8031
