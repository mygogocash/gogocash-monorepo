# Send non-default values for every field in an insert read-back contract

- Lesson: In port insert read-back tests, pass values that differ from each field's Mongoose schema default (adding a second insert if needed).
- Why: On #6921, passing `cap_reached: false` and `cap_reason: null` matched the schema defaults, so dropping both on insert (P5) passed the contract and e2e suite on MongoDB.
- Source: #6921 (`notes/reviews/6921-2c5f9b1.md`)
