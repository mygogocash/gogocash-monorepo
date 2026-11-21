# A marker for a zone-dependent instant must name the field it bounds

- Lesson: When a recording replaces an instant that depends on the server's zone (the start of its local month) with a marker, apply the marker only to the field that carries it (`createdAt` under `$gte`), never to every Date that equals the instant.
- Why: Bangkok's own month start (`2026-10-31T17:00:00Z`) is the same instant as the local month start in Bangkok alone, so a marker on every equal Date also replaced the membership summary's own Bangkok bounds. The recording replayed green in the zone it was made in and failed 43 steps in `TZ=UTC` and `TZ=America/Los_Angeles`; only the three-zone replay shows it.
- Source: #6402 Part 20
