# Affiliate catalogue helpers delegate to Mongo adapter

- Lesson: Record store calls on `catalogue-visibility` and `cap-currency-guard` in `affiliate-catalogue.recorded.mongo.spec.ts` before PR B moves every `.find` / `.updateOne` into `affiliate-catalogue.mongo.adapter.ts` with unchanged helper signatures; on hide failure steps capture `offerUpdateMany` at model init and restore spies in each step and in `seedHideWorld`.
- Why: Recordings pin behaviour before the port; review at `796270f` showed steps 14–15 failed the first write when step 13's spy leaked (A41/A42); lint lists direct model calls behind the layer while `involve.service.ts` stays untouched.
- Source: #6895 Fix round 1, #6398 Part 7a