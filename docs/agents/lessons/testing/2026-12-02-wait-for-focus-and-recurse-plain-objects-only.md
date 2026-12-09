# Wait for focus after an error kit alert, and sort only plain row objects

- Lesson: In a component test, never read `toHaveFocus()` right after an alert appears: the kit moves focus after the alert renders, so wrap the assertion in `waitFor` (the precedent is #6155). In a recorded-spec row sorter, recurse only into plain objects (prototype `Object.prototype` or `null`), so a BSON value such as `Decimal128` or `Binary` keeps its own `toJSON`.
- Why: #7381 turned `CI / CI gate` red on an admin file its diff never touched, because `MemberLinkForm.test.tsx` read focus synchronously in the two 422 cases. With the focus delayed by 40 ms in `focusLabeled`, the old assertions fail and the waiting ones pass. Separately, the field sorter added in fix round 2 would have recorded `Decimal128('12.34')` as raw bytes instead of `$numberDecimal`.
- Source: #7381 (#6462 Part 13, PR A), fix round 3, first-pass M2, binding N3
