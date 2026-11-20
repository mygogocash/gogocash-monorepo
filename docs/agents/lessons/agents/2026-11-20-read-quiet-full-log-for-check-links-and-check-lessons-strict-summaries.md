# Read quiet's full log before quoting check:links or check:lessons:strict results

- Lesson: Because `check:links` and `check:lessons:strict` output lines do not match `quiet`'s summary patterns, `quiet` prints only `quiet: exit 0`; read the named full log for `[links] ...` and `[check-lessons] ok` before quoting them.
- Why: On #6812 round 2, the first run through `quiet` showed only a bare exit 0.
- Source: #6812 (6812-eeab13f-r2)
