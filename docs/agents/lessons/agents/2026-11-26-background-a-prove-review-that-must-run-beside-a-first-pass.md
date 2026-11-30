# Background a prove-review that must run beside a first pass

- Lesson: When a chain must run `bin/prove-review` beside a first pass, put one of them in the background with `&`. A foreground `prove-review` returns only when its verdict file lands, so the next launch starts after the binding review ends.
- Why: On #7016 and #7017 a chain that launched the first pass after a foreground `prove-review` started that pass only once the binding review had finished.
- Source: #7016, #7017 (`notes/lessons-inbox.md`)
