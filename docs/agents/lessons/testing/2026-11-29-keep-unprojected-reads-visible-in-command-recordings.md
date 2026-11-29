# Keep unprojected service reads visible in command recordings

- Lesson: Match the row snapshot by its empty filter and ascending ID sort when excluding it from a command recording. Check that an added unprojected service read fails replay.
- Why: The brand countries recorder filtered out every find without a projection, so extra reads from both the save and backfill went undetected. The narrower filter excludes the recorder's snapshots and exposes those extra queries.
- Source: #7252 (fix round 1, L1)
