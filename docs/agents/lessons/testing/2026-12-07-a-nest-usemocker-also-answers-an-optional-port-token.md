# A Nest useMocker also answers an @Optional() port token, so a wiring test must refuse the ports it checks

- Lesson: In a `Test.createTestingModule(...).useMocker(...)` wiring test for an `@Optional()` port, make the mocker return `undefined` for the port tokens under test, take their providers from the module's own `MODULE_METADATA.PROVIDERS`, and read the provided port with a `moduleRef.get` that answers `null` on a lookup error. Then assert the service holds that same instance (`toBe`). A dropped provider then fails on that identity assertion, not on a lookup error or on nothing.
- Why: On #8067, with a mocker that answered every token, deleting `TRANSACTION_PORT_PROVIDER` from `WithdrawModule` (mutant W01) gave the optional `TransactionPort` an empty mock. The service and `moduleRef.get` held the same mock, so both identity checks passed, and only a `toBeInstanceOf(MongoTransactionAdapter)` line failed.
- Source: #8067
