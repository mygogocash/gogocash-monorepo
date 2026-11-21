# Re-run the DI-trap grep on main when the base is behind

- Lesson: When a PR base is behind main, re-run the DI-trap grep for each moved service on origin/main too and diff its file list against the head's.
- Why: On #6847 a spec added by a later-merged PR built a service whose constructor the PR changed, and the PR's own grep could not see it.
- Source: #6847 (DI trap on main), 21 Nov 2026
