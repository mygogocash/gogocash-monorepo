# A cargo update can fail the crate-age job

- Lesson: Pin a too-new crate back with an older version plus the index cksum. The older release must keep the same active dependencies. cargo 1.97 has no stable min-publish-age; that flag stabilizes in 1.100.
- Why: On 2 Oct 2026 cargo update, or a new dependency, could pull a crate younger than 7 days and fail the crate-age job.
- Source: #2974
