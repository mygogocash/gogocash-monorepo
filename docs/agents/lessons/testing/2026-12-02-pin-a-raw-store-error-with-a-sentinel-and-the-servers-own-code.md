# Pin a raw store error with a sentinel and the server's own code

- Lesson: A port that promises "the store's own error" outside a run is not pinned by `instanceof Error`, `not.toBeInstanceOf(DuplicateKeyError)` and a `code` check: a wrapper that copies `code` passes all three. Reject a model stub with one sentinel object and assert the very same object comes out (`rejects.toBe(sentinel)`), and on the real server assert the error's `code` and its index.
- Why: In #7378 the outside-a-run duplicate cases accepted a generic replacement error, and a later caller's `code === 11000` test would have depended on a property the contract did not pin.
- Source: #7378, CodeRabbit review comment CR1 (fix round 2)
