# Fold only a blank market label to TH; every other label goes through toIso2Server

- Lesson: On a country-scoped admin read, fold only null or blank market labels to TH. Send every other label through `toIso2Server` ("Vietnam" → VN). An unknown label matches no country admin. Pin with a labelled market row (for example "Vietnam").
- Why: Treating any non-ISO string as TH would open another market's rows to a Thailand admin, and leaving an unknown label unmatched keeps the read closed.
- Source: #6039 security review (Medium, label markets)
