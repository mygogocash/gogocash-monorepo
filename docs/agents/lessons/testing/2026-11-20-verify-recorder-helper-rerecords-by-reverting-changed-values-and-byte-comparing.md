# Prove only X changed in a helper re-record by reverting changed values and byte-comparing

- Lesson: When a recorder helper change forces a re-record, prove 'only X changed' with a script that reverts each new value back to its old form in the new files, byte-compares against the old files, and counts changed values by collection rather than relying on a diff stat.
- Why: On #6824 round 1, reverting 209 sort values back to `{}` (119 on users, 90 on conversions) made 120 of 120 files byte-identical to the old files.
- Source: #6824 (6824-4a15fff)
