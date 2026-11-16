# Production Mongo has no secondary

- Lesson: Do not send a production read with `readPreference: 'secondary'`. The set has one host and zero passives, so say a heavy read will use the primary.
- Why: Checked on 14 and 16 Nov 2026 from the production API container: `hello` reported 1 host and 0 passives, and a strict secondary read raised `MongooseServerSelectionError` after 15000 ms, before any scan. A note that said the #6358 count was read from a secondary was not literal.
- Source: #6358
