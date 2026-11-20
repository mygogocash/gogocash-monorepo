# Do not pair grep -c with || echo fallback in review scripts

- Lesson: In review scripts, count matches with `n=$(grep -c ... file); [ -z "$n" ] && n=NA` rather than `grep -c ... || echo fallback`.
- Why: Because `grep -c` prints `0` and exits 1 when nothing matches, `|| echo fallback` appends the fallback string after `0` (six logs printed `0` and `log-missing` on #6814).
- Source: #6814 (6814-efa804f-firstpass)
