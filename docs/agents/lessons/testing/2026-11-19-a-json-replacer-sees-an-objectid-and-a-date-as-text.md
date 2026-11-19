# A JSON.stringify replacer sees an ObjectId and a Date already turned into text

- Lesson: To compare commands or rows as text with an id and a date tagged, read the holder's own value in the replacer (`function (key, value) { const original = this[key]; ... }`) or walk the value before stringifying, as the recorded specs' `exact()` does. `JSON.stringify` calls `toJSON` before the replacer, so a replacer that tests `value instanceof ObjectId` never fires: an id and the same id as text, and a `Date` and its ISO text, print the same, and a test meant to pin "stored as an id" on a Mixed path passes for text.
- Why: The first draft of `support-inbox-thread.mongo.adapter.spec.ts` (#6468 Part 8) tagged ids that way. A run of `JSON.stringify` on `{ id: new ObjectId(h), text: h }` printed the same 24 hex characters twice; with `this[key]` it prints `{"$oid":h}` beside `h`.
- Source: #6468 Part 8
