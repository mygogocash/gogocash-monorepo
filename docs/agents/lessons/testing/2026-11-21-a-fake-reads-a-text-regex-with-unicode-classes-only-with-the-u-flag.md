# A fake reads a text $regex with Unicode classes only with the u flag

- Lesson: `mongoFilterMatches` compiles a text `$regex` with its `$options` alone, so a pattern that uses `\p{L}`, `\p{M}` or `\p{N}` (MongoDB's PCRE reads them as Unicode classes) is a literal `p{L}` in JavaScript and matches nothing. A fake model that answers such reads compiles a text `$regex` with `u` added to its options, and keeps a `RegExp` operand as it is; check one known name through the fake before trusting an empty answer.
- Why: The brand match's name patterns (`brand-match.rule.ts`, `[^\p{L}\p{M}\p{N}]`) matched "Synthetic Alpha", "@Synthetic Alpha" and "Synthetic Alpha TH" with `iu` and none of them through `mongoFilterMatches`, so a contract run on the shared matcher alone would have answered no brands where MongoDB answers four.
- Source: #6402 Part 41 (`admin/testing/fake-catalogue-models.ts`)
