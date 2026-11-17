# Test readiness cache invalidation and fake-clock expiry

- Lesson: A readiness cache spec must warm a `"ready"` answer, fail a forced check, and assert the next unforced call fails with no new read, plus verify TTL expiry under a fake clock.
- Why: In `#6664`, dropping the cache write from the missing-index or failed-inventory branch, or making the cache window infinite, survived every unit and real-Mongo test.
- Source: #6664
