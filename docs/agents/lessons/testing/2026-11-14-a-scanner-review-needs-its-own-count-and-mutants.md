# A review of a code scanner needs its own count and a few mutants: reading the scanner's code passes what it cannot see

- Lesson: When a PR adds a scanner and a generated list (an inventory of call sites, scripts, routes), the fresh review must (1) count the same thing a second way, with a search or a short script the reviewer writes, and compare per file, and (2) add a few throwaway files that use the forms the scanner might miss (a hook on an input object, an aliased import, a returned closure) and see whether the drift test fails. A review that only reads the scanner agrees with the scanner.
- Why: In #6371 a read-only fresh review passed the transaction inventory three times. The Mac Studio gate then wrote its own syntax-tree count and seven mutants and found five wrappers the scan could not see, with 15 caller sites, four of them on money paths. The same day the same thing happened to #6372 and #6374.
- Source: #6347 (PR #6371), `apps/api/src/audit/transaction-inventory.ts`
