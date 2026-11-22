# Affiliate lifecycle services delegate store calls to one mongo adapter

- Lesson: When backup-partner, affiliate-tracking, catalogue-auto-return, and programme-auto-live still inject Offer/Brand models, move every lifecycle `.find` / `.updateOne` into `affiliate-lifecycle.mongo.adapter.ts`, then switch constructors to `AffiliateLifecyclePort` on the move PR. Unit specs can keep mocking models via `lifecycleAdapterFromModels`.
- Why: Recordings replay unchanged store commands; the port registers the adapter without touching `involve.service.ts` or `optimise.mongo.adapter.ts`.
- Source: #6398 Part 7b