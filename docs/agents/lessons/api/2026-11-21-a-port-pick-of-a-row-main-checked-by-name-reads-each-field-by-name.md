# A port that picks the fields of a row main checked by name reads each field by name

- Lesson: When a moved read's row went straight to a check that reads its fields by name (`assertMemberNotErased` reads `anonymized_at` so, and says it answers the same for a lean row and a hydrated Mongoose document), pick the port row's fields by property access, not by own property (`Object.prototype.hasOwnProperty`). An own-property pick turns a document into `{}`, so the erasure check passes and the write is tried; a by-name pick gives the same row for both shapes, and no document crosses the port.
- Why: #6402 Part 23b's first override read reused Part 23a's own-property pick, and `credit-scores.service.spec.ts` ("given a hydrated Mongoose erased member document > then 409 ... before any write", unedited) saw `updateOne` called.
- Source: #6402 Part 23b (`apps/api/src/admin/credit-scores/credit-scores.mongo.adapter.ts`, `pickedByName`)
