# Before scoping a "NUL means binary" exemption to an extension allowlist

- Lesson: Before scoping a "NUL means binary" exemption to an extension allowlist, census NUL bytes over every non-binary blob on every ref; at zero, flag a NUL in every non-binary path instead.
- Why: #6760 r2: 0 of 37,710 non-binary blobs on 700 refs held a NUL, yet the JS/TS-only fix still let one NUL hide .sh scripts and the sh git hooks from every rule (bash 3.2, dash and sh run them).
- Source: #6760 ([6760-962a69c-r2])
