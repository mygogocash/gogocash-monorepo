# Test a moved E11000 classifier with a mixed writeErrors array

- Lesson: Give any moved duplicate-key (`E11000`) classifier a test with a mixed `writeErrors` array (such as `[11000, 121]`).
- Why: On #6819, mutant `e03` changing `.some` to `.every` survived every spec on both `main` and the moved adapter.
- Source: #6819 (6819-fb53cef-firstpass)
