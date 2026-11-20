# Identify an Orca session's account from $CLAUDE_CONFIG_DIR, not projects symlinks

- Lesson: Determine a session's Orca account from `echo $CLAUDE_CONFIG_DIR` rather than where its session JSONL appears, because every profile's `home/projects` symlinks to the shared Claude projects directory.
- Why: Because of the shared symlink, a #6814 review session file listed under both a builder account and a review account.
- Source: #6814 (6814-efa804f)
