# Assert store.calls equals [] on "reads nothing" port tests in the CI leg

- Lesson: A port test titled "reads nothing" must assert the call log (`expect(store.calls).toEqual([])`) on the CI leg rather than checking the return value alone.
- Why: When a pure decision re-filters rows in memory, a dropped guard that reads the whole collection still returns the same answer on the CI leg (`#7126` `A6` survived fake, MongoDB, and recorded legs; `A3` died only on nightly recordings).
- Source: #7126 (`notes/reviews/7126-c1a5019.md`)
