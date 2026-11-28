# Bind a retention cutoff from the application clock

- Lesson: When a Postgres read skips rows older than a retention window, bind the cutoff from `Date.now()` as a `timestamptz` (the schema's retention constant, times 1000). Freeze `Date` in that spec's `beforeEach` with the same `doNotFake` list as `freezeDate`. A SQL `now() - interval` stays on the database clock, which `jest.useFakeTimers` does not move, so fixed-date fixtures pass until they age out and then fail with no code change.
- Why: The partner-order-notice adapter measured 365 days with `now()`. Its fixtures are dated 9 to 16 Nov 2026, so the contract and parity specs would have gone red on 10 Nov 2027 and the recorded spec on 15 Nov 2027. CI runs none of those specs.
- Source: #7193
