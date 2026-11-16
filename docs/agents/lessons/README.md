# Agent lessons, one file per lesson

New lessons go here, one small file each, so two PRs that each add a lesson
never touch the same file and never conflict (card #5818).

Path: `docs/agents/lessons/<area>/<YYYY-MM-DD>-<slug>.md`

- `<area>` is one of `admin`, `api`, `app`, `money`, `CI`, `testing`, `agents` (process, provider and orchestration lessons).
- `<YYYY-MM-DD>` is a real date (the day you learned it).
- `<slug>` is lowercase kebab-case, a few words.

File shape (a title line, then exactly three bullets):

```md
# Short title that states the rule

- Lesson: what to do (or not do)
- Why: what breaks if ignored
- Source: #NNNN (optional R-row / note)
```

Read the area folder that matches your task before you edit. The older
entries stay in the read-only archive [LESSONS.md](../LESSONS.md); do not
add to it. Format is enforced by `npm run check:lessons` (warn-only) and
`npm run check:lessons:strict`. Do not copy skill or knowledge bodies, link
them. See [agent-lessons](../../../knowledge/practice/agent-lessons.md).
