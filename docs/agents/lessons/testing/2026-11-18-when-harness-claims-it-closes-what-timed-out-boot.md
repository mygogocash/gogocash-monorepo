# When a harness claims it closes what a timed-out boot made

- Lesson: When a harness claims it closes what a timed-out boot made, test the connect phase with Nest's DEFAULT retry (9 attempts, 3 s apart) and a mongod frozen before the run starts (SIGSTOP on a private mongod, thaw in a trap, a perl alarm on Jest); `retryAttempts: 0` hides a retry loop that keeps creating connections.
- Why: #6785's connect-phase test turned retries off, and F2 showed Jest alive at 170 s with a new attempt every 33 s.
- Source: #6785 ([6785-5c3cc59])
