# Stop a by-hand preview push when the readiness check fails

- Lesson: Run the by-hand preview fast-forward under `set -euo pipefail`, so a failed readiness check cannot continue into the push.
- Why: The first review of #6365 failed because the by-hand block had no stop-on-failure, so a failed readiness check could still reach the push.
- Source: #6365
