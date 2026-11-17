# Pass fastMode false explicitly on claudeAgent fallback reviews

- Lesson: Pass `fastMode: false` explicitly in options whenever launching a `claudeAgent` fallback review so it does not spend the coordinator's quota at fast-mode rates.
- Why: `claudeAgent` delegate reviews inherit `fastMode: true` unless options explicitly override it, draining the shared 5-hour coordinator window faster on fallback reviews.
- Source: #6338, coordinator notes, 17 Nov 2026
