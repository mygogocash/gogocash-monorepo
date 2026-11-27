# Check git status including ignored files after every write-list mutant

- Lesson: Check `git status` (including ignored files) after every individual write-list mutant, not only at the end of a mutation session.
- Why: A write-list mutant whose entries carry repository paths that ignore the temp-folder argument can overwrite real files — inverting the totals switch on `#6979` (`E1`, `E2`) rewrote the two real totals files.
- Source: #6979 (`notes/reviews/6979-e4124db.md`)
