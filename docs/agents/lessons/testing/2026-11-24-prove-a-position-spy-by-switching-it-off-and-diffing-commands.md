# Prove a position-based failure spy by switching it off and diffing commands

- Lesson: To prove a position-based failure spy still fails the exact call its step names, switch the spy off (for example call 99), run that step alone, and diff the live command log against the recording to identify the suppressed call by filter and projection.
- Why: On #6966 fix round 1, this identified all seven position spies (steps 108, 222, 225, 317, 318, 319 and 321) at about 2 seconds each, whereas call order could not be read from recordings because the harness sorts consecutive reads.
- Source: #6966 (`notes/reviews/6966-55b207a.md`)
