# Print seeded row fields through a second connection to prove raw rows lack omitted fields

- Lesson: After seeding a raw missing-field row with `collection.insertOne`, print the stored document's field names through a second MongoDB connection to prove the seeded row lacks the omitted field.
- Why: Reading after-rows alone cannot prove a row lacked a field before the call when the step's own `$set` writes that field (such as `partner_availability` in `#6895` steps `..2d` and `..2e`).
- Source: #6895 (`notes/reviews/6895-6752301-mythos.md`)
