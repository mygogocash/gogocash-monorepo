# Stop replaced builder processes even when idle or paused, and check open PRs on stop branches

- Lesson: When moving a Part off a builder that lost access or hit a usage limit, check `cwd` and kill the old session process (not only its worktree) even if it looks idle, and before reviewing a continued Part list open PRs on every branch named in its stop notes.
- Why: Both a session reported as losing access (`info@`, later signed back in as `sub7`) and an `it@` session paused on its 5-hour limit resumed on their own: committing on `main` (`b6904ef284`), queueing `heavy1`, or pushing `#6805` on an older `main` as a duplicate Draft 43 minutes after `#6804`.
- Source: #6804, #6805, #6468, coordinator notes, 18 Nov 2026
