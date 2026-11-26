# Pin the env that can change a step from outside it

- Lesson: A pin on a workflow's steps must also pin what can change them from outside the steps: other env keys the script reads, a job-level `env:`, and `defaults.run.shell`.
- Why: #7038's step pin stayed green when a fourth top-level env key, `ADMIN_WEB_URL`, changed what the step did.
- Source: #7038 (`notes/reviews/7038-fbb4998.md`)
