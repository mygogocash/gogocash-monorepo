# Check gh pr view --json mergeable before a verdict on Parts updating MODULES_BEHIND_THE_LAYER

- Lesson: Run `gh pr view <n> --json mergeable` before writing the review verdict on any Part that appends to `MODULES_BEHIND_THE_LAYER`.
- Why: PR #6870 was already `CONFLICTING` at review time against #6867's append to `MODULES_BEHIND_THE_LAYER`.
- Source: #6870 (6870-6e04570.md), 23 Nov 2026
