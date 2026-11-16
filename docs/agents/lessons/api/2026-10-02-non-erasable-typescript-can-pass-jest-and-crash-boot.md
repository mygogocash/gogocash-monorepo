# Non-erasable TypeScript can pass Jest and crash boot

- Lesson: Do not ship non-erasable TypeScript in packages the production API loads. Jest is not the boot check.
- Why: On 2 Oct 2026 the production API loaded packages/* as raw TypeScript via Node 26 type stripping, while Jest used swc, so non-erasable TypeScript passed the specs and crashed boot.
- Source: #2974
