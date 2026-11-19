# Use plainly fake text for recorded request tokens instead of secret-shaped digests

- Lesson: Make every dummy token in a recorded request (such as a `verify_token` query parameter) plainly fake text, rather than relying on query parameter ordering to avoid secret-scanner hits on a hex digest.
- Why: Every recording persists the request query, and `#6793` kept a SHA-256 hex digest in `hub.verify_token` across 5 files only bypassing `gitleaks` because it did not sit at the end of the path.
- Source: #6793 (6793-afb7418)
