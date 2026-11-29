# Seed missing-field contract rows via model.collection.insertMany, never Model.insertMany

- Lesson: In a MongoDB contract harness, insert rows meant to lack schema-defaulted fields through the raw driver (`model.collection.insertMany`), never `Model.insertMany`.
- Why: `Model.insertMany` populates schema defaults (such as `countryCodes: []`), so `#7123`'s harness could not store a missing-field row and the skip-missing mutant on `$addToSet` survived 12 of 12.
- Source: #7123 (`notes/reviews/7123-88196d0.md`)
