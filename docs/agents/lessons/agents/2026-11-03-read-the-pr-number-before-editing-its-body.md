# Read the PR number before editing its body

- Lesson: Take a PR number from the ship log or `gh pr list --head <branch>` and check the head branch before `gh pr edit`, `gh pr ready`, a merge, or a comment.
- Why: On 3 Nov 2026 a command guessed the new PR would be #5346 while ship opened #5347, and `gh pr edit --body-file` replaced #5346's body with another ticket's text. Every session shares one account, so nothing refuses the edit. Past bodies are on `userContentEdits`.
- Source: #5347
