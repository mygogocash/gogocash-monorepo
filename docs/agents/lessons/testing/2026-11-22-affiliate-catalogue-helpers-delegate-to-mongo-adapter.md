# Affiliate catalogue helpers delegate to Mongo adapter

- Lesson: Record store calls on `catalogue-visibility` and `cap-currency-guard` in `affiliate-catalogue.recorded.mongo.spec.ts` before PR B moves them behind `MongoAffiliateLifecycleAdapter`, and mock failures with a native `updateMany` captured at model init plus spy restore in every step and in `seedHideWorld`.
- Why: PR #6895 review at `796270f` showed hide steps 14–15 failed on the first write when step 13's spy leaked; mutants A41/A42 survived.
- Source: #6895 Fix round 1 (#6398 Part 7a)