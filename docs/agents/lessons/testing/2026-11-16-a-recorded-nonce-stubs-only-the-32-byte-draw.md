# A recorded nonce stubs only the 32-byte draw

- Lesson: When a recording must mint the same nonce every run, stub `crypto.randomBytes` only for size 32 and leave every other size on the real generator. Reset nothing that ObjectId already drew at process start. Empty a collection whose unique key is that nonce before the next step, or the second insert is a duplicate-key failure rather than the case the step names.
- Why: Play Integrity issues a nonce with `randomBytes(32)`. BSON's ObjectId also draws random bytes (a 5-byte process unique, once). A stub that returns one buffer for every size makes every `_id` identical, so the second insert fails the `_id` index and the recording is not the nonce collision it looks like. A fixed 32-byte buffer keeps the nonce, the hash and the insert command stable, and ObjectIds stay unique.
- Source: #6399 Part 2 (`apps/api/src/play-integrity/play-integrity-recorded-trace.ts`)
