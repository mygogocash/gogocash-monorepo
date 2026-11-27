# Pin every env var a recorded route reads to undefined in useRecordedApp env

- Lesson: Pin every environment variable a recorded app's route depends on (such as `PUSH_ENABLED`, `LINE_MESSAGING_CHANNEL_TOKEN`, `FACEBOOK_PAGE_ACCESS_TOKEN`) to `undefined` in `useRecordedApp`'s `env` option rather than leaving a comment saying "unset".
- Why: In #6894, exporting `PUSH_ENABLED=1` and the two provider tokens in the caller shell broke up to 14 of 57 recorded steps.
- Source: #6894 (6894-51d0ba0.md, 6894-9240450.md), 23 Nov 2026
