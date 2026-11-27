# Read structural model writers manually since the call-site scanner counts only Model<...>

- Lesson: Because the call-site scanner and context packs count only `Model<...>` receivers, inspect structural writers (such as `offers.updateOne` or `offers.find`) by reading the file directly.
- Why: In #6895, `cap-currency-guard.ts` showed 0 sites to the scanner and context pack despite containing 7 structural model calls.
- Source: #6895 (6895-796270f.md), 23 Nov 2026
