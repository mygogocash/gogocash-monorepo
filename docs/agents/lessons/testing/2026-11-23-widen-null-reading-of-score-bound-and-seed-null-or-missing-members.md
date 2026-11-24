# Widen null readings on lone score bounds and seed null and missing members

- Lesson: When sweeping widenings on a score bound, also widen its null handling (such as a lone maximum keeping null or missing scores via a `COALESCE(x, 0)` slip) and give every port read a null and a missing member under a lone bound.
- Why: In #6856 re-check 3, fix round 2's 96 widenings missed this slip, letting it pass both contract runs at all four reads and all 11 specs and 298 recordings at `listMatchedMemberIds`.
- Source: #6856 (6856-4572e8d-r3.md), 23 Nov 2026
