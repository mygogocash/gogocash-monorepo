# Filter Jest by the spec's it title

- Lesson: When a recorded spec's `it` titles differ from its recording names, a `-t` filter built from the recording name runs 0 tests (jest reports NONE_RAN). Take the title from the spec.
- Why: On #6842, single-step runs of l31, l32, and m05 by recording name ran nothing until they were re-run by title.
- Source: #6842 (jest -t), 21 Nov 2026
