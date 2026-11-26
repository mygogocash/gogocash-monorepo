# Keep PR-specific grades and findings out of shared memory during review windows

- Lesson: Keep every PR-specific outcome, grade and finding out of the shared memory folder for the entire review window, or give blind first-pass reviewers a profile with a separate memory folder.
- Why: On #6984, first pass b saw an earlier review's outcome two minutes into its run via the harness's "memory file changed" notice, not just at startup.
- Source: #6984 (`notes/reviews/6984-7572afc-firstpass-b.md`)
