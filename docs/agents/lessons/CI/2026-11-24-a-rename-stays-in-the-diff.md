# Diff names use NUL and no-renames

- Lesson: List changed paths with git diff -z --name-only --no-renames and split on NUL.
- Why: A rename out of .depot and a non-ASCII workflow name were judged eligible. The test diff names use nul and no-renames so a move stays protected fails if either flag is dropped.
- Source: #6969
