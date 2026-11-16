# A cleared-refusal delete must keep a row that still lists a pair

- Lesson: When a delete removes only the rows whose pair list is empty, give the contract a row that still lists a pair and whose last failure is already inside the time bound. Show that a mutant which deletes every named row fails that case, on real MongoDB.
- Why: The FX contract checked an empty pair list that stayed while the last failure was later, then disappeared once the time bound was reached. Removing the empty-list condition still passed that case, so a row that still listed a pair could be deleted.
- Source: #6396 Part 2, review of #6608 F2 (`apps/api/src/fx/fx.port.ts`, `apps/api/src/fx/fx.port.contract.ts`)
