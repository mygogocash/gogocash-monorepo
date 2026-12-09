# Agent lessons (frozen historical archive; invariant-only additions)

The ~2,700 existing per-PR files here are a **frozen historical archive** from
Nov–Dec 2026:

- **Do not bulk-skim** these folders before work — read `knowledge/<domain>/*.md`
  from `AGENTS.md`, and search here only with a targeted `rg`/`git grep` when
  debugging a specific issue.
- **Do not batch-harvest** PR review comments, fix rounds, or coordinator inbox
  messages into new files. Default for every PR is `none`.
- **Prefer tests, lints, or `knowledge/`** over adding a markdown file.
- Add a new file **only** for a permanent, repo-wide architectural, security, or
  money-path invariant that cannot yet be enforced by a test or lint rule.

When a rare invariant file is added, use one file per lesson so PRs never
conflict:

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

The older entries stay in the read-only archive [LESSONS.md](../LESSONS.md); do
not add to it. Format is enforced by `npm run check:lessons` (warn-only) and
`npm run check:lessons:strict`. Do not copy skill or knowledge bodies, link
them. See [agent-lessons](../../../knowledge/practice/agent-lessons.md).
