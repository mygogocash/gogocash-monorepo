# A prepare insert adds an id to the recorded call

- Lesson: When a `recordedServiceCalls` step inserts the same object it records as `call`, give the fixture a fixed `_id`. The driver's `insertOne` writes a generated `_id` into that object before `call` is encoded, so the recording holds a new id on every run.
- Why: On #6400 Part 24b, PR A, the five consumer steps recorded cleanly and then failed every replay on `call.outbox._id` alone.
- Source: #6400 Part 24b, PR A
