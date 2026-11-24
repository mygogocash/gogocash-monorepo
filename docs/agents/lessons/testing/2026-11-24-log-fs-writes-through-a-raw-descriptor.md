# Log intercepted fs writes through fs.writeSync on a raw file descriptor

- Lesson: When tracing a generator's writes with a `node -r` preload wrapping `fs` write calls, log via `fs.writeSync` on a raw file descriptor rather than `fs.appendFileSync`.
- Why: Node implements `appendFileSync` on top of `writeFileSync`, so logging with `appendFileSync` inside a `writeFileSync` wrapper recurses indefinitely.
- Source: #6979 (`notes/reviews/6979-75a2933-firstpass.md`)
