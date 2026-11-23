# Pin a moved write against the old call on the same model

- Lesson: To prove a moved write sends the old command byte for byte, record `commandStarted` for the old call (the rule or the model call exactly as the service made it) and for the adapter, each from identically seeded stores, drop `lsid`, `txnNumber`, `$clusterTime` and `$db`, replace times and ids made during the call with placeholders, and compare the JSON text. Write a literal shape only after reading what the comparison captured.
- Why: #6466 Part 9's hand-written pin of the legacy upsert failed twice on key order alone, while the old-against-new comparison passed at once: Mongoose 9 sends a plain-object upsert as `$setOnInsert` before `$set`, and that `$set` starts with `updatedAt` and lists the payload's fields in reverse order.
- Source: #6466 Part 9, 23 Nov 2026
