# Use bash arrays for path lists and avoid masked pipe failures in zsh

- Lesson: In zsh, an unquoted `$VAR` holding multiple paths is passed as one argument, and `cmp | head && echo` prints success even when `cmp` fails; build multi-path lists as `/bin/bash -c` arrays verified by `diff -rq`, use a single variable for the scratchpad path, and check exit codes without masking pipes.
- Why: On #6812 and #6823, unquoted `$VAR` broke `git archive` and `shasum`, `cmp | head && echo` falsely printed identical, and a mistyped path created stray machine temp folders.
- Source: #6812 (6812-ea2614e), #6823 (6823-02cfda8)
