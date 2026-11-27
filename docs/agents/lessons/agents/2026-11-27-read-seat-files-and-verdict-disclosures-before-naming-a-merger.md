# Read fix-round seat files and verdict disclosures before naming a merger

- Lesson: Before assigning a merger seat, check `state/*.seat` and the review verdict disclosures rather than memory so no seat that built or fixed the PR is asked to merge it.
- Why: Assigning #6978 to sub10, which wrote its fix round 2 (`state/fix2-6978.seat`), caused a launch and stop that wasted a 15-minute in-flight reservation.
- Source: #6978 (`notes/lessons-inbox.md`)
