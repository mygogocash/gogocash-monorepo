# Assert store effects when a guarded re-read masks a write

- Lesson: If a write returns the result of a guarded re-read, assert the committed effects and carry the writer's guard into the Stage 2 contract.
- Why: On #7255, removing the write guard still returned the same 404 from the re-read. The acceptance rows and commands exposed the write.
- Source: #7255
