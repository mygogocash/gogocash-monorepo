# Mongoose update casting skips validators and still trims

- Lesson: A PostgreSQL CHECK must not repeat a Mongoose `maxlength` or `enum`. `updateOne` casts and runs setters such as `trim`, and it skips those validators, so MongoDB stores a longer string and a value outside the enum. Keep a CHECK only when the task names it and no service, contract or recording stores another value.
- Why: The offers table refused partner text, redirect hosts and contract decoys that `updateOne` stores today. A known difference that says `updateOne` leaves text untrimmed is wrong: the trim setter still runs.
- Source: #7215
