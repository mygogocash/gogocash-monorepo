# A parity test that pins moved query text reads every file the text moved to

- Lesson: When a data-access move takes query text that an admin `*.contract-parity.test.ts` pins out of a service, keep the test's assertions and point its readers at the service, the port and the adapter joined as one text. `onlyCapture` still demands exactly one match, now across all of them, so a copy of a rule in any file fails. Change only what the move re-indents (a facet key read at 12 spaces now sits at 10), and prove each moved pin with a control edit in its new file.
- Why: #6402 Part 11 moved 21 pinned helpers, the conversion facets and both `maxTimeMS` lines of `dashboard.service.ts` into `dashboard-money.mongo.adapter.ts`, and two money constants into the port. The joined text kept all 30 parity tests green, and five control edits each failed one: a bound, a copy of `totalsGroup` in the service, two sort ties and the currency.
- Source: #6851 (#6402 Part 11, the dashboard money reads)
