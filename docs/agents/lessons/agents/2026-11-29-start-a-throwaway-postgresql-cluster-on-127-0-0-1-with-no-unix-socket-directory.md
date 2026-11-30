# Start a throwaway PostgreSQL cluster on 127.0.0.1 with no unix socket directory

- Lesson: Start throwaway PostgreSQL clusters on 127.0.0.1 with `unix_socket_directories` empty: a socket under the session scratchpad passes macOS's 103-byte limit.
- Why: The #7217 probe cluster refused to start.
- Source: #7217 (`notes/reviews/7217-d9ef598.md`)
