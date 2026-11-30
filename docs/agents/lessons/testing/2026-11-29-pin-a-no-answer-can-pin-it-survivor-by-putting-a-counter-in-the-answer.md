# Pin a "no answer can pin it" survivor by putting a counter in the answer

- Lesson: A survivor labelled "no answer can pin it" is often pinned by putting a counter in the answer: record how many times the caller's callback ran after a rival commit lands just before the read (a read that leaves the session turns runs 2 into 1), and run a compare-and-set once with a session that has no transaction, which a transaction never lets it reach.
- Why: In slice A, the survivors X8, F4, X4 and X5 were pinned by scratch steps 91 and 92 (clone only).
- Source: #7201 (`notes/reviews/6403-p3-recordings-local-fix1-e1914d1.md`)
