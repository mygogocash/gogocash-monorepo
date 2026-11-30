# Classify mutant answers by jest's diff headers as well as its Expected lines

- Lesson: In a mutant loop, classify answers by jest's `- Expected` / `+ Received` diff headers as well as `Expected:` lines, and ignore npm's own `npm error` lines.
- Why: In the #7216 review the first pass labelled 15 answer kills as error-only.
- Source: #7216 (`notes/reviews/7216-5703b4b.md`)
