# Filter node --test TAP output before printing to avoid ENOBUFS stdout dumps

- Lesson: Filter `node --test` TAP output (such as `grep -E '^(not ok|# )' | cut -c1-200`) before printing it to context.
- Why: A `spawnSync` `ENOBUFS` failure embeds the entire truncated ~1 MB child stdout inside the TAP error block, dumping roughly 20,000 tokens in `#6808`.
- Source: #6808 (6808-e8ca377)
