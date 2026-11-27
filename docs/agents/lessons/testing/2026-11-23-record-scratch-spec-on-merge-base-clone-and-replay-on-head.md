# Record a scratch spec on a merge-base APFS clone and replay on head to prove kept rules

- Lesson: To prove kept behavior against `main` on MongoDB, write a scratch recorded spec on the existing kit, record it with `RECORD_RESPONSES=1` on a `.git`-less APFS clone of the merge base (restoring modified files via `git show` and deleting new files), then copy the recordings into a head clone and replay on both trees.
- Why: In the #6868 review, this proved the legacy-target rule and GET fallback end to end in about 25 seconds of MongoDB time.
- Source: #6868 (6868-738f356.md), 23 Nov 2026
