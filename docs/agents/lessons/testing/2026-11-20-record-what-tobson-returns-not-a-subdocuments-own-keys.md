# A recorded command log holds what toBSON returns, not a Mongoose subdocument's own keys

- Lesson: In a recorded spec's command serializer, record `exact(value.toBSON())` for a value with a `toBSON` function: a Mongoose subdocument sits in the driver's `commandStarted` event unserialized, and walking its own keys records Mongoose's internal `$__` state instead of the document the server receives.
- Why: The #6826 review (#6468 Part 8) found four block steps (92, 93, 95 and 103 of `support-inbox-thread.recorded.mongo.spec.ts`) that recorded `$__.activePaths` and `$__parent` beside `_doc` in an `update` command, the only recordings with `$__parent`, so a Mongoose upgrade could fail them with nothing changed on the wire; the fix is the `toBSON` branch in `exact()` and a re-record of those four steps on main's code.
- Source: #6826
