# Anchor regex pins of a ternary on the protected branch

- Lesson: Anchor any regex pin of a ternary expression directly on the branch it protects rather than matching loosely across `?` and `:`.
- Why: A pattern such as `cmd === 'git'[\s\S]*scrubGitEnv\(\)` still matched when the ternary branches were swapped.
- Source: #6991 (`notes/reviews/6991-251f12f.md`)
