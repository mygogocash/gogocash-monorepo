# Check orca account list and session JSONL path rather than assuming shared logins from memory

- Lesson: Because the T3 lane writes its memory into another Orca profile's memory folder, a reviewer on that profile sees the builder's own PR notes. Verify which seat ran the build via `orca account list` and the session JSONL path rather than treating the memory note as a shared login.
- Why: In the #6945 review, the reviewer's memory index showed notes written by the T3 builder lane on a separate seat.
- Source: #6945 (6945-88a7039.md), 23 Nov 2026
