# Assert a swallowed hold stored error before checking later resolution state

- Lesson: When a test hold runs inside a read whose errors the service swallows, assert the hold stored error (such as `expect(holdFailure).toBeUndefined()`) before later outcome assertions.
- Why: Mutants removing the signal then fail immediately with the real timeout cause (`"No signal after 3000 ms"` on `#6807` R1 and M3) rather than at a later `"resolved"` check.
- Source: #6807 (6807-645b496)
