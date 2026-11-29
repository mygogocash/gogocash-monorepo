# Mutate each caller's hand-off of an optional port to undefined

- Lesson: When a helper takes its port as an optional argument, mutate each caller's hand-off to `undefined`; a caller whose DI spec skips that path survives silently.
- Why: On #6896 the Optimise adapter could drop the port from `reportHeldCapCurrencies` and every test passed, on main and at the head.
- Source: #6896 (`notes/reviews/6896-378549a.md`)
