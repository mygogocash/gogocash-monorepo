# Look for stored values outside the set before turning an enum into a CHECK

- Lesson: Before a DDL slice turns a Mongoose enum or closed set into a CHECK, grep main's non-test code, every reader contract, the recorded specs' seed helpers and the recordings (EJSON rows, by script) for stored values outside the set.
- Why: #7216's status CHECK refused `investigating`, which 8 production files and 5 reader specs still read. #7227's CHECKs refuse `resolved_via` 'admin' and 'made-up-way', csat reason 'made_up', `delivery_kind` 'messenger' and channel 'fax', all seeded on main.
- Source: #7216 (`notes/reviews/7216-5703b4b.md`); also #7227 (`notes/reviews/7227-b7d95fb.md`)
