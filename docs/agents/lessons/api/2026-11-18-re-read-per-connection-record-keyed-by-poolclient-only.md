# Re-read a per-connection record keyed by PoolClient only while the checkout is known to be the attempt's

- Lesson: Re-read a per-connection record keyed by PoolClient only while the checkout is known to be the attempt's: callback-style checkouts (pool.connect(cb), pool.query) are never re-armed by a promise-only connect wrapper.
- Why: After a run, a callback-style user's COMMIT that the server rolled back was rejected by the adapter's COMMIT check (#6725 re-check, probe Y2).
- Source: #6725 ([6725-60532c3])
