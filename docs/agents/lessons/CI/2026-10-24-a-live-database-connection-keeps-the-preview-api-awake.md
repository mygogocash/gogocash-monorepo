# A live database connection keeps the preview API awake

- Lesson: `sleepApplication` is set for the preview API, but a live Mongo connection counts as activity so that API practically never sleeps (a 7-day hourly memory trace never went below 0.28 GB), while the admin, which has no database connection, does sleep.
- Why: A measured cold wake took 12.6 seconds, then 0.49 seconds, then 0.18 seconds. Internal builds point at the preview API, a wake that outruns the edge timeout returns 5xx, and the app client has no request timeout and does not retry non-catalog calls.
- Source: #6655 (this PR), coordinator's notes, 24 Oct
