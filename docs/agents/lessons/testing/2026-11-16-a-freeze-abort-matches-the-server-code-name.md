# A freeze abort matches the server code name

- Lesson: `replSetFreeze: 0` on a member that is already primary answers `NotSecondary`. Match `codeName`, not the driver's `MongoServerError` name, then prove a write. The runner's own failures use the same `codeName` field so they do not print as `Error`.
- Why: An abort that throws there tells the operator the way back failed while writes are already possible, and a missing URI looks the same as a refused step-down.
- Source: #6427
