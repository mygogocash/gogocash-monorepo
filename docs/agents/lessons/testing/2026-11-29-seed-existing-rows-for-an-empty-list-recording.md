# Seed existing rows for an empty-list recording

- Lesson: Exercise an empty-list read while the collection contains unrelated rows, and give the shared contract an empty-list case.
- Why: In the #7284 binding review, empty collections hid the change from an empty `$in` list to an unrestricted read.
- Source: #7284
