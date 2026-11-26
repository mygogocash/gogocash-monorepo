# A job token can write a check run as the Depot app

- Lesson: On Depot, a same-repo pull_request job gets the permissions its own workflow file declares. With `checks: write` it created a check run as depot-code-access (app 219785), the app of every real check run. App-id pins cannot tell forged from real until real runs come from a separate Depot Checks app.
- Why: #7054 created that check run from a pull-request job that declared `checks: write`.
- Source: #7054 (`notes/lessons-inbox.md`)
