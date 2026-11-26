# Prove type-annotations-only claims by comparing SWC output with absolute jsc.baseUrl

- Lesson: Prove a "type annotations only" claim mechanically by compiling both file versions with the repo's `apps/api/.swcrc` `.ts` entry (`@swc/core` with `swcrc: false` and an absolute `jsc.baseUrl`) and comparing emitted JavaScript alongside a one-literal control.
- Why: In #6869 fix 1, emitted JS matched at 5,845 bytes each and detected the control; without an absolute `jsc.baseUrl`, SWC panics with `base_dir('.') must be absolute`.
- Source: #6869 (6869-89beefb-r2.md), 23 Nov 2026
