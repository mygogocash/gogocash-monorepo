# Give gototrack recorded steps a 2099 clock so TTL collections stay alive

- Lesson: For `gototrack.recorded.mongo.spec.ts`, set `STEP_CLOCK` to `2099-11-15T05:00:00.000Z` and call `jest.setSystemTime(STEP_CLOCK)` at the start of every `beforeEach` and standalone rate-limit `it` blocks. Seed `expires_at` with `FAR_EXPIRY` (`2100-06-01`) so a long-lived mongod's TTL sweeper never deletes rate-limit buckets, manual activation rows, or seeded detections between record and replay.
- Why: Review round 1 on #6890 showed flapping step 39 and timeline steps when `expireAfterSeconds: 0` rows were already past the real wall clock while the harness froze 2026-11-15. This mirrors #6846 / `policy.recorded.mongo.spec.ts` (`clockStep * 100`).
- Source: #6890 fix round 1 (F9)