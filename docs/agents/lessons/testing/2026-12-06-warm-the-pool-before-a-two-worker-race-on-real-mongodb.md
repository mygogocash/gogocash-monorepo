# Warm the pool before a two-worker race case on real MongoDB

- Lesson: Before a port contract's two-worker race case, run two reads at once (one on each store) so the driver opens a second connection, then race several rounds on distinct keys and assert one record per key and the answers `{recorded, kept}` in each round. Prove the case with a mutant that drops the unique key on the real leg.
- Why: On #7845 the race case was the first concurrent pair on a cold pool, and the driver ran the two upserts one after the other, so the case passed with the unique key never built (mutant A04). After a warm-up and over several rounds, the same mutant leaves two records for a key and the case fails on real MongoDB.
- Source: #7845 fix round 1
