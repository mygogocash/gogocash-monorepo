# Keep a spec's session assertions by wrapping its stub connection in the real transaction adapter

- Lesson: When a service's own `startSession` and `withTransaction` move onto `TransactionPort.run`, give the hand-built spec `new MongoTransactionAdapter(stubConnection)` built on the same stub connection, and wrap its model stand-ins in the real Mongo adapter. `run` makes its token on the stub session, `mongoSessionOf(tx)` returns that session, and assertions such as `toHaveBeenLastCalledWith([...], { session })` stay unchanged. A mock of `mongoSessionOf` returning `{ id: 'unit-session' }` would force every such expectation to change.
- Why: `legal-terms-decision-audit.spec.ts` asserted `TermsDecision.create([...], { session })` on a stub session. With the real transaction adapter on the same stub connection, the expectation stayed unchanged after the move, and the call-shape checks it gained pin what the adapter sends.
- Source: #6396 Part 8, PR B (the move after #7255)
