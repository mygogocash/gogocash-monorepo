# An empty project-item list can mean the token lacks project scope

- Lesson: Without a project scope, `gh issue view --json projectItems` returns an empty list and no error, so an empty list does not mean the issue is off the board.
- Why: GraphQL that names project fields fails with `INSUFFICIENT_SCOPES` for `read:project`. Check scopes with `gh api -i user` and the `x-oauth-scopes` header.
- Source: #6655 (this PR), coordinator's notes, 12 Nov
