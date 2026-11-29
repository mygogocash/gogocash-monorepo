# Grep for source-text pins before moving a constant out of a service

- Lesson: Some specs pin a service by its source text (`readFileSync(resolve(__dirname, '<file>.ts'))`, then `toContain("const KEY = '...';")`), so a move that relocates a constant or a literal into a port file fails a spec in another file, which a run of the moved files alone never reaches. Before moving one, run `git grep -n readFileSync -- apps/api/src` and look for the file's name; keep the declaration where the pin reads it, and pass the value to the port as an argument.
- Why: In #6403 Part 5 the first run of the module's unit folder failed `requeue-quest-score-conversions.spec.ts` ("watches the same gap-scan lease the coordinator writes"), which reads the coordinator's text for `const GAP_SCAN_LEASE_KEY = ...`, after the key had moved into the queue port; the coordinator now keeps the declaration and hands the key to the port's three lease methods.
- Source: #6403 (Part 5, PR B)
