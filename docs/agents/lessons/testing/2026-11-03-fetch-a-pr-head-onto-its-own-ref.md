# Fetch a PR head onto its own ref

- Lesson: Fetch a PR head onto its own ref. A zero-file diff on a code PR is the alarm.
- Why: On 3 Nov 2026 git fetch origin main pull/N/head, then git merge-base --is-ancestor origin/main FETCH_HEAD, reported that main is inside the PR head, and git diff origin/main...FETCH_HEAD reported 0 files, because FETCH_HEAD was the first ref (main).
- Source: #6655 (this PR), coordinator's notes, 3 Nov
