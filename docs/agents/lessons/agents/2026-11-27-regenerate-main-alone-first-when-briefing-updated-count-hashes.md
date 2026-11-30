# Regenerate main alone first when briefing expected count hashes for an update round

- Lesson: When an update round must regenerate generated counts, regenerate `main` alone first and brief the exact resulting hashes rather than a hand-computed delta.
- Why: #6919's round 2 expected only #6978's +1 move, while `main`'s own regeneration also moved injected models from 785 to 788 and stopped the lane before committing.
- Source: #6919 (`notes/lessons-inbox.md`)
