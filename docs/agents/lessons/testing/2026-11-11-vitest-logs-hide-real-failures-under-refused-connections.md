# Vitest logs hide real failures under refused connections

- Lesson: When you read a Vitest log, grep for lines that start with Test Files or Tests. Do not grep for Error. Check git status in that worktree before treating the work as lost or shipped.
- Why: A full admin run prints about 300 `ECONNREFUSED ::1:3000` traces, from happy-dom following real anchor clicks. They are noise on main and cost thousands of tokens.
- Source: #5307
