# Delete scratch probe files before regenerating migration inventories and keep a write control

- Lesson: Remove scratch probe files (copied `main` services and probe specs) from a scratch tree before regenerating migration inventories, and keep a control proving the generators write.
- Why: On #6815, leaving a copy of `main`'s service under `apps/api/src/involve` changed 5 of 21 `docs/migration` files and made a clean PR look stale.
- Source: #6815 (6815-6f34642-firstpass)
