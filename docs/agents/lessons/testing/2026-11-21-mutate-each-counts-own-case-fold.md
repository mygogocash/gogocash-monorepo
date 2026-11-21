# Mutate each count's own case fold

- Lesson: When one status test is copied inline into several conditional counts, each with its own `$toLower`, mutate the normalization at each count on its own and keep a mixed-case row inside each count's window.
- Why: On #6851, `Pending` sat exactly 24 hours before now, so reading the stored case at the 24-48h and over-48h counts passed both contract runs while the under-24h count died.
- Source: #6851 (per-count case), 21 Nov 2026
