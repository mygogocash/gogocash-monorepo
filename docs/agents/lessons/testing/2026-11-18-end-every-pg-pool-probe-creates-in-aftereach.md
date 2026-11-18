# End every pg pool a probe creates in afterEach

- Lesson: End every pg pool a probe creates in afterEach.
- Why: A probe file that left about 100 pools of one open ran the throwaway PostgreSQL out of connections, and later probes failed with "too many clients already" (#6725 re-check).
- Source: #6725 ([6725-60532c3])
