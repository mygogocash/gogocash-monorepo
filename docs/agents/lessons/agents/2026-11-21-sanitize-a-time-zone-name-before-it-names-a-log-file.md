# Sanitize a time zone name before it names a log file

- Lesson: An IANA zone name holds a slash (`America/Los_Angeles`, `Asia/Bangkok`), so a job script that builds a log path from `$TZ` writes into a folder that does not exist and the replay fails before jest starts. Replace the slash (`tr / _`) and read each zone's `Tests:` line, not only the job's exit code.
- Why: The first #6865 step 2 proof job passed the plain and `TZ=UTC` replays, then printed "No such file or directory" for Los Angeles and Bangkok; rerun with the name sanitized, both passed 23 of 23.
- Source: #6865 (step 2 proof job)
