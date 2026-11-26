# Give token-mode port reads their own active decoy row while the target id is missing

- Lesson: Give every port contract's token-mode (`tx`) read its own active decoy row while the target id is missing, even if the Mongo adapter shares one filter builder for both modes.
- Why: In #6949 (R3), dropping `_id` only inside a transaction run survived all 188 policy tests, which would pass a future Postgres adapter with a separate in-run query.
- Source: #6949 (6949-c684e3a.md), 23 Nov 2026
