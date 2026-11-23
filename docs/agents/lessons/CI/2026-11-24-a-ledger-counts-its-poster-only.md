# A ledger counts the poster bot only

- Lesson: Tally a comment only when user.type is Bot, user.login is github-actions[bot], and the body starts with CI review.
- Why: Any other comment that contains CI review would add spend the poster did not make. The test ordinary comments and a user ledger line add nothing fails if that filter is dropped.
- Source: #6969
