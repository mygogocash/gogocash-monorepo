# Compare a synthetic auth response by digesting its original HTTP bytes

- Lesson: Freeze the clock and use a test-only signing key, then record the status, content type, byte length, and SHA-256 of the original HTTP response text. Keep real HTTP, token signing and the database reads in the test.
- Why: Hashing the text before JSON parsing pins field order and the full signed values while keeping compact JWTs out of the fixture, Jest diffs, and commit scanner.
- Source: #7295
