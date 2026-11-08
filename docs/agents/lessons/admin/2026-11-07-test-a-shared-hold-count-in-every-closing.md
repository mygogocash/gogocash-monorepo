# Test a shared hold count in every closing order, layout and resize cycle

- Lesson: A kit part that several instances share through a count (here, sheets holding the list `inert`) needs a test for each way the count can go wrong, not one happy path: the first holder closing first, two instances in two containers, a resize that lets go and takes hold again before one closes, and focus already inside when it takes hold. And when a page turns "two panels open at once" into "one at a time", keep what the closed panel held (draft and answer) until it opens again, or the change throws typed work away.
- Why: Round 2 of #5777 found four guards in the sheet's hold that no test reached; one of them moved focus out of a field being typed in on every panel when a window narrowed past 768px. The same round found Admin users' Change countries wiping a typed invite.
- Source: card #5707 (S10, review round 2 M1, L4)
