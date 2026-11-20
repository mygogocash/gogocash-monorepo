# A "missing field stays absent" contract test needs toStrictEqual

- Lesson: Jest's `toEqual` treats `{ _id, offer_name: undefined }` as equal to `{ _id }`, so a port contract test that promises "a field the stored row lacks is absent" must use `toStrictEqual` (or `expectExactPortRow`). An adapter that copies fields with `field in row` hands back every absent schema path as an `undefined` key when its read is not lean, because a hydrated document answers `in` for every path of its schema; only a strict check sees the dropped `.lean()`, which changes no driver command.
- Why: the first draft of the admin notification contract checked its missing-field rows with `toEqual`; with `toStrictEqual` the mutants that drop `.lean()` from the withdrawal, offer and member reads fail named tests on the fake store and on real MongoDB.
- Source: #6402 Part 9 (`apps/api/src/admin/notifications/admin-notification.port.contract.ts`, mutants A08, A14, A44)
