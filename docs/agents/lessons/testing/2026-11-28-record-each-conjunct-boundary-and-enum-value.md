# Record each conjunct, boundary, and enum value

- Lesson: Check each gate's conjunct and boundary against a second input of the same kind: an unreadable end as well as an unreadable start, a window that starts 1 ms after it ends, and every value of an enum.
- Why: The mutant that drops the end conjunct, moves the window boundary by 1 ms, or reads a 3-value freeze reason as 2 survives when only one member of each pair is recorded (Y1, Y3, and Z1 on the quest config fence).
- Source: #6403 Part 3 (local slice, no pull request yet)
