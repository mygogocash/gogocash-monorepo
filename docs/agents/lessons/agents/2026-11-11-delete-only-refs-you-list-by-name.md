# Delete only refs you list by name

- Lesson: Delete only git refs you list by name. Do not delete every ref under refs/remotes/pr/.
- Why: On 11 Nov 2026 git for-each-ref refs/remotes/pr/ followed by update-ref -d deleted 34 refs other sessions had fetched. No work was lost, because the heads live on GitHub.
- Source: #6655 (this PR), coordinator's notes, 11 Nov
