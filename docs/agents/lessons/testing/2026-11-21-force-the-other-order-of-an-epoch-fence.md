# Force the other order of an epoch fence

- Lesson: When a race holds one caller at a read and the other at `startSession`, the epoch fence can settle in one order only. Each guard drop needs a test that forces the other order.
- Why: On #6832, RACE-PC and a re-read mutant passed both content-against-another-opener races in every round; only the two forced-order tests killed them.
- Source: #6832 (epoch fence), 21 Nov 2026
