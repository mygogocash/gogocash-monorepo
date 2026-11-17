# Check PR state before retrying after a GitHub merge 502

- Lesson: After a 502 from GitHub's merge API, read the PR state before retrying. If the merge did not land, run `gh pr update-branch`, wait for green on the new head, and then merge again.
- Why: A 502 during the squash left "merge already in progress", and the PR stayed open until the branch was updated and merged on the new head.
- Source: #6617, coordinator notes, 17 Nov 2026
