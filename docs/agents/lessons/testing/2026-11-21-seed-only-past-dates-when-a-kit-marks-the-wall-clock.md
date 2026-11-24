# Seed only past dates when a kit marks the wall clock

- Lesson: When a recording kit marks values close to the real wall clock as server clock, seed only past dates, or mark only the field `$$NOW` writes, and grep the recordings for ISO dates later than today before a push. To prove the window without waiting for the date, add a second now to the comparison and keep the true clock.
- Why: On #6849 the kit marks any date within 10 minutes of the real clock while seeds sit on 1 and 15 Dec 2026, so 39 membership and 48 subscription replays fail at 12:00 Bangkok on 1, 8, 15, and 31 Dec 2026. Faking the kit's `realNow` alone also stops it recognising the true `$$NOW` stamps.
- Source: #6849 (wall-clock marker), 21 Nov 2026
