# Cite line numbers from git show at that commit

- Lesson: Before a review cites a file's line numbers, read them at the exact commit with `git show <sha>:<path>`.
- Why: On #6845 round 1 cited apps/api/Dockerfile:156-157; the lines are 182-183 at every commit, and fix round 1 wrote the wrong pair into the body.
- Source: #6845 (wrong line numbers), 21 Nov 2026
