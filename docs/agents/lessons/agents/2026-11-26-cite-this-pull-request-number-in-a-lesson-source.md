# Cite this pull request's number in a lesson Source

- Lesson: `scripts/check-lessons.mjs --strict` accepts any `#NNNN` in a Source line. A lesson that cites only a superseded pull request still passes. Cite the pull request that taught the lesson.
- Why: #7038's review found the strict check does not require the number to be that pull request's own.
- Source: #7038 (`notes/reviews/7038-fbb4998.md`)
