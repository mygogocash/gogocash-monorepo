# Add a broken-store contract case and swallow mutant for every failable port method

- Lesson: Give every port method that can fail a broken-store test case in the shared contract and run a swallow-to-`null` or swallow-to-`[]` mutant on each.
- Why: In #6891, `findEnabledMerchant`, `findMatchedDetection`, and `listMemberActivations` had no broken-store cases and their swallow mutants (P09, P16, P17) survived 400 tests.
- Source: #6891 (6891-10505fe.md), 23 Nov 2026
