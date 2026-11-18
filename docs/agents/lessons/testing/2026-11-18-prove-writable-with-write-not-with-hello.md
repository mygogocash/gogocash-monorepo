# Prove "writable" with a write, not with hello

- Lesson: Prove "writable" with a write, not with hello.
- Why: Behind fsyncLock, hello reports a writable primary while every write waits; the hello-only mutant printed release hold: ok behind the lock and died at test:1294 (#6603 round 4).
- Source: #6603 ([6603-1401e28])
