# A service that caches on Date.now() needs step clocks that only rise

- Lesson: `PolicyIntegrityFenceService.assertReady` keeps its answer for 10 s of `Date.now()`. With a per-step frozen clock (base plus the step number in minutes), a step declared after a step with a HIGHER number sees a negative age, takes the cached answer, and sends fewer commands than when it runs alone. Make the step runner refuse a number that does not rise, rather than reaching into the service's private cache.
- Why: The category routes' kit runs the readiness check on every enforced save; with rising numbers every step starts with a stale answer, so a step narrowed with `-t` and the same step in the full file record the same commands.
- Source: #6866 (#6402 Part 24c)
