# Close and reopen a pull request whose push landed during an outage

- Lesson: After a GitHub outage, compare `gh pr view --json headRefOid` with the branches API. A push can land on the branch while the pull-request record keeps the old head, with no synchronize event and no CI. Closing and reopening the pull request makes GitHub re-read the branch tip. Do not force-push.
- Why: #7034's push during the 25 Nov 23:05 incident updated the branch and left the pull-request head on the old commit until the pull request was closed and reopened.
- Source: #7034 (`notes/lessons-inbox.md`)
