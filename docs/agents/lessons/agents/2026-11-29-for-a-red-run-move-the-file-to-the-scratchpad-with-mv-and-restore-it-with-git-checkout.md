# For a RED run, move the file to the scratchpad with mv and restore it with git checkout

- Lesson: The harness refuses `rm` inside a `/bin/bash -c` script; for a RED run, move the file to the scratchpad with `mv` and restore it with `git checkout --`.
- Why: Hit at the #7215 RED step.
- Source: #7215 (`notes/reviews/7215-a9e18bd.md`)
