# Probe a policy service against main's copy with one warm fence and a frozen clock

- Lesson: When a probe drives main's copy of a policy service and the moved one through the same steps and compares the driver commands, build one `PolicyIntegrityFenceService`, call `assertReady()` once before the steps, and share it; freeze `Date` with fake timers that leave the real timers alone; sort each row's keys and label server-made ids. Then any difference left is the move's.
- Why: On #6462 Part 6 the first probe reported 15 of 20 steps as different, and none was the move: a fresh fence lists nine collections' indexes in parallel in a different order each time, leases and `updatedAt` came from the live clock, and the server orders an upserted registry row's fields as it likes. With those three fixed, all 20 steps matched.
- Source: #6462 Part 6
