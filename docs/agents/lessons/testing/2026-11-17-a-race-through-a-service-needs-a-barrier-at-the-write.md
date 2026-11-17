# A race through a service needs a barrier at the write

- Lesson: Two port writes started together with `Promise.all` reach the server together. Two service calls that each read first do not: hold each one at the write until both have arrived (a two-party barrier in a wrapper around the adapter), then release them together. Count the rounds that hit the fence and assert at least one did, or the run never tested the fence.
- Why: In #6714 two confirm upserts at once raced 200 of 200 rounds on MongoDB 8.3.7. The same race through `SponsorAttributionService`, whose click and campaign reads come first, raced in no round before round 54 of 200, so a 20-round test passed without ever reaching the unique fence. With the barrier, 59 of 60 rounds raced over three runs.
- Source: #6714
