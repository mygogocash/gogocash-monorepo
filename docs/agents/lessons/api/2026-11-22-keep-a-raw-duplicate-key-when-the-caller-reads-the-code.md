# Keep a raw duplicate key when the caller reads the code

- Lesson: When a service still branches on `error.code === 11000`, keep `connection.startSession` and `withTransaction`, and pass `mongoTokenFor(session)` into the port. Do not move that callback onto `TransactionPort.run`.
- Why: `TransactionPort.run` wraps a duplicate key as `DuplicateKeyError`. The registration compensating path keeps a committed account only when the code is `11000` and rethrows every other store error. Wrapping the code would change that branch and the recorded commands.
- Source: #6403
