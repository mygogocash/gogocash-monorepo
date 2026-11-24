# A sync-throw test must handle the read's promise before it asserts

- Lesson: When a CI test pins that a port read throws at once (`expect(() => port.read()).toThrow(error)`), an `async` mutant returns a rejected promise instead, and nothing handles it: the unhandled rejection crashes the jest worker ("Jest worker encountered 4 child process exceptions"), and the run shows a suite error, not a named kill. Call the read inside `try`, attach `.catch(() => undefined)` to any promise it returned, then assert on what was thrown. Moving the `.catch` after a failing `toThrow` does not help: the assertion throws first.
- Why: The four `async` mutants of the member summary and palette lookup reads (MS23, MS24, LK24, LK25) were SUITE_ERROR twice; with the handler attached before `expect(thrown).toBe(error)`, each failed its named test.
- Source: #6402 Part 6 (`member-summary.mongo.adapter.spec.ts`, `admin-lookup.mongo.adapter.spec.ts`)
