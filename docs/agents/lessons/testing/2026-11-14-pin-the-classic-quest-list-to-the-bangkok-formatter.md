# Pin the classic Quest list cells to the Bangkok formatter

- Lesson: Add a committed render test that the classic Quest list cells use the Bangkok formatter, and fail the suite if those cells go back to `formatDate`.
- Why: Putting the three classic list cells in `QuestTable.tsx` back to `formatDate` still passed the committed quest tests. The builder proved the gap with a render test that was not committed.
- Source: #6318
