# A ledger counts the depot poster only

- Lesson: Tally a comment only when user.type is Bot, user.login is depot-code-access[bot], performed_via_github_app.slug is depot-code-access, and the body starts with CI review.
- Why: Depot posts as that bot. Counting github-actions[bot] sees no spend, so every cap fails open.
- Source: #6969
