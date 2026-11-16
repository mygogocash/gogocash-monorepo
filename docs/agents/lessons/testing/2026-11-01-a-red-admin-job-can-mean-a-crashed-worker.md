# A red admin job can mean a crashed worker

- Lesson: Diff the passing src lines against the tree to find the file that never reported. If that file is green locally, retry CI. Read check-run text with gh --jq. output.text can contain control characters that break an external jq.
- Why: On 1 Nov 2026 CI / admin tests failed while the check summary said 649 passes of 649. Vitest exits 1 on an unhandled worker error (Worker forks emitted error / Worker exited unexpectedly) even when the reported tests pass (Test Files 649 passed (650), Errors 1).
- Source: #4932
