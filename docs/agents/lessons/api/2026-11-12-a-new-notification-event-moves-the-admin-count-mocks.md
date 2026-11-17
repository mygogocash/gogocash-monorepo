# A new notification event moves the admin count mocks

- Lesson: Adding a key to `NOTIFICATION_EVENT_KEYS` also updates the admin inbox and email count mocks and their contract-parity tests, then run the whole admin suite, not only the files you can name.
- Why: The first push of #6283 on 12 Nov 2026 failed the admin stage because the counts mock still listed 17 events. The gate hid its own output.
- Source: #6283
