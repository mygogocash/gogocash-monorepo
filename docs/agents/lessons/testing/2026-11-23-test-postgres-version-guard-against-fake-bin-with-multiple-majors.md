# Test Postgres version guards against fake bin scripts printing other major versions

- Lesson: To prove a Postgres version guard rejects more than the one old bundle installed on the host, point it at a fake `bin` folder whose `postgres --version` prints multiple majors (such as `20.0`, `19beta1`, `119.0`).
- Why: Only the 18.7 bundle exists on the Mac Studio (#6878), so a guard refusing `18` while accepting any other major would pass every committed test.
- Source: #6878 (6878-9e3c647.md), 23 Nov 2026
