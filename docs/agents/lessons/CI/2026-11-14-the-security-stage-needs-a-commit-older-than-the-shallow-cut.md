# The security stage needs a commit older than the shallow cut

- Lesson: Do not unshallow the shared clone. Push the security stage from a complete clone with core.hooksPath set to the repo hooks. A blobless clone (--filter=blob:none) still fetches historical blobs one by one during the gitleaks scan. A fresh clone runs no gate. echo of a command substitution reports that substitution's status, not the command before it.
- Why: scripts/gitleaks-baseline.test.mjs requires a 26 Sep baseline commit as an ancestor. The shared shallow cut is 23 Oct 2026, so test:security fails (1 !== 0) in every worktree when the diff lights SECURITY, after the long coverage runs. Found on 14 Nov 2026 on #3670 Part 1 and proven by #6330. A blobless scan had not finished after 5 minutes; the same scan took 50 s in a complete clone.
- Source: #3670
