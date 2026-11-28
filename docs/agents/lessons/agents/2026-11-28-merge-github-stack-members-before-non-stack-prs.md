# Merge GitHub stack members before non-stack PRs that would move main under them

- Lesson: Merge GitHub native stack members before non-stack PRs that would advance `main` underneath them.
- Why: A non-stack PR catches up via GitHub's `update-branch` in about a minute, whereas a stack member refuses `update-branch` and needs a builder merge of `main` and a new CI run; `#6907`'s merge session had to be stopped before its first tool call to let `#6906` (stack position 1) finish first.
- Source: #6906, #6907 (`notes/lessons-inbox.md`)
