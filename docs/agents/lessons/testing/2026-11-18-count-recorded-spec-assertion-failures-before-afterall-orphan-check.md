# Count a recorded spec mutant as killed when a test assertion fails before the afterAll orphan check

- Lesson: When a mutant in a recorded spec causes an early test failure, the suite also prints `Test suite failed to run` from the `afterAll` unreplayed-recordings orphan check; read the named failing tests above it and count the mutant as killed whenever a real test assertion failed, marking a run invalid only when `Test suite failed to run` stands alone.
- Why: On `#6660` the first mutant classifier marked 20 genuine real-MongoDB kills `INVALID`, and on `#6773` 10 of 14 killed runs carried the `afterAll` orphan error alongside the failing test assertions.
- Source: #6660 ([6660-5b2f424]), #6773 ([6773-15fc560-firstpass])
