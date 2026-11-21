# Probe a moved date bound at one millisecond either side

- Lesson: To check a moved `$gt: new Date()` read, resolve the service through the real port provider over a stub model that evaluates the filter, and run it under jest fake timers at the expiry minus 1 ms, at the expiry, and plus 1 ms, on main and on the head, with a control mutant that reads the time 1 ms early.
- Why: On #6836 the PR's CI time test is a real-clock window and kills a 1 ms shift only by chance.
- Source: #6836 (date bound), 21 Nov 2026
