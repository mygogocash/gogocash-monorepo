# Add a lesson as its own file, never as a new entry in a shared list

- Lesson: Put each new agent lesson in `docs/agents/lessons/<area>/<YYYY-MM-DD>-<slug>.md`. Do not append to `docs/agents/LESSONS.md`, which is a read-only archive. Run `npm run check:lessons:strict` before you push.
- Why: On 7 Nov 2026 every PR added its entry at the top of the same area in one file, so almost every merge conflicted and cost a re-merge, a delta review and a fresh CI run (30 to 45 minutes each). GitHub ignores `merge=union` for mergeability, so only separate files remove the conflict.
- Source: #5818 (founder decision 7 Nov 2026, option B)
