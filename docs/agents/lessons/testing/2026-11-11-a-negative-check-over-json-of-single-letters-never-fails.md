# A negative check over JSON of single letters can never fail: join the letters, then mutate

- Lesson: When a list holds text one letter per object, `expect(JSON.stringify(list)).not.toMatch(/Somchai/)` cannot fail, because no word is contiguous in the JSON: build the view the check reads from the joined letters (the `dump` helper in `maskedCaptureSnapshot.test.ts`) and prove every "is never in it" check by breaking the rule it guards, one rule at a time (a mutation run over the cover, the field hiding, the last check).
- Why: The first version of the snapshot tests was green with every negative check vacuous; a positive check on the same helper ("contains Shown") was what failed and exposed it. After the fix, a mutation run over 24 masking rules found one with no test that could fail (a script forced visible), and once that had a test every mutant was killed.
- Source: #5710 (E4)
