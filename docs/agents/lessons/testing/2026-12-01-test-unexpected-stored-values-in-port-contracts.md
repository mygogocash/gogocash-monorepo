# Test unexpected stored values in port contracts

- Lesson: Seed unexpected raw values on both sides of a selector. Check that an allow-list rejects an unknown value and that an exclusion predicate still accepts an unknown value outside its exclusions.
- Why: A sponsor decoy could not catch a widened GoGoQuest type selector. The ordinary quest statuses could not catch a narrowed live selector that dropped an eligible quest with a stored `paused` status.
- Source: #7333 (fix round 1, M1)
