# A matching upsert is not a duplicate key

- Lesson: A second `updateOne` with `upsert: true` that matches a row already stored returns without throwing. E11000 happens when two inserts of the same unique key race. A contract for a named `inserted` or `duplicate` result must not require the second sequential call to be `duplicate`. Assert that one row remains, and that each caller receives one of those two results. Drive the race with two calls at once.
- Why: The saved-item unique index refuses only the race. A sequential match is an upsert that inserts nothing. A test that expects exactly one `duplicate` fails when the second call can already see the first row.
- Source: #6397
