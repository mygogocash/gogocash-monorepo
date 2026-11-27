# A gate verdict on a SHA is only as clean as its newest run

- Lesson: Treat a SHA's gate verdict as its newest check run. A release-readiness step that takes the newest run, and a reuse step that takes any passing run, will follow a later scheduled or dispatched run that restored a pull-request-writable cache entry.
- Why: #7017's blind first pass found that a scheduled run can override a push run's red verdict on the same SHA.
- Source: #7017 (`notes/reviews/7017-7ce4d59-firstpass.md`)
