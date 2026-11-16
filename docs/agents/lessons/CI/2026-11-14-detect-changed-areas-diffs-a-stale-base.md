# Detect changed areas diffs the PR's stale base

- Lesson: Before blaming a PR for a red CI job, read the Detect changed areas log and its Matching files block. A flake on a path the PR does not touch is re-run with a retry of the failed jobs, and a builder must not do that unasked.
- Why: On 14 Nov, #6328 touched four files (three under apps/api, one lesson) and still lit `delivery scripts / guards` and `app`, which were skipped on the previous head. Detect changed areas diffed the PR's recorded base, stale after main moved, against the merge commit. The extra files were other people's work, including a design-token baseline and deleted app files. Delivery then failed on a sidecar-stop race (`ESRCH` opening `/proc/<pid>/stat`, 657 of 658 passed) that the PR never touched. The local pre-push gate uses `git merge-base HEAD origin/main`, and the CI gate aggregates delivery, so an unrelated red job turns the gate red.
- Source: #6328
