# Give every port filter that takes a list a contract case with the empty list

- Lesson: When a port filter takes a list (the audit log's `markets`), the shared contract needs a case that passes the empty list, beside the cases with a list and with the list absent. Say in the filter's doc what an empty list means, and assert it on every method that takes the filter (the page, the count and the export).
- Why: In #7389 an adapter that read `markets: []` as no market filter passed both contract legs and failed only one nightly MongoDB recording. The service sends an empty list for an admin with no assigned country, so that adapter would show them every market's audit log.
- Source: #7389
