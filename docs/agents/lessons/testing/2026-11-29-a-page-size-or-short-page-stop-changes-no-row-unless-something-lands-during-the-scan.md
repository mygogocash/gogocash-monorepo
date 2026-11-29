# A page size or a short-page stop changes no row unless something lands during the scan

- Lesson: A page size, a short-page stop and a per-page limit change no row unless something lands during the scan: a one-shot spy on the outbox existence read that steals the lease (page one) or inserts a late settled row (short page) turns them into answer kills.
- Why: In slice B fix 1, scratch steps 88 to 90 turned S6 and E5 (lease steal, 101 missing rows) and S7 and B11 (late row) into answer kills.
- Source: #7201 (`notes/reviews/6403-p3-reconciliation-local-fix1-a046429.md`)
