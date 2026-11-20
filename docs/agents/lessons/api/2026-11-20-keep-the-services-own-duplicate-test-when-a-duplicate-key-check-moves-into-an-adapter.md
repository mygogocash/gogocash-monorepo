# Keep the service's own duplicate test when a duplicate-key check moves into an adapter

- Lesson: Before swapping a service's hand-written duplicate check for the shared `isMongoDuplicateKey`, compare what each reads. The shared helper also takes code 11001 and a duplicate inside `writeErrors`; a check that read `error.code === 11000` alone answered both of those as an ordinary store failure. Move the service's exact predicate into the adapter, and pin the cases that differ (11001, a text code, a `writeErrors` entry) in the adapter's command spec as "rethrown unchanged".
- Why: #6465 Part 6 moved the cache insert's 11000 check into `MongoInvolveClickWriteAdapter`. With the wider helper a legacy 11001 would have started a winner lookup where main answers 503 "Affiliate cache completion is temporarily unavailable". A move changes where a query lives, never what the caller sees.
- Source: #6465 (Part 6)
