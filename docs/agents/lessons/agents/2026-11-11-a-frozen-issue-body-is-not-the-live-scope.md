# A frozen issue body is not the live scope

- Lesson: Before scoping a card, read the issue comments and `git log` on main for the ticket number. The issue body stays frozen after the work ships.
- Why: On 11 Nov a brief copied from the frozen body of #4414 would have rebuilt work that had already merged between 28 and 30 Oct. The live state was in the comments and in the commits that name the ticket.
- Source: #4414
