# Guard against the git location variables by name, not by the GIT_ prefix

- Lesson: A mutant runner's guard against inherited git variables must name the location ones (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`), not the `GIT_` prefix: the Claude harness sets `GIT_ASKPASS`, `GIT_EDITOR` and `GIT_TERMINAL_PROMPT` in every shell.
- Why: In the #7224 re-check a prefix guard refused to start.
- Source: #7224 (`notes/reviews/7224-132f298.md`)
