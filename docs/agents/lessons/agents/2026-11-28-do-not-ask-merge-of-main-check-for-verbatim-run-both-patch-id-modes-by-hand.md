# Do not ask bin/merge-of-main-check for --verbatim; run both patch-id modes by hand when needed

- Lesson: Do not instruct a reviewer to run `bin/merge-of-main-check` again with `--verbatim`, because it accepts only `<reviewed-head> <new-head>` and has always run `git patch-id --verbatim` since 25 Nov; when both modes matter, run `git diff --full-index <base> <old> -- . <excludes> | git patch-id --stable` and `--verbatim` by hand (git 2.54 refuses both flags together) and compare the two diffs byte for byte.
- Why: `#7093`'s light re-check (`Note A`) repeated the same comparison on `bin/merge-of-main-check`, which ignores a `--verbatim` argument.
- Source: #7093 (`notes/lessons-inbox.md`, `notes/reviews/7093-70b1f97.md`)
