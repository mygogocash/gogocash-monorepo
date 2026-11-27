# Record a lease release's relation to updatedAt instead of $fresh normalization

- Lesson: When a lease release (`now` vs `now + TTL`) matters, record the release timestamp's relation to `updatedAt` rather than normalizing server-clock dates with `{ $fresh: true }`.
- Why: On #6970, `{ $fresh: true }` normalization hid whether the lease release set `now` or `now + TTL`, so mutant C97 passed every answer and stored row.
- Source: #6970 (`notes/reviews/6970-72d2082.md`)
