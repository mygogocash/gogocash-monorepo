# A server clock stamp reaches the answer as well as the row

- Lesson: A `$$NOW` in an update pipeline is the SERVER's clock, which the frozen JavaScript clock does not reach, and `returnDocument: 'after'` puts it in the route's answer as well as in the stored row. Record any time within ten minutes of the real clock (`performance.timeOrigin + performance.now()`) as a marker in both: the row effect and an answer interceptor. A step that keeps the old value (the same tier) still records the old date, so the stamp stays pinned.
- Why: `PUT /admin/membership/users/:id/tier` stamps `tier_assignment_started_at` with `$$NOW` when the tier changes. The first recording stored the real minute, so every replay failed on the row and on the etag.
- Source: #6402 Part 20
