# Observe store errors without replacing them

- Lesson: Capture the backend error before the adapter sees it and assert that the port rejects with that same object. Give the in-memory leg the matching error class and a nonduplicate code.
- Why: Replacing a server error with a plain error let the inbox contract miss adapters that turned store failures into `null`, `false`, or `'duplicate'`, or silently swallowed them.
- Source: #7281, `notes/reviews/7281-b9ec1c5.md` (D1)
