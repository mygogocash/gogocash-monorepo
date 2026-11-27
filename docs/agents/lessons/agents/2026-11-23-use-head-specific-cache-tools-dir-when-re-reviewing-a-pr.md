# Check mtimes or use a head-specific directory under ~/.cache/gogocash-review-<PR>-tools

- Lesson: The `~/.cache/gogocash-review-<PR>-tools` folder is shared across every review of the same PR number. List it and check modification times before writing, or use a head-SHA-specific subdirectory.
- Why: During the #6902 review, `mkdir -p` reused an earlier review's tools folder where four same-named scratch files could overwrite prior artifacts.
- Source: #6902 (6902-eba595d.md), 23 Nov 2026
