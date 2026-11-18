# A lean flag changes no driver command, so pin it in a CI-run fake that records it

- Lesson: A `.lean()` changes no MongoDB driver command, so a contract that runs on real MongoDB and reads plain rows cannot see it. Pin it in a CI-run fake that records the lean flag and answers a document to a read that never called `lean()` (`fakeOfferStore({ browse: true })`): assert one lean find in the call log and plain rows with hex ids, then mutate it (drop the `.lean()`) and check the test fails by name.
- Why: In #6463 Part 11 (#6770) the names read's `.lean()` was not pinned by a CI-run test. The PR's own review found it as a Medium (the C06 mutant: the names read answers documents), the fix went into the catalogue fake spec (`reads the names lean: one lean find, and plain rows with hex ids`), and the fix had no lesson (review #6770, item L2).
- Source: #6463 Part 12 (the lesson owed by #6770, review item L2)
