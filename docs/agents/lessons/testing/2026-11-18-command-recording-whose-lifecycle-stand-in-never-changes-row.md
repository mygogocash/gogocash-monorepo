# A command recording whose lifecycle stand-in never changes a row cannot show that a write comes before the re-ingest

- Lesson: A command recording whose lifecycle stand-in never changes a row cannot show that a write comes before the re-ingest; pin that order in CI (invocationCallOrder, or a failure at the write with no ingest after it) or give the stand-in the fold.
- Why: #6776 review: R1 (the paid word moved after upsertConversion) passed all 60 MongoDB tests and died only to two CI service tests.
- Source: #6776 ([6776-56f94d6])
