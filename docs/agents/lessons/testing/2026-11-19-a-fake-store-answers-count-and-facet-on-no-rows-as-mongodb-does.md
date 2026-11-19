# A fake store answers `$count` and `$facet` on no rows as MongoDB does

- Lesson: MongoDB's `$count` answers no document at all when no row reaches it, and `$facet` answers exactly one document, each facet an empty array, even on an empty collection. A fake store must do both, and a count port must turn a missing row into 0 (`Math.trunc(Number(row?.threads) || 0)`). Pin "a zero count answers 0" in the store-neutral contract on an empty store and on a filter that keeps nothing, on the fake and on real MongoDB, so an adapter that answers the stored field unmapped fails by name.
- Why: #6468 Part 7b taught `testing/fake-support-inbox-list-store.ts` `$count`, `$group` and `$facet` for the side-menu counts. The mutants that answer `row?.threads` without the mapping (C07 for one count, S17 for the searched counts) answer `undefined` for an empty count, and they die on the contract's zero-count tests only because the fake answers no row where MongoDB does.
- Source: #6468 Part 7b
