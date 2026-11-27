# Check each long session's last timestamped log entry, not only a live process

- Lesson: Check the timestamp of a long-running session's last log entry (for example flagging >20 minutes without progress) rather than treating a live process as active work.
- Why: An Orca session that hit `API Error: Connection lost mid-response` kept its process alive while idle for 3 hours on #6906 and stayed marked `LIVE`.
- Source: #6906 (`notes/lessons-inbox.md`)
