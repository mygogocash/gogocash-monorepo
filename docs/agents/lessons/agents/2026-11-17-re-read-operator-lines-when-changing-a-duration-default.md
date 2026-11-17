# Re-read operator-facing lines when a fix round changes a duration default

- Lesson: Whenever a fix round changes a duration default, re-read every operator-facing log or signal line that implies the old duration.
- Why: In `#6603` round 3, the freeze runner's signal line still claimed the hold would lapse soon after a fix raised the default to an hour.
- Source: #6603 round 3
