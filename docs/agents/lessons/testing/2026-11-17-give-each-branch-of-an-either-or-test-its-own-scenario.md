# Give each branch of an either-or test its own deterministic scenario

- Lesson: Give each branch of an either-or test its own deterministic scenario, and have the test record and assert which branch actually ran.
- Why: In `#6603` round 3, the lost-reply test only ever entered its frozen branch (a 23 s block), so moving `stepped = true` after the call survived the whole file.
- Source: #6603 round 3
