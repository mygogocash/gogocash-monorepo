# A zsh array is one-indexed

- Lesson: Run a loop over a list or an array under /bin/bash. Zsh arrays are 1-indexed, so a bash-style index 0 is an empty ref. Check each ref with git rev-parse --verify, and each path with a file test, before use. Distrust an empty file list or an unexpected count.
- Why: On 13 Nov 2026 that empty ref made git merge-tree exit 1, which read as CONFLICT with no file names, and the pair table was plausible but wrong.
- Source: #2867
