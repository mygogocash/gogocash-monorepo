# A claim timeout does not update the board

- Lesson: Check claim's exit code on its own line. Retry until it prints that status is now In progress, and only then start an agent.
- Why: On 31 Oct a GitHub GraphQL "read: operation timed out" made claim exit 1. The board was not updated, even when a chained worktree create had already run.
- Source: #6655 (this PR), coordinator's notes, 31 Oct
