# An Involve import upsert leaves its id to the server

- Lesson: When a recorded route answers an id the server minted (the `offer._id` of a new `POST /involve/import-offer`), number that id by first appearance in the body and in the row effects (`generated-id-1`), so the same number in the stored row proves the answered id is the stored one. Keep the step in its own recordings folder with its own compare and its own orphan check, because the shared replay compares the body byte for byte. Pinning `Types.ObjectId` and `omitInsertedId` do not fix it.
- Why: `importOfferFromFeed` upserts with `updateOne` and does not send `_id`, so MongoDB mints it and the answered id changes on every run. `omitInsertedId` only hides the id in a row effect, so a body that carried another id would replay green. Part 1 of #6465 keeps the two such steps in `involve-admin-created/`.
- Source: #6465 (Part 1, `apps/api/src/involve/involve-admin.recorded.mongo.spec.ts`)
