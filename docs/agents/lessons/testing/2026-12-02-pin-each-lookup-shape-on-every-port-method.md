# Pin each lookup shape on every port method, not only the shape a review tried

- Lesson: When a port takes more than one lookup shape (here the legacy `{ conversion_id }` and the provider tuple), drop each field of each shape from each method that takes it, and give every method that survives a decoy case for that shape: a decoy row stored before the target, plus a check that a lookup answered only by the decoy finds nothing.
- Why: #7387's rounds added provider-tuple decoys for six methods while the legacy `{ conversion_id }` stayed unpinned on three of the eight (the plain read, the guard re-check and the insert-if-absent), because every case on them stored the target first or alone, or never called the method with that shape; the three mutants died only in MongoDB suites that PR CI skips.
- Source: #7387
