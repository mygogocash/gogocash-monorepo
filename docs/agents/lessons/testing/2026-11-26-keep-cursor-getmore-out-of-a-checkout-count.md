# Keep cursor getMore out of a checkout count

- Lesson: A proof that counts checkouts must keep cursor follow-ups out of the ask count as well as the send count. A `getMore` that asks at a round start leaves room for one read that waited for an answer.
- Why: #7046's checkout count still had a spare slot while `getMore` was counted as an ask.
- Source: #7046 (`notes/reviews/7046-2fa65f1.md`)
