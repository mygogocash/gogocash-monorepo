# Removing worktrees frees little disk space

- Lesson: Do not remove worktrees just to free disk space. Measure free space with `df` first; disk was not the limit.
- Why: On 16 Nov, removing 18 old worktrees freed only 67 MiB, because their package folders are copies that share disk blocks.
- Source: #6655 (this PR), 16 Nov
