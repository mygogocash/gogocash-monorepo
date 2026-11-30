# Recheck seeds when narrowing a kind

- Lesson: Before narrowing a kind CHECK in a fix round, scan relevant fuzz and contract fixtures for the previously allowed shapes.
- Why: The narrowed #7216 JSON kind refused numeric and boolean IDs in the existing populate fuzz.
- Source: #7216
