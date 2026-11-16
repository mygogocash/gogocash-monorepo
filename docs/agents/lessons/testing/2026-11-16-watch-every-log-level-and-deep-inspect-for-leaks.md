# Watch every log level and deep `util.inspect` in database leak tests

- Lesson: A database-config leak test must watch Nest logger levels `debug`, `verbose` and `fatal`, or capture stdout and stderr, and must read `util.inspect` at depth 6 of the message and the stack. Every refused case must throw, and the accepted settings must not.
- Why: The first leak tests missed non-error logger levels. Later refusals (an encoded socket host, a percent-encoded password character, and port 0) had to show no host, URL or password through `util.inspect` at depth 6.
- Source: #6597, #6619 (#6408)
