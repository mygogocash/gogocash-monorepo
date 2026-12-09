# An un-awaited rejection crashes the Jest worker

- Lesson: In the api's Jest (30.5.2, Node 26), a promise that a test starts but does not await, and that rejects after the test ends, fails no test: it crashes the worker process. Jest starts a new worker and runs the file again, four runs in all, then reports "Jest worker encountered 4 child process exceptions, exceeding retry limit" with 0 tests and no test named. Await every call that can reject, so the failure lands on the test that made the call. When a suite fails with that worker error, look for a promise that a test does not await.
- Why: Two mutants made a point controller method and a withdraw controller method return a rejected promise. On main's specs, which did not await those calls, both suites failed to run and reported 0 of their 133 tests. With the calls awaited, the two tests that made them failed with the mutant's error, and the other 131 passed.
- Source: #7420 (Part 5b, area 3)
