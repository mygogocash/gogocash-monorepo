# Push a SHA, not HEAD, after a long gate

- Lesson: After a long pre-push gate, push with git push origin <sha>:refs/heads/<branch> and compare the remote SHA with the intended commit, not with HEAD.
- Why: On 23 Oct 2026 git push origin HEAD resolved HEAD after the gate. A checkout switch during the gate pushed main's SHA onto the fix branch (exit 0, [new branch]) and pointed local main's upstream at the fix branch.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
