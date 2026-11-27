# Keep Promise.all reads concurrent and match array order instead of serialising

- Lesson: When moving `Promise.all` reads behind `async` port methods shifts driver send order (each async hop adds microtask turns), keep the reads concurrent and order the `Promise.all` array to match the recording (or compare concurrent commands as a set); never serialise production reads to satisfy a recording.
- Why: On `#6897`, `rollingUsage` was serialised to match a recorded command order, whereas `Promise.all([aggregate, find])` kept concurrency and replayed 267/267 three times cleanly.
- Source: #6897 (`notes/reviews/6897-edb9119.md`)
