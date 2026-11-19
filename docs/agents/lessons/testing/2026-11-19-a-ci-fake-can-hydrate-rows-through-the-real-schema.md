# A CI fake can hydrate rows through the real schema on an offline Mongoose instance

- Lesson: When a port's reads are hydrated, let the fake model answer `model.hydrate(row, projection)` from a `new mongoose.Mongoose()` instance with `autoIndex` and `autoCreate` off, compiled from the real schema. Pass the read's whole projection (`_id` and every selected field, stored or not), so a selected list the row lacks still gets its `[]`. The shared contract can then assert exact keys and defaults on the fake and on MongoDB alike.
- Why: a fake that answers stored rows as they are cannot see the defaults and empty lists a hydrated read fills in, so it cannot kill a mutant that makes the adapter lean. Compiling the models needs no connection and leaves no open handle (`testing/fake-public-cms-store.ts`).
- Source: #6463 Part 8
