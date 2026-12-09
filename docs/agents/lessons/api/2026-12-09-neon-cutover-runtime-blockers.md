# Runtime blockers before flipping `DATA_STORE=postgres`

- Lesson: Having all feature ports and PG19 schemas pass unit tests is not sufficient for live cutover readiness — booting the full `AppModule` with `MONGO_URI` unreachable exposes shared infrastructure that still assumes MongoDB:
  1. `RateLimitSharedModule` (`mongo-rate-limit.store.ts`) failed closed on `rate_limit_hits` in Mongo; switched via `0064_rate_limit_hits.sql` + `PostgresRateLimitHitStore` + `PG_EXPIRY_RULES`.
  2. `QuestProvisionalScoreStartupGuard` ran Mongo `hello` & index assertions on boot when `QUEST_PROVISIONAL_SCORE_MODE != 'off'`; branched on `DATA_STORE=postgres` to verify the 5 Postgres tables instead.
  3. `GET /health/ready` (`AppController`) only pinged Mongo; branched on `DATA_STORE=postgres` to ping `POSTGRES_POOL` (`SELECT 1`).
  4. Unwrapped `mongoSessionOf(tx)` bridges (`PolicyIntegrityFenceService`, `CategoryIntegrityService`, `PolicyMediaWriteService`, `QuestTaskStateInspectorService`, `member-merge-write.ts`) and `mongoTokenFor(session)` threw `TypeError('not a MongoDB transaction token')` when handed Postgres `TransactionToken`s; guarding with `isMongoTransactionToken` / `isTransactionToken` preserves Postgres transactions cleanly without modifying founder-locked callers.
  5. `OfferStoragePort` and `InvolveStorageIndexPort` still invoked Mongo `createIndex` at boot; added Postgres no-op adapters routed by `DATA_STORE`.
  6. `MongooseModule.forRoot(MONGO_URI, { lazyConnection: true })` still dials MongoDB asynchronously at boot and emits `MongoServerSelectionError` when MongoDB is unreachable; `AppMongooseConnectionModule.forRoot()` returns a zero-argument dormant connection (`mongoose.createConnection()`, `autoIndex: false`) when `DATA_STORE=postgres` so all `MongooseModule.forFeature(...)` tokens resolve without opening any Mongo sockets or requiring `MONGO_URI`.
- Why: Without closing these 6 runtime gaps and pinning full `AppModule` boot against PG19 with `MONGO_URI` unset, switching `DATA_STORE=postgres` would cause boot failures, background `MongoServerSelectionError` crashes, or 500s once MongoDB is frozen or retired.
- Source: #6424 / #6439 / #6440
