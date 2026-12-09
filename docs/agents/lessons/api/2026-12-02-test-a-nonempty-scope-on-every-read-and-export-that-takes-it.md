# Test a nonempty authorization scope separately on every read and export that accepts it

- Lesson: When a port filter carries an authorization scope (the audit log's `markets`), give the shared contract a case with a nonempty scope for each method that takes the filter: the page, the count and the export. A case on the page and an empty-scope case on all three do not cover the export's nonempty scope.
- Why: In #7389 an adapter that dropped a nonempty market list only at the CSV read passed both contract legs, so a later store could export other markets' rows while the count correctly reported only the caller's market.
- Source: #7389
