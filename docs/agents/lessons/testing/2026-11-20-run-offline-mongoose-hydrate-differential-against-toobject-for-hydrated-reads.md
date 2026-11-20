# Run an offline Model.hydrate differential against toObject() with a lean control

- Lesson: To verify a hydrated read returned as `toObject()` behaves identically without a replica set, load the `.ts` schemas in a `.cjs` script via `node -r ./scripts/register-swc-runtime.cjs` on an offline `new mongoose.Mongoose()` (`autoIndex` and `autoCreate` off), compare `Model.hydrate(stored)` against `plainRows([doc.toObject()])[0]`, and keep a lean-vs-hydrated control.
- Why: On #6822, this offline differential tested 97 stored shapes (null lists, odd entries, ObjectId/Date values) without needing the replica set required by the PR's 226-scenario probe.
- Source: #6822 (6822-a23a4d6-firstpass)
