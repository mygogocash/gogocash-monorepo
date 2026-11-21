# Re-record a new spec on a worktree at the base

- Lesson: To re-record a new recorded spec on main, add only the head's spec to a worktree at the base when that spec builds the service and adapters by hand, record into the empty folder, and run `diff -r` against the committed files.
- Why: On #6832 that check compared call for call and key order for all 94 steps.
- Source: #6832 (record on main), 21 Nov 2026
