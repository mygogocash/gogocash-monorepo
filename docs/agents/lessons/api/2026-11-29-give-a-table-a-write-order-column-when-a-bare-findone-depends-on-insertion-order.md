# Give a table a write-order column when a reader's bare findOne() depends on insertion order

- Lesson: Before a DDL slice states how a bare `findOne()` picks among several rows, grep every reader contract for a seed that stores a lower id after a higher one; MongoDB answers natural (insertion) order, so the table needs a write-order identity column, as 0014 to 0016 on main have.
- Why: The #6420 addendum's lowest-id rule, built as stated in #7212, cannot answer `admin-offer-review.port.contract.ts:862-873`.
- Source: #7212 (`notes/reviews/7212-4bd6cc1.md`)
