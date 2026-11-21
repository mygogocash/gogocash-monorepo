# Assert the target row is gone after a missed write

- Lesson: A contract test that says a missing row writes nothing also asserts that no row with the target id exists afterwards. Checking only the decoy row lets an upsert pass on every store.
- Why: On #6850, MY03 and MY07 (`updateOne` with `{ upsert: true }`) passed the commission contract on the fake and on MongoDB.
- Source: #6850 (upsert on a missing row), 21 Nov 2026
