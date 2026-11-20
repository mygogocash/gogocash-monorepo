# Bypass RTK or count with wc -l/python when exact find, ls, or grep output matters

- Lesson: When exact listings or match counts matter, do not trust `find`, `ls`, or `grep` printed through the RTK rewrite (`[+N hidden: rtk recall ...]` or `... (N filtered)`); call `/usr/bin/find`, `/bin/ls`, or `git ls-files`, or count with `wc -l` / print lines with `node` or `python`.
- Why: RTK hid all 10 `session.mjs` hits in `#6819`'s first `find`, partial matches in `#6820`'s greps, and 2 of 19 folder entries in `#6828`'s `ls`.
- Source: #6819 (6819-fb53cef-firstpass), #6820 (6820-292d307-firstpass), #6828 (6828-ea54168-firstpass). See also [a-compacted-grep-can-hide-a-line-that-is-in-the-file](./2026-11-14-a-compacted-grep-can-hide-a-line-that-is-in-the-file.md).
