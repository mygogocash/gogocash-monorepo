# A merge brief checks behind_by zero when it is written

- Lesson: A merge brief that says the reviewed head is the merge head must, when it is written, show `behind_by` 0 for `main...head`. If the head is behind, stop for an update and a new CI run.
- Why: #7008's brief assumed the head contained main and was 4 behind, so the merge session stopped at step 0. #7017's head was 1 behind.
- Source: #7008, #7017 (`notes/lessons-inbox.md`)
