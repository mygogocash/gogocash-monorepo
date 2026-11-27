# A down-store contract case asserts the store's own failure, not any rejection

- Lesson: Give a port contract's harness an `isStoreFailure(error)` that names what its broken store raises (the fake's own message; on MongoDB the failing view's code 2 on a read and 166 on a write, each with its own text) and assert it in every "a store that is down" case, inside a run too. `rejects.toBeDefined()` passes an adapter that swallows the store's error and throws one of its own, or that has a bug.
- Why: On #6402 Part 28 the pre-push review found every down-store case accepted any rejection; mutant M25 (the committed read catching the store's error and throwing its own) passed them all and is now killed on the fake and on MongoDB, the only tests that reach that path.
- Source: #6402 Part 28
