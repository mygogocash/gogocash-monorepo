# Pin a matched-count answer with the clock at the stored updatedAt

- Lesson: On a model with `timestamps: true`, Mongoose adds `$set: { updatedAt: <now> }` to every `updateOne`. On MongoDB a matched update then always modifies the row, so a contract test for an update that changes nothing cannot tell `matchedCount` from `modifiedCount`. Fake only `Date` at an instant (`jest.useFakeTimers` with every timer in `doNotFake`), store the row with `updatedAt` at that instant, and assert the method's answer. The update then changes no value, and only `matchedCount` says that the row exists.
- Why: In #6910, mutant E5 (`holdThread` answers `modifiedCount > 0`) passed the MongoDB send contract after the contract asserted the hold's answer. It failed there only when the test froze the clock at the stored `updatedAt`, as recorded step 57 already did.
- Source: #6910
