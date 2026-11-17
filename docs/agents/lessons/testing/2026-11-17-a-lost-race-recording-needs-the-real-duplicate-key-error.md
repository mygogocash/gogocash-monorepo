# A lost-race recording needs the real duplicate-key error

- Lesson: To record a write that loses a race on a unique index, take the error from a real double insert on that index (a `MongoServerError` with its code, key pattern and message), reject the one model call with it, and write the winning row through a second connection that does not monitor commands while the call is in flight. Write the run's database name in any recorded error text as `<database>`.
- Why: A hand-built `{ code: 11000 }` passes a `code === 11000` check but is not what the driver raises, and a winner inserted through the monitored connection would be recorded as a command of the step. The real message holds the database a run made for itself (its name carries the process id and the time), so it cannot match on a second run until it is scrubbed.
- Source: #6465 (Part 1, `apps/api/src/involve/involve-admin.recorded.mongo.spec.ts`)
