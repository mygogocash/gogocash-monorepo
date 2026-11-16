# A ready call discarded by close-out leaves the PR a draft

- Lesson: When close-out reports that the pull request is still a draft, run `gh pr ready` by hand, check isDraft is false, then run close-out again.
- Why: The coordinator's close-out sends `gh pr ready` to /dev/null, so a failed ready shows only as "Pull Request is still a draft" and the script undoes its other steps.
- Source: #6655 (this PR), coordinator's notes, 4 Nov
