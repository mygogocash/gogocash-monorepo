# Omit or mark admin activity read-event expire_at in recordings before 15 Nov 2027

- Lesson: Omit or normalize `expire_at` in admin activity effects of recorded steps that log read-event rows before 15 Nov 2027.
- Why: Read-event `expire_at` equals the frozen clock plus 365 days (`2027-11-15`), after which the `ttl_admin_activity_read_event` TTL index deletes new rows within about a minute and flakes 52 `#6809` recordings.
- Source: #6809 (6809-6855873)
