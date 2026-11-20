# Use bash arrays for path lists in zsh

- Lesson: In zsh, an unquoted `$VAR` holding several paths is passed as one argument, and `cmp | head && echo` printed "identical" for different files; build multi-path lists as `/bin/bash -c` arrays and verify by artifact (`diff -rq`), and type the scratchpad path once in a variable.
- Why: On #6823, an unquoted `$VAR` made `git archive` fail and the following `shasum` of two failed reads printed "match"; on #6812, `cmp | head && echo` printed "identical" for different files and a mistyped Write path created stray folders.
- Source: #6812 (6812-ea2614e), #6823 (6823-02cfda8). See also [loop-newline-file-lists-with-while-read-in-bash](./2026-11-17-loop-newline-file-lists-with-while-read-in-bash.md).
