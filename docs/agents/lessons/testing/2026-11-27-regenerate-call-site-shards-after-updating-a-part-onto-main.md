# Regenerate the call-site shards after updating a Part onto main

- Lesson: After a migration Part is updated onto a main that keeps one call-site shard per source file, run `npm run audit:call-sites -w gogocash-api -- --totals` again and commit what it writes. The merge is clean, but the moved file has no shard and the old file's shard still counts its calls until the generator writes the one and drops the other.
- Why: On #6891 the stack merged with no conflict under `docs/migration`, yet CI shard 1/3 failed 7 inventory assertions (missing, extra and stale shard, module sums) on the merge ref. The regeneration wrote the adapter's shard (15 moved calls) and dropped the service's (19 calls).
- Source: #6891 fix round 2
