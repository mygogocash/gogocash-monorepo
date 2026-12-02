# A fake transaction commits only what it wrote

- Lesson: An in-memory transaction must apply only the rows the run wrote when it commits, never replace the whole committed store with its snapshot. A write another caller commits while the run is open has to survive, and a write to the same row has to be refused, not decided silently. Pin the first with a contract case that writes outside the run before the commit.
- Why: In #7378 the fake's commit assigned its snapshot over the committed rows, so a null-token import that had already answered `inserted` vanished when the run committed. The contract never wrote outside an open run, so nothing failed.
- Source: #7378, CodeRabbit review comment CR5 (fix round 2)
