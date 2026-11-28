# Set updatePipeline: true on pipeline-update mutants in Mongoose 9

- Lesson: When mutating a standard update into an aggregation-pipeline update array (`$inc` swapped for `$set` with `$add`), pass `updatePipeline: true` in the update options.
- Why: Mongoose 9 refuses array pipeline updates unless `updatePipeline: true` is set, causing mutant `M37` on `#7105` to crash with a `MongooseError` on every step instead of testing the logic.
- Source: #7105 (`notes/reviews/7105-3abd7ec.md`)
