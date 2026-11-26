# Build scratch overlays in a fresh folder without variable-path rm in bash -c

- Lesson: Build a scratch overlay in a fresh folder using `git archive | tar`, `mv` and `cp -c` rather than `rm` or `rmdir` inside a `bash -c` script with variable paths.
- Why: The Bash safety guard refuses `rm` and `rmdir` inside `bash -c` scripts that pass variable paths.
- Source: #6902 (`notes/reviews/6902-52447b1.md`)
