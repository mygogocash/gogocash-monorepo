# Set Prisma `maxWait` to at least 2000 ms and `timeout` above `lock_timeout`

- Lesson: Use a Prisma `maxWait` of at least 2000 ms, and keep `timeout` above the server's `lock_timeout`.
- Why: A 500 ms `maxWait` refused money writes during a burst against a pool of 10.
- Source: #6621
