# Give every stored field a value unlike the test helper's default

- Lesson: In a port contract, store at least one record whose every field differs from the defaults of the contract's own record builder (here `refusal()`), in an adapter-level case and in the case that drives the helper that hands the port its input, and assert the whole stored row. A mutant that stores a constant in place of a field is most likely to store the very value the builder defaults to.
- Why: On #7845 the refusal builder defaulted to code `'account_closed'` and admin label `'Admin A'`. An adapter that stored either constant, and a helper that handed the port either one, passed all 20 contract cases on the stand-in and on real MongoDB; only the port's own recorded rows caught them, and the Postgres replay leaves those rows out. With a `'wallet_frozen'`, `'Admin Z'`, `'list'` record asserted in full, all five mutants (A06, A07, A09, H01, H02) fail on both legs.
- Source: #7845 fix round 1
