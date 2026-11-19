# Settle a list of failing calls together, or one rejects with no handler

- Lesson: In a never-logged test that fires several calls expected to fail, settle them with `await Promise.allSettled([...])` and assert every status is `rejected`. Building the array and then `for (const call of calls) await call.catch(...)` attaches each handler only when the loop reaches it, so a call that fails at once (a malformed id, thrown before any read) rejects while an earlier one is still awaited, and Jest fails the test on the unhandled rejection.
- Why: In #6468 Part 7a the contract's logging test passed on the in-memory store and failed on the real replica set, where the broken port's reads took longer than the malformed-id call. Part 6's contract has the same loop and is green only because its calls fail in order.
- Source: #6468 Part 7a
