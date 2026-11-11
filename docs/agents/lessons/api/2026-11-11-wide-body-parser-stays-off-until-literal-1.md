# Keep a widened JSON parser behind a literal 1 switch

- Lesson: A route whose JSON limit is larger than the global 256 KB stays on that default parser unless its switch is exactly the string `1` (`PROBLEM_REPORT_LARGE_BODY`). Do not widen the parser because the path matches, and do not treat a present Authorization header as that gate.
- Why: Express parses the body before Nest guards run, so an unauthenticated caller can force the large parse when the wide parser is on by default. Copying AuthAdminGuard into middleware would drift from guard order.
- Source: #6098
