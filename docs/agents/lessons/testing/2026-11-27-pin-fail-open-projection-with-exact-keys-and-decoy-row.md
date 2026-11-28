# Pin fail-open projections with exact keys, a decoy row, and the unit pin

- Lesson: When moving a query whose projection guards a fail-closed gate behind a port, keep the unit projection pin on the adapter, assert `expectExactPortRow` on the contract, and seed a decoy row that flips the gate if the field is dropped.
- Why: Dropping `slug` from `MongoLegalDocumentsAdapter.listAvailabilityRevisions` makes `legalAvailabilityReadiness` treat published market variants as base documents and fail open; deleting the service unit pin while the contract only checked `markdown === undefined` let that mutant pass the contract and only hit command text in the recorded suite.
- Source: #6931
