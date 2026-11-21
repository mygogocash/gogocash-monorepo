# Stop a merge over 100 files without the founder's word

- Lesson: Check the changed-file count against the 100-file cap before every merge, including a docs-only daily PR. A PR over 100 files is founder-gated, and a chunked founder-lock pass replaces the single-call check only when the founder's word names that PR. `merge-run.sh` stops over 100 files without `CAP_WORD`. Split a daily lessons PR under 100 files.
- Why: #6831, the 20 Nov lessons, was 103 files and merged at 09:35 on the chunked check alone.
- Source: #6831 (100-file cap), 21 Nov 2026
