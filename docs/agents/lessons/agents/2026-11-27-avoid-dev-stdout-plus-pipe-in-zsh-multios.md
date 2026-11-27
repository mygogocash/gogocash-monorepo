# Avoid >/dev/stdout 2>&1 piped to a filter in zsh because MULTIOS doubles output

- Lesson: Pipe command output in zsh with `2>&1 | filter` alone, never `cmd > /dev/stdout 2>&1 | filter`.
- Why: Zsh `MULTIOS` writes every line twice when redirecting to `/dev/stdout` and piping at once, doubling check-run tallies during #6921's re-check.
- Source: #6921 (`notes/reviews/6921-4dc25ca.md`)
