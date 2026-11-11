# A retry handler must not move focus when the error kit calls it from a countdown

- Lesson: If `onRetry` focuses a field, do that only when focus is on the error line or has fallen to the body. The error kit calls the same `onRetry` when a 429 countdown ends.
- Why: An admin who tabs to Close during the wait is pulled back into the combobox, and Enter there opens the active option.
- Source: #6140
