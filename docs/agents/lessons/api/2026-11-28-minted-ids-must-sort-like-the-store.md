# A minted id has to sort like the store's own

- Lesson: When a contract helper reads stored rows back ordered by id, an adapter's minted ids have to sort like that store's own ids. A MongoDB ObjectId starts with the current time in seconds, so a PostgreSQL id minted as 12 random bytes sorts before a fixture id about two thirds of the time and fails the test only on those runs. Mint the seconds, then random bytes, and do not call `new Types.ObjectId()` when a later audit row must take the counter a recording pinned.
- Why: On #6417 Part 4b, `importBlacklist` used `randomBytes(12)`. `stored()` sorts by id. The shared contract seeds `6425b2...` and then asserts that row is still first. `npm run test:pg` failed that one test on about 65% of runs, in both time zones, and CI does not run `test:pg`.
- Source: #7188
