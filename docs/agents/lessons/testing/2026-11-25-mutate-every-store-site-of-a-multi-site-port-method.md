# Mutate every store call in a multi-site port method, never scope to one line

- Lesson: When a port method reads or writes rows across multiple sites (or a re-check brief covers a fix round), drop every row selector and apply the standing contract rules (each predicate, each `$in` branch) across every store call of the method under review — never scope mutants to one named line (`AT :903 ONLY`).
- Why: On `#6978`, scoping fix round 1 and its first pass to `partner-reversal-line.ts:903` left three other row selectors in `applyPartnerReversal` (`:853` `W01`–`W04`, `:368` `Q01`, `:447` `M02`) passing 702 fake and 719 MongoDB tests.
- Source: #6978 (`notes/reviews/6978-5426e17.md`)
