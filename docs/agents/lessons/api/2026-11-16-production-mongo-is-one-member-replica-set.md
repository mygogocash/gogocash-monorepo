# Production MongoDB is a one-member replica set, so read from primary

- Lesson: Do not use a strict secondary read preference for read-only diagnostics on production MongoDB; read from the primary.
- Why: Production MongoDB is a one-member replica set (`hello`: 1 host, 0 passives), so a strict secondary read finds no server and times out after 15 s before any scan runs.
- Source: #6358 (prereq re-run, 16 Nov)
