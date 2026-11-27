# A real driver session opens a transaction without a server, so a unit spec needs no session cast

- Lesson: In a CI spec that needs a live MongoDB token (`mongoTokenFor`), make the session with `new mongo.MongoClient('mongodb://127.0.0.1:9').startSession()` and `session.startTransaction()`: no server is reached, the transaction is active, and the adapter's chain receives a real `ClientSession` that `toBe(session)` can pin. End the session after each test and close the client after the file. It replaces `{ transaction: { isActive: true } } as unknown as ClientSession`.
- Why: The Part 11 brief allowed no `as unknown as` in specs, and the adapter spec had to prove that the run's own session (not another) reaches `.session()` and the write options.
- Source: #6462 Part 11 (`apps/api/src/policy/policy.mongo.adapter.spec.ts`), 23 Nov 2026
