# An adapter that copies rows hides a dropped `.lean()` from a fake that answers documents

- Lesson: When an adapter maps each stored row into a new plain object (to turn ids into text, say), a fake that answers a document for a read that is not lean no longer fails `expectPlainRow`: the copy is plain whatever the fake answered. Pin the flag in a call-shape test that compares each read's whole recorded call, `lean: true` included, and kill a mutant that drops `.lean()` there.
- Why: `MongoUniversalSearchAdapter` copies every row to cross ids as text, so the shared contract passed on the fake with `.lean()` removed; on real MongoDB the same mutant fails, because a Mongoose document's own keys are its internals, but that spec skips in CI. The fake spec's twelve call shapes pin the flag in CI.
- Source: #6402 Part 8 (`universal-search.port.contract.fake.spec.ts`)
