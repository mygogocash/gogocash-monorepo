# The scheduler lock keeps its own port

- Lesson: Do not move the scheduler lock onto LeasePort. A same owner taking it again must not bump counter, release writes expires_at to new Date(0) rather than a $$NOW pipeline, and the fence $inc joins the caller's session without extending the expiry.
- Why: LeasePort mints a new token on every acquire, releases with a pipeline, and has no fencing counter or incarnation. Unifying them changes who holds the lock and the command bytes jobs already record.
- Source: #6396 Part 4
