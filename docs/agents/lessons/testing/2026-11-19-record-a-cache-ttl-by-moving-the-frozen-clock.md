# Record a service cache's TTL by moving the recorded app's frozen clock

- Lesson: To record a service-side cache (a miss, a hit, an expiry, a failure that is not cached), move the frozen Date past the TTL with `jest.setSystemTime` between recorded steps, in a `describe` of its own so its app, and so its cache, starts empty. The store of `CacheModule.register()` (keyv) compares `Date.now()` with each entry's expiry, and the recorded app fakes Date only.
- Why: the top-brands conversion ranking is cached for 10 minutes under one global key, so its aggregate runs once per app and no earlier recording held it. Steps 01 (miss), 02 (hit), 12 (expired), 13 and 14 (a failed ranking is not cached) and 15 and 16 (an empty ranking is cached) pin the caching behaviour across the move (`offer-public-cms-top-brands/`).
- Source: #6463 Part 8
