# Include sort and fields for findAndModify in summarizeMongoCommand

- Lesson: `summarizeMongoCommand` (`recorded-service-call.ts:206-217`) omits `sort` and `fields` on `findAndModify`, making worker claim ordering such as `sort: { createdAt: 1, _id: 1 }` invisible in recordings; record them explicitly where order matters.
- Why: Reading `recorded-service-call.ts:206-217` during #6905 showed `findAndModify` `sort` and `fields` are dropped and needed for Part 5 recordings.
- Source: #6905 (6905-9ed5ad0.md), 23 Nov 2026
