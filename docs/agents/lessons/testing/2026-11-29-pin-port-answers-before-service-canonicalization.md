# Pin port answers before service canonicalization

- Lesson: Pin port predicates, projection and ordering in the shared contract when the service re-filters, re-sorts, or only hashes the result without returning the hash.
- Why: The #7284 offer and board changes passed recorded answer-level replay but failed independent contract assertions.
- Source: #7284
