# An assertion inside a run only rejects the run

- Lesson: A contract test that calls a port method inside `TransactionPort.run` and asks for a rejection cannot check "does not throw at once" with an `expect` inside the run: the failed assertion is thrown out of `fn`, `run` rejects with it, and `rejects.toBeDefined()` passes. Note the throw in a variable inside the run (`try { return call() } catch (e) { note.atOnce = true; throw e }`) and assert the note after the run.
- Why: #6402 Part 43's first RED run left 9 of 134 contract tests green against a stub whose methods throw at once: the three in-run "rejects an id that cannot be one" tests and the six in-run "a store that is down" tests. With the note read after the run, all 134 fail against the stub, and all 134 pass on the adapter.
- Source: #6402 Part 43 (`apps/api/src/admin/admin-offer-save.port.contract.ts`, `noteThrowAtOnce`)
