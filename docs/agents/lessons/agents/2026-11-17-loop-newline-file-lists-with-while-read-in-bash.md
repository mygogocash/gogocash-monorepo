# Loop newline-joined file lists with while read in bash, not unquoted zsh variables

- Lesson: Never pass a newline-joined file list in an unquoted zsh variable such as `cat $F`; iterate paths with `while IFS= read -r` in `/bin/bash` (or pass null-delimited paths to `xargs -0`).
- Why: zsh passes an unquoted variable holding newlines as a single argument, so a scan such as `cat $F` reads nothing and reports zero hits; this bit again during the `#6705` harvest privacy scan.
- Source: #6705, #3960, coordinator notes, 17 Nov 2026
