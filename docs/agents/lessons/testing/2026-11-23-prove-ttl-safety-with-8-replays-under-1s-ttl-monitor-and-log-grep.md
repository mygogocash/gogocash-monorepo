# Prove recorded TTL safety with 8 replays on a 1s-sweep mongod and log grep

- Lesson: When a recorded spec creates a TTL index, replay it 8 times on a private `mongod` started with `--setParameter ttlMonitorSleepSecs=1`, grep the `mongod` log for the TTL index name (absent if never built), and check slice-level TTL indexes such as sparse `ttl_admin_activity_read_event`.
- Why: A default `mongod` sweeps TTL indexes only after 60 seconds, hiding TTL deletions in one-shot `test:mongo` runs that failed steps 11, 15, 30, 38, and 39 in #6890 and surfaced sparse activity index behavior in #6893.
- Source: #6890, #6893 (6890-14e96e0.md, 6893-1052c0b.md), 23 Nov 2026
