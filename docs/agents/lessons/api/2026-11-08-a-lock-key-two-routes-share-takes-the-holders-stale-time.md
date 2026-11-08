# A lock key two routes share is taken over on the holder's stale time, never the asker's

- Lesson: When you give two routes one "one run per target" lock key (build it in one function, sorting and de-duplicating any id set), end a stale run by reading the run that holds the key and using that run's own operation's stale time (`abandonStaleLock` and `lockStaleMsOf` in `admin-money-operations.service.ts`), and pin it with a test where the route with the shorter stale time asks while the longer run is between the two times.
- Why: Before #5862 the month Apply, the IDs box and partner refresh built their keys three ways, so two of them could re-read the same partner target at once; once the keys matched, the IDs box (30 minutes) would have ended a partner refresh batch still inside its 90 minutes, and the two would have run side by side again.
- Source: #5862 (R-L4)
