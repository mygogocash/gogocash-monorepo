# Keep adapters flat in the module folder, not in a nested data-access folder

- Lesson: Put `<name>.port.ts`, `<name>.mongo.adapter.ts` and the contract files directly in the module's own folder (`apps/api/src/offer/home-feed.mongo.adapter.ts`), as every module on main does. Do not make an `offer/data-access/` subfolder.
- Why: The call-site inventory keys a module by the folder of the file that holds the call, and counts a call as moved only inside a `*.mongo.adapter.ts`. The saved #6463 Part 5 work put its adapters in `offer/data-access/`, so the inventory grew a separate `offer/data-access` row and the `offer` row kept 0 moved calls, while Part 4 (#6707) kept its adapter flat in `offer/`.
- Source: #6463
