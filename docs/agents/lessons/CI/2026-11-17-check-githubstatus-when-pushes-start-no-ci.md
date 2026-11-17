# Check githubstatus.com when pushes start no CI

- Lesson: When a push starts no CI, check `githubstatus.com` before pushing again. During a Pull Requests incident, pushing a new head does not help, and CI starts once events flow again.
- Why: On 16 Nov 2026, a degraded Pull Requests incident stopped PR events, leaving `#6643`, `#6620`, and `#6655` with zero check runs and no Depot workflow.
- Source: #6620, #6643, #6655, coordinator notes, 17 Nov 2026
