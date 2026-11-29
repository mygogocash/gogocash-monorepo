# Keep the old case as a new step when a fix rewrites a recorded step

- Lesson: When a fix rewrites an existing recorded step to pin a guard, keep the step's old case as a new step too, then rerun the old step's answer-level mutants on the new spec.
- Why: Rewriting step 49's winner to `completed` pinned the fallback's `$nin` but left the fallback write itself (removed, no `error_code`, another status) pinned only by command text, although it had been pinned by rows in the build.
- Source: #7201 (`notes/reviews/6403-p3-outbox-local-fix1-0f85ec5.md`)
