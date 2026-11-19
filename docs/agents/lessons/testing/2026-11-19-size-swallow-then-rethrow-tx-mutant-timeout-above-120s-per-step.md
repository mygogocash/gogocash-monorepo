# Set swallow-then-rethrow transaction mutant timeouts above 120 s per refused step

- Lesson: Give a swallow-then-rethrow mutant of a transaction write a timeout longer than 120 s multiplied by the number of recorded steps that refuse that write.
- Why: Swallowing a store refusal inside `withTransaction` aborts the transaction so the driver retries for up to 120 s per step (`OWN-SWRT-1` on `#6797` took 245 s across two refused steps before failing the epoch check).
- Source: #6797 (6797-b286e1d)
