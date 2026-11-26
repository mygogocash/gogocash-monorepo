# Prove a blank turbo token by the remote-caching line

- Lesson: To prove an empty `TURBO_TOKEN` keeps turbo off the remote cache, compare the reader's preamble with a writer that holds the token. The writer prints "Remote caching enabled". The blanked reader prints nothing.
- Why: #7017's review used that pair. A missing line is the proof, not a guess that the token was unset.
- Source: #7017 (`notes/reviews/7017-7ce4d59.md`)
