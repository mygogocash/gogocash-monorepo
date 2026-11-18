# Nest 12.4.0 `close()` logs a throwing shutdown hook and resolves

- Lesson: Nest 12.4.0 `close()` logs a throwing shutdown hook and resolves, so test the hook directly or spy on the logger.
- Why: #6747's null-pool test survived the dropped null guard.
- Source: #6747 ([6747-906087d])
