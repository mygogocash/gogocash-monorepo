# Drop one call site of a shared filter with a parameter

- Lesson: For a per-call-site mutant of a shared filter helper, add a `drop` parameter and pass it at one call site, with one control job that rewrites the helper and drops nothing and must pass in normal mode, so the command bytes are proved unchanged.
- Why: On #6846 that reproduced the W5, W6, and W7 kill lists without writing the call sites out.
- Source: #6846 (shared helper drop), 21 Nov 2026
