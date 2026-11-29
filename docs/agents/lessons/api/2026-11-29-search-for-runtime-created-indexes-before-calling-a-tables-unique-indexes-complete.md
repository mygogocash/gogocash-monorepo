# Search for runtime-created indexes before calling a table's unique indexes complete

- Lesson: Before calling a table's unique indexes complete, search for indexes created at runtime (`collection.createIndex` in adapters and scripts), not only `Schema.index`.
- Why: `manual_offer_provider_identity_unique_v1` on `offers` lives in `involve-storage-index.mongo.adapter.ts`, outside the schema file (#7215).
- Source: #7215 (`notes/reviews/7215-a9e18bd.md`)
