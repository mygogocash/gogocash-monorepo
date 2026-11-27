# Name exact files in briefs and never open credential paths or folder contents

- Lesson: Name the exact files a brief permits reading, list folder checks by name only (`grep -rl`, `ls`) rather than opening files, and never open or print `~/.orca/`, `.env*`, keychains, or any file whose name contains `credential`, `secret`, `token`, `key`, or `bot-tools`.
- Why: #7081's build pointed a folder check at a bot directory and printed `.orca/bot-tools.json`, which held credential fields for MCP servers.
- Source: #7081 (`notes/lessons-inbox.md`)
