# Build a hidden-code control with String.fromCodePoint and a run of four

- Lesson: When you prove `scanText` from `scripts/check-hidden-code.mjs` can fail, build the control text with `String.fromCodePoint(0x200b).repeat(4)` (the INVISIBLE rule needs a run of `INVISIBLE_RUN` = 4) or one bidirectional control such as `0x202e`, keep the control script ASCII only, and fail the run unless every control is reported. A scan with zero findings means nothing until its control is caught.
- Why: In #6403 Part 3 slice C fix round 1, a control written with one zero-width space escape (U+200B, typed as backslash-u) through a shell heredoc landed in the file as a single raw zero-width space, below the run of four, so the scanner reported nothing for the control too. Only the control count (0) showed the check proved nothing; the ASCII-only rewrite caught both controls.
- Source: #7201 (#6403 Part 3, slice C, fix round 1)
