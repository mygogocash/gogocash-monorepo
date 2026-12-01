# Ask hasOpenMongoTransaction before bridging a caller's session

- Lesson: When a service method takes an optional MongoDB session and moves behind a port, call `hasOpenMongoTransaction(session)` first. Pass `mongoTokenFor(session)` only when that is true. Otherwise pass the idle session to the port as its own argument, and have the adapter send the write on it. Do not catch the TypeError that `mongoTokenFor` throws, and do not call `session.inTransaction()`.
- Why: Callers hand `AdminActivityService.appendRequired` both kinds of session. The recording pins the insert's `lsid` to an idle session's id, and the listener still waits for that session to end. `mongoTokenFor` refuses an idle session. The GET-writer scan treats `inTransaction(` as a transaction opener.
- Source: #6402 Part 3, PR B
