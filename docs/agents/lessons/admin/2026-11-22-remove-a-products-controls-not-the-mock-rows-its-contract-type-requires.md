# Remove a product's admin controls, not the mock rows its contract type still requires

- Lesson: when the admin drops a product but the API contract still lists it, narrow the client's own types and delete the controls, but keep a mock reply that returns a contract type (for example `AdminV2ProductAccessSummary`, a `Record` over both products) shaped as the contract says; `npm run typecheck -w gogocash-admin` names the row that must stay. Give test fixtures the retired product's entries as distractors, and write one test where the API still sends them.
- Why: on #6834 step 3, deleting the `spend` item from `productAccessReply` failed `tsc` (TS2322), because `packages/contracts` types `items` as `Record<AdminV2ProductAccessProduct, ...>` and the API keeps the key until a later step. A fixture that never sends the retired entry cannot show that the page ignores it.
- Source: #6834 (step 3)
