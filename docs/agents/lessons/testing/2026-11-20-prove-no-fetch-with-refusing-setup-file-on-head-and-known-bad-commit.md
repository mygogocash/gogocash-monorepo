# Prove zero fetch calls with a refusing setupFilesAfterEnv guard on head and bad commit

- Lesson: Run new or changed unit specs under `jest --setupFilesAfterEnv` with a scratch guard that records and refuses `fetch`, plus a non-loopback `net.Socket.prototype.connect` recorder, on both the fixed head and a known-bad commit (expecting 0 vs 1).
- Why: A bare zero-requests result cannot prove the guard works, `src/involve` opens 37 loopback sockets during in-process HTTP tests, and #6811's unfixed spec made a live FX fetch.
- Source: #6811 (6811-2d27a10, 6811-9efa0d7-r2)
