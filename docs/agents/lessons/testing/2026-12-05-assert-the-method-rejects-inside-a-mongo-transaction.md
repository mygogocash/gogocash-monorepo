# Assert the method rejects, not only the run, inside a MongoDB transaction

- Lesson: In a port contract, a "rejects on a failing store" case for a method that takes a `TransactionToken` must check that the method's own promise rejected inside `TransactionPort.run`, not only that `run` rejected. Record the method's outcome inside the callback (push 'rejected' in a catch and rethrow), then assert `run` rejects AND the record is exactly `['rejected']`.
- Why: On a real replica set, a read or write that fails inside a transaction aborts it, so `run` rejects at commit even when the adapter swallows the error and answers `[]`, `null` or a named result such as `'stale'`. In #6405 Part 5, PR B, six mutants that turned the store error into an empty answer were killed by the in-memory leg and survived the MongoDB leg until the cases checked the method's answer (`expectMethodRejectsInRun` in `member-merge-write.port.contract.ts`).
- Source: #6405 Part 5, PR B
