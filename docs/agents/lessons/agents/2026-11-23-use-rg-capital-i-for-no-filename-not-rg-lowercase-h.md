# Pass -I to ripgrep to omit filenames, never -h

- Lesson: In ripgrep, `-h` prints help rather than suppressing filenames (use `-I` / `--no-filename`), and macOS `grep` has no `-P`. A wrong flag prints help text into stdout and makes it look like match data.
- Why: Passing `rg -h` and `grep -P` in the #6894 review polluted two command outputs with help text and lost both results.
- Source: #6894 (6894-51d0ba0.md), 23 Nov 2026
