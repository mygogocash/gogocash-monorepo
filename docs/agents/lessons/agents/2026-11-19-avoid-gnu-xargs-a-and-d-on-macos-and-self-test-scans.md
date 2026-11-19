# Avoid GNU xargs -a and -d on macOS and self-test scans on a known hit

- Lesson: Do not pass `-a` or `-d` to `xargs` on macOS, and test any scan against a known matching input before trusting zero output.
- Why: BSD `xargs` lacks `-a` and `-d`, causing the `#6802` fake-data scan to print nothing and appear clean.
- Source: #6802 (6802-e834c88)
