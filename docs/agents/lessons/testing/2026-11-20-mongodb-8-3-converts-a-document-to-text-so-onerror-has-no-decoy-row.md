# MongoDB 8.3 turns a document or a list into text, so `$convert`'s onError has no decoy row

- Lesson: On the test server (MongoDB 8.3.7), `$convert` with `to: 'string'` turns a stored document or array into text of its own form instead of answering `onError`, so a contract row such as `provider: { kind: 'odd' }` lands in a group of its own on MongoDB while a fake that answers `onError` puts it in the `''` group. Seed only values whose conversion every supported server agrees on (text, null, a missing field, an integer, a date, an id), leave `onError` to the command-text pin, and make the fake refuse to convert a document or a list rather than guess its text.
- Why: #6402 Part 10's member mix contract passed on the fake and failed on MongoDB with `''` counted 2, not 3, for providers and for countries (an object provider and an array country each formed a hidden ninth group past the cap of eight).
- Source: #6402 Part 10 (the dashboard member reads)
