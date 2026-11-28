# Compare the live PR body with the builder body file after a fix round

- Lesson: When a brief says the PR body makes a claim, fetch the live body with `gh pr view <pr> --json body` and compare it with the builder body file before judging the text. A fix round that may not edit the PR leaves the earlier body live.
- Why: In #6845 round 3, the reviewed file held the updated text while the live PR body still carried the parked draft with stale claims and line numbers and no mention of commit 69ecc0604b.
- Source: #6845 (6845-69ecc06-r4.md), 23 Nov 2026
