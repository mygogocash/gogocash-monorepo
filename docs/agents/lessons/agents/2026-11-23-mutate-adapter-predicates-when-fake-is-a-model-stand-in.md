# Put predicate mutants in the adapter when the Part uses fake models under the real adapter

- Lesson: When a Part's fake is an in-memory model stand-in running under the real Mongo adapter (`shop-links`, `missing-orders`), place predicate mutants in the adapter and read both the fake-contract and MongoDB-contract columns; there is no fake port implementation to mutate.
- Why: On #6944, brief instructions asking for a decoy on both stores read like a fake-port design even though both stores shared the adapter's filter.
- Source: #6944 (6944-eb6bc4d.md), 23 Nov 2026
