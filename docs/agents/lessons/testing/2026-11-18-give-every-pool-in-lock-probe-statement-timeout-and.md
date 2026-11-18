# Give every pool in a lock probe a statement_timeout and end a pool in finally once it may hold the lock

- Lesson: Give every pool in a lock probe a statement_timeout and end a pool in finally once it may hold the lock.
- Why: A mutant that drops the unlock otherwise blocks every later lock wait until the jest timeout (R8 still took 195 s on the PR's own specs).
- Source: #6736 ([6736-35115e9])
