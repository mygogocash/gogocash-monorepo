# Grep existing lessons on origin/main before adding or requesting a new lesson file

- Lesson: Before requesting or accepting a new lesson file, list lesson filenames and run `git grep -l -i -E '<key phrase>' origin/main -- docs/agents/lessons`, reading nearby files to link or extend rather than duplicate.
- Why: #6891 repeated two existing lessons from 17 Nov and 20 Nov, and #6916's review requested a deferred-thenable lesson that overlapped `2026-11-20-return-the-models-own-query-to-keep-a-list-read-lazy.md`.
- Source: #6891 (`notes/reviews/6891-da1c3c4.md`), #6916 (`notes/reviews/6916-dcec62d.md`)
